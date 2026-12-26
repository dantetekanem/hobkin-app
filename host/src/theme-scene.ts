import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { NORTHERN_LIGHTS_SCENE } from '#shared/protocol/northern-lights.ts'
import { SCENE_PATH } from '#shared/protocol/theme-scene.ts'

/**
 * The page a theme's own code draws in (084-theme-styles). The code is JavaScript somebody wrote for a theme, so it
 * runs where it can only draw: a page with an origin of its own, which the policy below keeps from every address, and
 * in it a worker that `worker.js` strips first. The page holds nothing of the user's: the window sends it the code.
 */

const text = (url: URL) => readFileSync(url, 'utf8').replace(/\r\n?/g, '\n')

/** The code of a scene the app has of its own, or null when there is none by that id. */
export function builtInScene(id: string): string | null {
  return id === NORTHERN_LIGHTS_SCENE ? text(new URL('./theme-scene/northern-lights.js', import.meta.url)) : null
}

const page = (() => {
  let made: { html: string; policy: string } | null = null
  return () => (made ??= make())
})()

function make() {
  const worker = JSON.stringify(text(new URL('./theme-scene/worker.js', import.meta.url))).replaceAll('<', '\\u003c')
  const script = `const WORKER = ${worker}\n${text(new URL('./theme-scene/page.js', import.meta.url))}`
  const hash = createHash('sha256').update(script).digest('base64')
  return {
    html: `<!doctype html><meta charset="utf-8"><title>Theme scene</title><style>html { color-scheme: light } html, body { margin: 0; height: 100%; overflow: hidden; background: transparent } canvas { display: block; width: 100%; height: 100% }</style><body><script>${script}</script>`,
    policy: [
      'sandbox allow-scripts',
      "default-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      'frame-ancestors tauri://localhost http://127.0.0.1:*',
      `script-src 'sha256-${hash}'`,
      'worker-src blob:',
      "style-src 'unsafe-inline'",
      "connect-src 'none'",
    ].join('; '),
  }
}

/** Answers a request for the scene page, and says whether it was one. */
export function serveThemeScene(request: IncomingMessage, response: ServerResponse): boolean {
  if (request.url !== SCENE_PATH) return false
  response.setHeader('cache-control', 'no-store')
  response.setHeader('referrer-policy', 'no-referrer')
  response.setHeader('x-content-type-options', 'nosniff')
  // Only by this address: a site whose name was made to point here must not get the page.
  if (request.method !== 'GET' || request.headers.host !== `127.0.0.1:${request.socket.localPort}`) {
    response.writeHead(403).end()
    return true
  }
  const { html, policy } = page()
  response.setHeader('content-security-policy', policy)
  response.setHeader('permissions-policy', 'microphone=(), camera=(), geolocation=()')
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
  return true
}
