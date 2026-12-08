import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

interface InventorySource {
  catalog: readonly { id: string; name: string; running: boolean }[]
  reviewedScreens: readonly { id: string; integration: string }[]
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

/** Only the live desktop catalog, without the general command plane or integration window contents. */
export function integrationInventoryHttp(token: string, canonicalHome: () => string | null, source: () => InventorySource | null) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/integrations/list') return false
    const reply = (status: number, body: object) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(JSON.stringify(body))
      return true
    }
    const refuse = (status: number) => reply(status, { ok: false })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
        || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403)
    if (request.method !== 'GET') return refuse(405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401)
    try {
      const home = canonicalHome()
      if (!home || controls.test(home) || request.headers['x-hobkin-home'] !== encodeURIComponent(home)) return refuse(409)
      const inventory = source()
      if (!inventory) return refuse(503)
      const integrations = inventory.catalog.map(({ id, name, running }) => {
        const screens = running ? inventory.reviewedScreens.filter(screen => screen.integration === id).map(screen => screen.id) : []
        if (typeof id !== 'string' || !idPattern.test(id) || typeof name !== 'string' || !name.length || name.length > 256 || controls.test(name)
          || typeof running !== 'boolean' || screens.some(screen => typeof screen !== 'string' || !idPattern.test(screen))) throw Error('invalid inventory')
        return { id, name, running, screens }
      })
      if (new Set(integrations.map(item => item.id)).size !== integrations.length) return refuse(503)
      const body = { ok: true, home, integrations }
      if (JSON.stringify(body).includes(token)) return refuse(503)
      return reply(200, body)
    } catch { return refuse(503) }
  }
}
