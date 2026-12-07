import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import type { RuntimeIntegrations } from '../integration-host.ts'

/**
 * Per-session MCP bridge for Antigravity CLI (`092-antigravity-cli`).
 * Exposes Hobkin's drop-in `integrations/*` tools (such as `browser_run` on Canvas) to `agy acp` via
 * `session/new.mcpServers` using a tiny stdio shim (`mcp-stdio.mjs`) that calls back into a loopback HTTP
 * endpoint guarded by a per-run random bearer token.
 */

const STDIO_SHIM = fileURLToPath(new URL('./mcp-stdio.mjs', import.meta.url))
const MAX_BODY_BYTES = 2 * 1024 * 1024

export interface AcpStdioMcpServer {
  name: string
  command: string
  args: string[]
  env: { name: string; value: string }[]
}

/** Converts prepared stdio MCP servers to Claude Code's `--mcp-config` JSON format. */
export function claudeMcpConfig(servers: readonly AcpStdioMcpServer[]): string | null {
  if (servers.length === 0) return null
  const mcpServers = Object.fromEntries(
    servers.map((server) => [
      server.name,
      {
        command: server.command,
        args: server.args,
        env: Object.fromEntries(server.env.map((entry) => [entry.name, entry.value])),
      },
    ]),
  )
  return JSON.stringify({ mcpServers })
}

export interface McpRunScope {
  agent: 'durable' | 'runs'
  id: string
}

interface ActiveScope {
  token: Buffer
  agent: 'durable' | 'runs'
  id: string
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        req.destroy()
        reject(Error('Request body too large.'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks, bytes).toString('utf8')))
    req.on('error', reject)
  })
}

export class AntigravityMcpBridge {
  private readonly integrations: () => RuntimeIntegrations | null
  private readonly scopes = new Map<string, ActiveScope>()
  private server: Server | null = null
  private url: string | null = null
  private starting: Promise<string | null> | null = null

  constructor(integrations: () => RuntimeIntegrations | null) {
    this.integrations = integrations
  }

  private toolsFor(agent: 'durable' | 'runs') {
    const runtime = this.integrations()
    if (!runtime) return []
    return runtime.tools().filter((tool) => !tool.agents || tool.agents.includes(agent))
  }

  private async ensureListening(): Promise<string | null> {
    if (this.url) return this.url
    if (this.starting) return this.starting
    this.starting = new Promise<string | null>((resolve) => {
      const server = createServer((req, res) => {
        void this.handle(req, res)
      })
      server.on('error', () => {
        this.starting = null
        resolve(null)
      })
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        if (!addr || typeof addr === 'string') {
          server.close()
          this.starting = null
          resolve(null)
          return
        }
        this.server = server
        this.url = `http://127.0.0.1:${addr.port}/mcp`
        this.starting = null
        resolve(this.url)
      })
    })
    return this.starting
  }

  /**
   * Prepares an ACP `McpServer` descriptor for one Antigravity run (or durable session), along with a release
   * handle and a stable signature for warm-session reuse. Returns empty servers when no integration tools apply.
   */
  async prepare(scope: McpRunScope): Promise<{ servers: AcpStdioMcpServer[]; key: string; release: () => void }> {
    const tools = this.toolsFor(scope.agent)
    if (tools.length === 0) {
      return { servers: [], key: 'none', release: () => {} }
    }
    const url = await this.ensureListening()
    if (!url) {
      return { servers: [], key: 'none', release: () => {} }
    }
    const tokenHex = randomBytes(32).toString('hex')
    const key = `${scope.agent}:${tools.map((t) => t.name).sort().join(',')}`
    this.scopes.set(tokenHex, { token: Buffer.from(tokenHex), agent: scope.agent, id: scope.id })

    const server: AcpStdioMcpServer = {
      name: 'hobkin',
      command: process.execPath,
      args: [STDIO_SHIM],
      env: [
        { name: 'HOBKIN_MCP_URL', value: url },
        { name: 'HOBKIN_MCP_TOKEN', value: tokenHex },
      ],
    }
    return {
      servers: [server],
      key,
      release: () => {
        this.scopes.delete(tokenHex)
      },
    }
  }

  private authenticate(req: IncomingMessage): ActiveScope | null {
    const header = req.headers.authorization ?? ''
    if (!header.startsWith('Bearer ')) return null
    const provided = header.slice('Bearer '.length).trim()
    const found = this.scopes.get(provided)
    if (!found) return null
    const a = Buffer.from(provided)
    if (a.length !== found.token.length || !timingSafeEqual(a, found.token)) return null
    return found
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST' || req.url !== '/mcp') {
      res.writeHead(404).end()
      return
    }
    const scope = this.authenticate(req)
    if (!scope) {
      res.writeHead(401).end()
      return
    }

    let body: { method?: unknown; params?: Record<string, unknown> }
    try {
      body = JSON.parse(await readBody(req)) as { method?: unknown; params?: Record<string, unknown> }
    } catch {
      res.writeHead(400).end()
      return
    }

    const runtime = this.integrations()
    if (body.method === 'tools/list') {
      const tools = this.toolsFor(scope.agent).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.parameters,
      }))
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ tools }))
      return
    }

    if (body.method === 'tools/call') {
      const name = typeof body.params?.name === 'string' ? body.params.name : ''
      const args = body.params?.arguments ?? {}
      const allowed = this.toolsFor(scope.agent).some((tool) => tool.name === name)
      if (!runtime || !allowed) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            isError: true,
            content: [{ type: 'text', text: `Tool "${name}" is not available for this agent.` }],
          }),
        )
        return
      }
      const result = await runtime.callTool(name, args, { agent: scope.id, id: randomUUID() })
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          ...(result.failed ? { isError: true } : {}),
          content: [{ type: 'text', text: result.text }],
        }),
      )
      return
    }

    res.writeHead(400).end()
  }

  close(): void {
    this.scopes.clear()
    this.url = null
    this.server?.close()
    this.server = null
  }
}
