import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { validFinishedAction } from 'hobkin/src/cli/work/finished-actions-access.mjs'
import { failedFinishedAction, type FinishedActionControl, type FinishedActionError, type FinishedActionSeat, type FinishedRequest } from './finished-action-control.ts'

const statuses = { invalid: 400, stale: 409, unavailable: 503, cancelled: 409, busy: 409, forbidden: 403, unauthorized: 401 }
const MAX_BODY = 12 * 1024
export function finishedActionHttp(token: string, capture: () => FinishedActionSeat | null, control: FinishedActionControl) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/work/finished/action') return false
    const reply = (status: number, value: unknown) => {
      if (response.destroyed || response.writableEnded) return
      let text = JSON.stringify(value)
      if (text.includes(token)) { status = 503; text = JSON.stringify(failedFinishedAction('unavailable')) }
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(text)
    }
    const refuse = (status: number, code: FinishedActionError) => { reply(status, failedFinishedAction(code)); return true }
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (request.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    const seat = capture()
    if (!seat || request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home)) return refuse(409, 'stale')
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid')
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')
    const stop = new AbortController()
    let reading = true, bytes = 0
    const chunks: Buffer[] = []
    const finishReading = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finishReading(); stop.abort(); refuse(408, 'cancelled') }, 2000)
    response.once('close', () => { finishReading(); stop.abort() })
    request.once('error', () => { finishReading(); stop.abort(); refuse(400, 'invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > MAX_BODY) { finishReading(); stop.abort(); refuse(413, 'invalid'); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      const text = Buffer.concat(chunks, bytes).toString('utf8')
      finishReading()
      let body: unknown
      try { body = JSON.parse(text) } catch { refuse(400, 'invalid'); return }
      if (!validFinishedAction(body)) { refuse(400, 'invalid'); return }
      if (!response.destroyed) void control.run(body as FinishedRequest, seat.home, seat.epoch, stop.signal).then(result => reply(result.ok ? 200 : statuses[result.error.code], result), () => refuse(503, 'unavailable'))
    })
    return true
  }
}
