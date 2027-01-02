import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isCatalogRead } from 'hobkin/src/cli/catalog-read.mjs'
import type { catalogReader, CatalogResult } from './catalog-read.ts'
import { isUiDriveAction } from '#shared/protocol/ui-drive.ts'
import { mountedBehindLock, uiDriveFailure, type UiDrive, type UiDriveError, type UiDriveResult } from './ui-drive.ts'

const MAX_BODY = 4096
const statusFor = { 'no-window': 503, 'ambiguous-window': 409, invalid: 400, stale: 409, unavailable: 503, 'autoresearch-extension-unavailable': 503, 'autoresearch-project-unavailable': 503, timeout: 504, unauthorized: 401, forbidden: 403 } as const

/** CLI only. No CORS, dev handshake, query credentials, arbitrary command, or path lookup from the request. */
export function uiDriveHttp(token: string, drive: UiDrive, inputTimeoutMs = 2000, readCatalog?: ReturnType<typeof catalogReader>,
  mountProbe = process.env.HOBKIN_BUILD_MOUNT_PROBE) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const lookup = request.url === '/catalog/read'
    if (!lookup && request.url !== '/ui/run') return false
    const reply = (status: number, result: UiDriveResult | CatalogResult | { mounted: 'hello'; visible: false }) => {
      if (response.destroyed || response.writableEnded) return
      let text = JSON.stringify(result)
      // Even a faulty window must not reflect the host credential in a label or ref.
      if (text.includes(token) || lookup && Buffer.byteLength(text) > 2 * 1024 * 1024) { status = 400; text = JSON.stringify(uiDriveFailure('invalid')) }
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(text)
    }
    const refuse = (status: number, code: UiDriveError) => { reply(status, uiDriveFailure(code)); return true }
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
        || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (request.method !== 'POST') return refuse(405, 'invalid')
    const provided = Buffer.from(request.headers.authorization ?? '')
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return refuse(401, 'unauthorized')
    const home = drive.home
    if (!home || request.headers['x-hobkin-home'] !== encodeURIComponent(home)) return refuse(409, 'stale')
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid')
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')

    let reading = true
    let bytes = 0
    const chunks: Buffer[] = []
    const finishReading = () => {
      reading = false
      clearTimeout(timer)
      chunks.length = 0
    }
    const timer = setTimeout(() => { finishReading(); refuse(408, 'timeout') }, inputTimeoutMs)
    response.once('close', finishReading)
    request.once('error', () => { finishReading(); refuse(400, 'invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > MAX_BODY) { finishReading(); refuse(413, 'invalid'); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      const text = Buffer.concat(chunks, bytes).toString('utf8')
      finishReading()
      let body: unknown
      try { body = JSON.parse(text) } catch { refuse(400, 'invalid'); return }
      if (!body || typeof body !== 'object' || Object.keys(body).length !== 2 || !('v' in body) || body.v !== 1 || !('action' in body) || !isUiDriveAction(body.action)) {
        refuse(400, 'invalid'); return
      }
      // Old clients may still send reads to /ui/run. Refuse them before acquiring a window.
      if (isCatalogRead(body.action)) {
        if (!lookup) return void refuse(400, 'invalid')
        const root = request.headers['x-hobkin-data-root']
        if (!readCatalog || typeof root !== 'string') return void refuse(503, 'unavailable')
        if (!response.destroyed) void readCatalog(body.action, home, root).then(
          result => reply(result.ok ? 200 : 404, result), () => refuse(503, 'unavailable'))
        return
      }
      if (lookup) return void refuse(400, 'invalid')
      // Refresh is exclusively dispatched by the host after a committed settings write.
      if (body.action.kind === 'refresh-settings') { refuse(403, 'forbidden'); return }
      if (!response.destroyed) void drive.run(body.action, home).then(result => {
        // The temporary build process and its own child share a fresh challenge. Ordinary
        // callers still receive "unavailable", even with an authenticated status request.
        if (!result.ok && result[mountedBehindLock] && mountProbe && request.headers['x-hobkin-mount-probe'] === mountProbe) {
          return reply(200, { mounted: 'hello', visible: false })
        }
        reply(result.ok ? 200 : statusFor[result.error.code], result)
      }, () => refuse(503, 'unavailable'))
    })
    return true
  }
}
