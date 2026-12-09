import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { validReportSettingsRequest, inspectReportSettings, reportSettingsIntent, applyReportSettings } from 'hobkin/src/cli/report-settings.mjs'

interface ReportSettingsSeat { home: string; dataRoot: string; epoch: string }
const MAX_BODY = 1024
const sameSeat = (a: ReportSettingsSeat | null, b: ReportSettingsSeat) => !!a && a.home === b.home && a.dataRoot === b.dataRoot && a.epoch === b.epoch

/** Closed, owner-bound report policy endpoint. Never a generic command proxy or one-shot catch-up. */
export function reportSettingsHttp(token: string, capture: () => ReportSettingsSeat | null, confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>) {
  const expected = Buffer.from(`Bearer ${token}`)
  let busy = false
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/reports/settings') return false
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
      let body: { kind: string; version?: string; on?: boolean; daily?: string | null; pileUp?: number | 'restore' | null }
      try { body = JSON.parse(text) } catch { refuse(400, 'invalid'); return }
      if (!validReportSettingsRequest(body)) { refuse(400, 'invalid'); return }
      const current = () => !stop.signal.aborted && sameSeat(capture(), seat)
      const run = async () => {
        if (!current()) return refuse(409, 'stale')
        if (!body.version) {
          try {
            const result = inspectReportSettings(seat.dataRoot, body.kind)
            return current() ? reply(200, { ok: true, status: 'read', ...result }) : refuse(409, 'stale')
          } catch { return refuse(503, 'unavailable') }
        }
        if (!confirm) return refuse(503, 'unsupported')
        if (busy) return refuse(409, 'busy')
        busy = true
        try {
          const intent = reportSettingsIntent(seat.dataRoot, body)
          if (!intent) return refuse(409, 'stale')
          const prompt = `Change ${body.kind === 'short' ? 'Short reports' : 'Automatic catch-up'} settings?\n${JSON.stringify(intent.change)}\nThis changes future model use, not a request to write a report now.`
          if (!await confirm(prompt, stop.signal)) return refuse(409, 'declined')
          if (!current()) return refuse(409, 'stale')
          const next = reportSettingsIntent(seat.dataRoot, body)
          if (!next || JSON.stringify(next.change) !== JSON.stringify(intent.change)) return refuse(409, 'stale')
          const result = applyReportSettings(seat.dataRoot, body.kind, next.change, body.version)
          return current() ? reply(200, { ok: true, status: 'saved', ...result }) : refuse(503, 'indeterminate')
        } catch { return refuse(503, 'indeterminate') }
        finally { busy = false }
      }
      void run()
    })
    return true
  }
}
