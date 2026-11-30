import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { IntegrationManifest } from '#shared/integration/manifest.ts'
import type { CommandOutcome } from './commands.ts'

/** The page URL is a per-launch capability for this integration only, never the desktop socket credential. */
export class ReviewedWindow {
  readonly path = `/reviewed-window/${randomBytes(32).toString('hex')}`
  private readonly html: string
  private readonly scriptHash: string

  constructor(folder: string) {
    const assets = join(folder, 'reviewed-window')
    const js = readFileSync(join(assets, 'window.js'), 'utf8').replace(/\r\n?/g, '\n')
    const css = existsSync(join(assets, 'window.css')) ? readFileSync(join(assets, 'window.css'), 'utf8') : ''
    if (/<\/script|<!--/i.test(js) || /<\/style/i.test(css)) throw Error('The window bundle is not inline-safe.')
    this.scriptHash = createHash('sha256').update(js).digest('base64')
    this.html = `<!doctype html><meta charset="utf-8"><style>${css}</style><body><main></main><script>${js}</script>`
  }

  async respond(request: IncomingMessage, response: ServerResponse, manifest: IntegrationManifest, state: () => unknown, run: (name: string, args: unknown) => Promise<CommandOutcome>) {
    const address = `127.0.0.1:${request.socket.localPort}`
    const endpoint = `http://${address}${this.path}`
    response.setHeader('cache-control', 'no-store')
    response.setHeader('referrer-policy', 'no-referrer')
    response.setHeader('x-content-type-options', 'nosniff')
    if (request.headers.host !== address) { response.writeHead(403).end(); return }
    if (request.method === 'GET') {
      response.setHeader('content-security-policy', `sandbox allow-scripts; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors tauri://localhost http://127.0.0.1:5187; script-src 'sha256-${this.scriptHash}'; style-src 'unsafe-inline'; font-src data:; connect-src ${endpoint}`)
      response.setHeader('permissions-policy', 'microphone=(), camera=(), geolocation=()')
      response.writeHead(200, {'content-type':'text/html; charset=utf-8'}).end(this.html)
      return
    }
    // A sandbox without allow-same-origin sends Origin: null. This is NOT the credential: the random path is.
    if (request.method !== 'POST' || request.headers.origin !== 'null') { response.writeHead(403).end(); return }
    response.setHeader('access-control-allow-origin', 'null')
    response.setHeader('content-type', 'application/json')
    let size = 0
    const chunks: Buffer[] = []
    try {
      for await (const chunk of request) {
        size += chunk.length
        if (size > 4 * 1024 * 1024) { response.writeHead(413).end(); return }
        chunks.push(chunk)
      }
      const call = JSON.parse(Buffer.concat(chunks).toString())
      if (call.slice === true) { response.end(JSON.stringify({value:state() ?? null})); return }
      if (typeof call.name !== 'string' || !call.name.startsWith(`${manifest.id}.`) || !Object.hasOwn(manifest.commands, call.name) || manifest.commands[call.name]?.runs !== 'host') { response.writeHead(403).end(); return }
      const result = await run(call.name, call.args)
      response.writeHead(result.ok ? 200 : 400).end(JSON.stringify(result))
    } catch { if (!response.headersSent) response.writeHead(400); response.end() }
  }
}
