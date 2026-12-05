#!/usr/bin/env node
/**
 * Minimal standalone stdio MCP server (`2024-11-05` / `2025-03-26`) launched by `agy acp` via
 * `session/new.mcpServers`. Forwards `tools/list` and `tools/call` over authenticated loopback HTTP
 * to Hobkin's in-host `AntigravityMcpBridge`.
 */

const url = process.env.HOBKIN_MCP_URL
const token = process.env.HOBKIN_MCP_TOKEN

if (!url || !token) {
  process.exit(1)
}

function write(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

async function rpc(method, params) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ method, params }),
  })
  if (!response.ok) {
    throw Error(`Hobkin MCP bridge returned ${response.status}`)
  }
  return response.json()
}

async function handle(msg) {
  const { id, method, params } = msg
  if (id === undefined) return // Notification (e.g. `notifications/initialized`).

  try {
    if (method === 'initialize') {
      const protocolVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05'
      write({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'hobkin', version: '0.4.15' },
        },
      })
      return
    }
    if (method === 'ping') {
      write({ jsonrpc: '2.0', id, result: {} })
      return
    }
    if (method === 'tools/list') {
      const result = await rpc('tools/list', params ?? {})
      write({ jsonrpc: '2.0', id, result })
      return
    }
    if (method === 'tools/call') {
      const result = await rpc('tools/call', params ?? {})
      write({ jsonrpc: '2.0', id, result })
      return
    }
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
  } catch (error) {
    write({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
    })
  }
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let idx
  while ((idx = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    let parsed
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (parsed && typeof parsed === 'object') void handle(parsed)
  }
})

process.stdin.on('end', () => process.exit(0))
