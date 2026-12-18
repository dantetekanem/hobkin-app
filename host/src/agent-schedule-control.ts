import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ScheduleRunsOf } from '#shared/protocol/schedules.ts'
import { scheduleOwner } from './agent-activity-inspect.ts'

export type ScheduleControlAction = 'cancel' | 'run' | 'pause' | 'resume'
export type ScheduleControlStatus = 'cancelled' | 'run-requested' | 'pause-requested' | 'resume-requested'
export interface CapturedCancellation {
  state: string
  createdAt: string
  cancel(guard: () => boolean): ScheduleControlStatus | 'stale' | 'indeterminate'
}
export interface ScheduleCancelSeat {
  home: string
  dataRoot: string
  epoch: string
  cancellation(owner: ScheduleRunsOf, id: string, action?: ScheduleControlAction): CapturedCancellation | null
}
const handle = /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/
const scheduleId = /^[a-f0-9]{8}$/
const MAX_BODY = 512
const sameSeat = (a: ScheduleCancelSeat | null, b: ScheduleCancelSeat) => !!a && a.home === b.home && a.dataRoot === b.dataRoot && a.epoch === b.epoch

/** One protected action, not the runtime's general schedule or agent command surface. */
export function agentScheduleCancelHttp(token: string, capture: () => ScheduleCancelSeat | null, confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>) {
  const expected = Buffer.from(`Bearer ${token}`)
  const busy = new Set<string>()
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const route = /^\/agent-schedules\/(cancel|run|pause|resume)$/.exec(request.url ?? '')
    if (!route) return false
    const action = route[1] as ScheduleControlAction
    const status = action === 'cancel' ? 'cancelled' : `${action}-requested`
    const replyJson = (status: number, json: string) => {
      if (!response.writableEnded && !response.destroyed) response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(json)
      return true
    }
    const reply = (status: number, result: object) => replyJson(status, JSON.stringify(result))
    const refuse = (status: number, code: string) => reply(status, { ok: false, code })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (request.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    const seat = capture()
    if (!seat || request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || request.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return refuse(409, 'unavailable')
    if (!confirm) return refuse(503, 'unsupported')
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
      let body: { owner?: unknown; id?: unknown }
      try { body = JSON.parse(text) } catch { refuse(400, 'invalid'); return }
      if (!body || typeof body !== 'object' || Object.keys(body).length !== 2 || typeof body.owner !== 'string' || !handle.test(body.owner) || typeof body.id !== 'string' || !scheduleId.test(body.id)) { refuse(400, 'invalid'); return }
      const { owner, id } = body
      const current = () => !stop.signal.aborted && sameSeat(capture(), seat)
      const key = `${seat.epoch}:${id}`
      const apply = async () => {
        if (!current()) return refuse(409, 'stale')
        if (busy.has(key)) return refuse(409, 'busy')
        const target = seat.cancellation(scheduleOwner(owner), id, action)
        if (!target || !['waiting','running','paused'].includes(target.state) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(target.createdAt)) return refuse(409, 'stale')
        busy.add(key)
        try {
          const consequence = action === 'cancel' ? 'This stops this schedule, not the agent’s whole run.' : action === 'pause' ? 'This holds future runs; an in-flight run can finish.' : 'This may immediately run the existing scheduled command or wake its owner.'
          const prompt = `${action[0]!.toUpperCase()}${action.slice(1)} timed agent schedule ${id} owned by ${owner}?\nCreated ${target.createdAt}; currently ${target.state}.\n${consequence}`
          if (!await confirm(prompt, stop.signal)) return refuse(409, 'declined')
          if (!current()) return refuse(409, 'stale')
          const result = target.cancel(current)
          if (result !== status) return refuse(result === 'stale' ? 409 : 503, result === 'stale' ? 'stale' : 'indeterminate')
          const json = JSON.stringify({ ok: true, status, owner, id, home: seat.home })
          if (json.includes(token)) return refuse(503, 'indeterminate')
          return replyJson(200, json)
        } finally { busy.delete(key) }
      }
      void apply().catch(() => refuse(503, 'indeterminate'))
    })
    return true
  }
}
