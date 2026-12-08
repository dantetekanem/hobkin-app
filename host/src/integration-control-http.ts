import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { controlFailure, isIntegrationControlRequest, type IntegrationControl, type IntegrationControlError, type IntegrationControlResult, type IntegrationControlSeat } from './integration-control.ts'

const MAX_BODY = 1024
const statusFor = { invalid: 400, forbidden: 403, unauthorized: 401, unavailable: 503, stale: 409, cancelled: 409, busy: 409, unconfirmed: 503 } as const

/** Exact local endpoint, never a general integration or host command proxy. Closing a waiting request cancels it. */
export function integrationControlHttp(token: string, capture: () => IntegrationControlSeat | null, control: IntegrationControl, inputTimeoutMs = 2000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/integrations/control') return false
    const reply = (status: number, body: IntegrationControlResult) => {
      if (response.destroyed || response.writableEnded) return
      let text = JSON.stringify(body)
      if (body.ok && text.includes(token)) { status = 503; text = JSON.stringify(controlFailure('unconfirmed')) }
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(text)
    }
    const refuse = (status: number, code: IntegrationControlError) => { reply(status, controlFailure(code)); return true }
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
      || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (request.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    const seat = capture()
    if (!seat || request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home)) return refuse(409, 'stale')
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid')
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')

    const stop = new AbortController()
    let reading = true
    let bytes = 0
    const chunks: Buffer[] = []
    const finishReading = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finishReading(); refuse(408, 'cancelled') }, inputTimeoutMs)
    response.once('close', () => { finishReading(); stop.abort() })
    request.once('error', () => { finishReading(); stop.abort(); refuse(400, 'invalid') })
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
      if (!isIntegrationControlRequest(body)) { refuse(400, 'invalid'); return }
      if (!response.destroyed) void control.run(body, seat.home, stop.signal, seat.epoch).then(
        result => reply(result.ok ? 200 : statusFor[result.error.code], result), () => refuse(503, 'unconfirmed'))
    })
    return true
  }
}
