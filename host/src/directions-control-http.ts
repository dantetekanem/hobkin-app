import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { DIRECTIONS_MAX_BYTES } from '#shared/protocol/directions.ts'
import { readDirections, saveDirections, validDirectionsVersion } from './directions.ts'

type Seat = { home: string; dataRoot: string; epoch: string }

/** Private local RPC; approval must be obtained in the actual native window, never supplied by the request. */
export function directionsControlHttp(token: string, capture: () => Seat | null, confirm: (prompt: string, signal: AbortSignal) => Promise<boolean>) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url !== '/directions-control') return false
    const reply = (status: number, body: object) => {
      if (!res.destroyed && !res.writableEnded) res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(JSON.stringify(body))
    }
    const refuse = (status: number) => { reply(status, { ok: false }); return true }
    const { localPort, remoteAddress } = req.socket
    if (req.headers.origin !== undefined || !['127.0.0.1', '::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(req.headers.host ?? '')) return refuse(403)
    const actual = Buffer.from(req.headers.authorization ?? '')
    if (!token || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401)
    if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(400)
    let seat: Seat | null
    try { seat = capture() } catch { return refuse(503) }
    if (!seat || req.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || req.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return refuse(409)
    const admitted = seat
    const stop = new AbortController()
    const still = () => {
      const next = capture()
      return !stop.signal.aborted && next?.home === admitted.home && next.dataRoot === admitted.dataRoot && next.epoch === admitted.epoch
    }
    const chunks: Buffer[] = []
    const max = DIRECTIONS_MAX_BYTES * 6 + 1024
    let reading = true, size = 0
    const finish = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finish(); refuse(408) }, 2000)
    res.once('close', () => { finish(); stop.abort() })
    req.once('error', () => { finish(); stop.abort(); refuse(400) })
    req.on('data', (chunk: Buffer) => {
      if (!reading) return
      size += chunk.length
      if (size > max) { finish(); refuse(413); return }
      chunks.push(chunk)
    })
    req.once('end', () => {
      if (!reading) return
      const buffer = Buffer.concat(chunks, size)
      finish()
      void (async () => {
        try {
          const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
          if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(400)
          if (!(body.op === 'get' && Object.keys(body).length === 1 || body.op === 'set' && Object.keys(body).length === 3 && validDirectionsVersion(body.version) && typeof body.text === 'string' && Buffer.byteLength(body.text) <= DIRECTIONS_MAX_BYTES && Buffer.from(body.text).toString('utf8') === body.text)) return refuse(400)
          if (!still()) return refuse(409)
          const approved = await confirm(body.op === 'get' ? 'Share the current private directions with the requesting command? Approve only if you personally started directions get in a trusted terminal.' : `Replace your private home directions from the requesting command? Approve only if you personally prepared this draft and started directions set. Current version: ${body.version}. Draft: ${Buffer.byteLength(body.text)} UTF-8 bytes, SHA-256 ${createHash('sha256').update(body.text).digest('hex')}.`, stop.signal)
          if (!approved || !still()) return refuse(409)
          if (body.op === 'get') {
            const { text, version, exists } = readDirections(admitted.dataRoot)
            if (!still() || text.includes(token)) return refuse(409)
            reply(200, { ok: true, home: admitted.home, op: 'get', text, version, exists })
          } else {
            const saved = saveDirections(admitted.dataRoot, { text: body.text, version: body.version }, still)
            if (!saved.saved || !still()) return refuse(409)
            reply(200, { ok: true, home: admitted.home, op: 'set', version: saved.file.version })
          }
        } catch { refuse(503) }
      })()
    })
    return true
  }
}
