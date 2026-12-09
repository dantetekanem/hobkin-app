import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { validBackupRequest } from 'hobkin/src/cli/backup-control.mjs'
import { createBackupControl, type BackupSeat, type BackupRequest, type BackupApproval } from './backup-control.ts'

const MAX_BODY = 1024

/** Closed backup endpoint; there is no CLI restore or restart sink. */
export function backupControlHttp(token: string, capture: () => BackupSeat | null, confirm?: BackupApproval) {
  const expected = Buffer.from(`Bearer ${token}`)
  const run = createBackupControl(capture, confirm)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/backup/control') return false
    const reply = (status: number, result: object) => {
      if (!response.writableEnded && !response.destroyed) response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(JSON.stringify(result))
      return true
    }
    const refuse = (status: number, code: string) => reply(status, { ok: false, code })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (request.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    const seat = capture()
    if (!seat || request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || request.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return refuse(409, 'unavailable')
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid')
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')
    const stop = new AbortController()
    const chunks: Buffer[] = []
    let bytes = 0, reading = true
    const finish = () => { reading = false; chunks.length = 0; clearTimeout(timer) }
    const timer = setTimeout(() => { finish(); stop.abort(); refuse(408, 'invalid') }, 2000)
    response.once('close', () => { finish(); stop.abort() })
    request.once('error', () => { finish(); stop.abort(); refuse(400, 'invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > MAX_BODY) { finish(); stop.abort(); refuse(413, 'invalid'); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      const text = Buffer.concat(chunks, bytes).toString('utf8')
      finish()
      let body: BackupRequest
      try { body = JSON.parse(text) } catch { refuse(400, 'invalid'); return }
      if (!validBackupRequest(body)) { refuse(400, 'invalid'); return }
      void run(seat, body, stop.signal).then(result => reply(result.ok ? 200 : 409, result))
    })
    return true
  }
}
