import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { IntegrationHost } from './integration-host.ts'
import { collectionFailure, collectionRequest, type CollectionReadCode } from './integration-collections.ts'

const MAX_BODY = 2048
const statusFor = { invalid: 400, forbidden: 403, unauthorized: 401, stale: 409, unavailable: 503, 'not-found': 404 } as const
export interface IntegrationCollectionSeat { home: string; dataRoot: string; integrations: IntegrationHost; epoch?: string }

/** A narrow local read endpoint; capture must represent the currently open owner and its own integration host. */
export function integrationCollectionsHttp(token: string, capture: () => IntegrationCollectionSeat | null, inputTimeoutMs = 2000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/integrations/collections/read') return false
    const reply = (status: number, body: object) => {
      if (response.destroyed || response.writableEnded) return
      let json = JSON.stringify(body)
      if (status === 200 && json.includes(token)) { status = 503; json = JSON.stringify(collectionFailure('unavailable')) }
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(json)
    }
    const refuse = (code: CollectionReadCode, status = statusFor[code] as number) => { reply(status, collectionFailure(code)); return true }
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
      || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse('forbidden')
    if (request.method !== 'POST') return refuse('invalid', 405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (!token || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse('unauthorized')
    let seat: IntegrationCollectionSeat
    try {
      const current = capture()
      if (!current || !current.home || !current.dataRoot || request.headers['x-hobkin-home'] !== encodeURIComponent(current.home)
        || request.headers['x-hobkin-data-root'] !== encodeURIComponent(current.dataRoot)) return refuse('stale')
      seat = { ...current }
    } catch { return refuse('stale') }
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse('invalid', 415)
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse('invalid', 413)

    const guard = () => {
      const current = capture()
      if (response.destroyed || !current || current.home !== seat.home || current.dataRoot !== seat.dataRoot || current.integrations !== seat.integrations || current.epoch !== seat.epoch) throw Error('Stale collection seat')
    }
    let reading = true
    let bytes = 0
    const chunks: Buffer[] = []
    const finishReading = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finishReading(); refuse('invalid', 408) }, inputTimeoutMs)
    response.once('close', finishReading)
    request.once('error', () => { finishReading(); refuse('invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > MAX_BODY) { finishReading(); refuse('invalid', 413); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      const text = Buffer.concat(chunks, bytes).toString('utf8')
      finishReading()
      let body: unknown
      try { body = JSON.parse(text) } catch { refuse('invalid'); return }
      if (!collectionRequest(body)) { refuse('invalid'); return }
      try { guard() } catch { refuse('stale'); return }
      const { integration, collection, query } = body
      void seat.integrations.readOperatorCollection(integration, collection, query, guard).then(result => {
        try { guard() } catch { refuse('stale'); return }
        if (!result.ok) { refuse(result.error.code); return }
        reply(200, { ok: true, home: seat.home, integration, collection, data: result.data })
      }, () => refuse('unavailable'))
    })
    return true
  }
}
