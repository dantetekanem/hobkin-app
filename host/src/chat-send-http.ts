import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ChatSend, chatTarget, isChatRequest, type ChatSeat, type ChatResult } from './chat-send.ts'

const MAX_BODY = 16_384
export function chatSendHttp(token: string, capture: () => ChatSeat | null, control: ChatSend, inputTimeoutMs = 2000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const inspecting = request.url === '/chat/turn'
    if (!inspecting && request.url !== '/chat/send') return false
    const reply = (status: number, body: ChatResult) => {
      if (!response.destroyed && !response.writableEnded) response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(JSON.stringify(body))
    }
    const reject = (code: number, status: ChatResult['status'] = 'invalid') => { reply(code, { status }); return true }
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') ||
      (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return reject(403)
    if (request.method !== 'POST') return reject(405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reject(401)
    const seat = capture()
    if (!seat || request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || request.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return reject(409, 'stale')
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return reject(415)
    if (Number(request.headers['content-length']) > MAX_BODY) return reject(413)
    let reading = true, bytes = 0
    const chunks: Buffer[] = [], stop = new AbortController()
    const finish = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finish(); stop.abort(); reject(408, 'cancelled') }, inputTimeoutMs)
    response.once('close', () => { finish(); stop.abort() })
    request.once('error', () => { finish(); stop.abort(); reject(400) })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > MAX_BODY) { finish(); reject(413); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      const text = Buffer.concat(chunks, bytes).toString('utf8'); finish()
      let body: unknown
      try { body = JSON.parse(text) } catch { reject(400); return }
      if (inspecting) {
        if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || !('target' in body) || typeof body.target !== 'string' || !chatTarget.test(body.target)) { reject(400); return }
        try { const result = control.inspect(body.target, seat); reply(result.status === 'accepted' ? 200 : 409, result) } catch { reject(503, 'unknown') }
        return
      }
      if (!isChatRequest(body)) { reject(400); return }
      if (!response.destroyed) void control.run(body, seat, stop.signal).then(result => reply(result.status === 'accepted' ? 200 : result.status === 'unknown' ? 503 : 409, result), () => reject(503, 'unknown'))
    })
    return true
  }
}
