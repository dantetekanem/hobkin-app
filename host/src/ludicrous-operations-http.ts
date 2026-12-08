import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { LudicrousOperations, ludicrousFailure, ludicrousOperationsPath, parseLudicrousOperation, type LudicrousOperationsSeat, type OperationError } from './ludicrous-operations.ts'

const MAX_BODY = 64 * 1024
const MAX_RECEIPT = 1024 * 1024
const statuses = { invalid: 400, forbidden: 403, unauthorized: 401, 'not-found': 404, unavailable: 503, stale: 409, cancelled: 409, busy: 409, unconfirmed: 503 } as const

/** CLI operator boundary only. No Origin, arbitrary dispatch, saved fallback, background confirmation or retry. */
export function ludicrousOperationsHttp(token: string, capture: () => LudicrousOperationsSeat | null, operations: LudicrousOperations, inputTimeoutMs = 3000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    const path = req.url
    if (!ludicrousOperationsPath(path)) return false
    const reply = (status: number, result: Awaited<ReturnType<LudicrousOperations['run']>>) => {
      if (res.destroyed || res.writableEnded) return
      let text = JSON.stringify(result)
      if (result.ok && (text.includes(token) || Buffer.byteLength(text) > MAX_RECEIPT)) {
        status = 503; text = JSON.stringify(ludicrousFailure('unconfirmed'))
      }
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(text)
    }
    const refuse = (status: number, code: OperationError) => { reply(status, ludicrousFailure(code)); return true }
    const { localPort, remoteAddress } = req.socket
    if (req.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
      || (req.headers.host !== `127.0.0.1:${localPort}` && req.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (req.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(req.headers.authorization ?? '')
    if (!token || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid')
    if (Number(req.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')
    let seat: LudicrousOperationsSeat | null
    try { seat = capture() } catch { return refuse(503, 'unavailable') }
    if (!seat) return refuse(503, 'unavailable')
    if (req.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || req.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.root)) return refuse(409, 'stale')
    const admitted = seat
    const controller = new AbortController()
    let reading = true, bytes = 0
    const chunks: Buffer[] = []
    const stopReading = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { stopReading(); refuse(408, 'cancelled') }, inputTimeoutMs)
    res.once('close', () => { stopReading(); controller.abort() })
    req.once('error', () => { stopReading(); controller.abort(); refuse(400, 'invalid') })
    req.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > MAX_BODY) { stopReading(); refuse(413, 'invalid'); return }
      chunks.push(chunk)
    })
    req.once('end', () => {
      if (!reading) return
      const buffer = Buffer.concat(chunks, bytes)
      stopReading()
      let body: unknown
      try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)) } catch { refuse(400, 'invalid'); return }
      const request = parseLudicrousOperation(path, body)
      if (!request || JSON.stringify(request).includes(token)) { refuse(400, 'invalid'); return }
      if (!res.destroyed) void operations.run(request, admitted, controller.signal).then(
        result => reply(result.ok ? 200 : statuses[result.code], result), () => refuse(503, 'unconfirmed'))
    })
    return true
  }
}
