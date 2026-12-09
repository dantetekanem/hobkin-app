import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isReminderRequest, matchesReminderReceipt } from 'hobkin/src/cli/reminder-window-contract.mjs'
import { type ReminderOperator, type ReminderCode, type ReminderSeat, type ReminderResult, reminderFailure } from './reminder-operator.ts'

const MAX_BODY = 2048
const MAX_RESULT = 512 * 1024
const statusFor = { invalid: 400, forbidden: 403, unauthorized: 401, unavailable: 503, stale: 409, 'not-found': 404, cancelled: 409, unconfirmed: 503 } as const

/** Exact local, authenticated reminder RPC. Native user approval is never accepted over this transport. */
export function reminderOperatorHttp(token: string, capture: () => ReminderSeat | null, operator: ReminderOperator, inputTimeoutMs = 2000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url !== '/reminders/occurrence') return false
    const reply = (status: number, result: ReminderResult) => {
      if (res.destroyed || res.writableEnded) return
      let text = JSON.stringify(result)
      if (result.ok && (text.includes(token) || Buffer.byteLength(text) > MAX_RESULT)) {
        status = 503
        text = JSON.stringify(reminderFailure('unconfirmed'))
      }
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(text)
    }
    const refuse = (status: number, code: ReminderCode) => { reply(status, reminderFailure(code)); return true }
    const { localPort, remoteAddress } = req.socket
    if (req.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
      || (req.headers.host !== `127.0.0.1:${localPort}` && req.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (req.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(req.headers.authorization ?? '')
    if (!token || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid')
    if (Number(req.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')
    let seat: ReminderSeat | null
    try { seat = capture() } catch { return refuse(503, 'unavailable') }
    if (!seat) return refuse(503, 'unavailable')
    if (req.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || req.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return refuse(409, 'stale')
    const admitted = seat
    const stop = new AbortController()
    let reading = true, bytes = 0
    const chunks: Buffer[] = []
    const stopReading = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { stopReading(); refuse(408, 'cancelled') }, inputTimeoutMs)
    res.once('close', () => { stopReading(); stop.abort() })
    req.once('error', () => { stopReading(); stop.abort(); refuse(400, 'invalid') })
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
      const operation = body
      if (!isReminderRequest(operation) || JSON.stringify(operation).includes(token)) { refuse(400, 'invalid'); return }
      if (!res.destroyed) void operator.run(operation, admitted, stop.signal).then(
        result => {
          if (result.ok && !matchesReminderReceipt(operation,result,admitted.home)) return refuse(503,'unconfirmed')
          reply(result.ok ? 200 : statusFor[result.code], result)
        }, () => refuse(503, 'unconfirmed'))
    })
    return true
  }
}
