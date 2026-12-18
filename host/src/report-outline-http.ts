import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { realpathSync, statSync } from 'node:fs'
import { deletedReportIds } from 'hobkin/src/cli/reports.mjs'
import { readJobSession, type JobSessionSeat } from './job-session.ts'

export interface ReportOutlineSeat {
  home: string
  dataRoot: string
  epoch: string
  snapshot: JobSessionSeat['snapshot']
  state: JobSessionSeat['state']
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const terminal = new Set(['completed', 'failed', 'interrupted', 'incomplete'])
const limit = 2 * 1024 * 1024
const maxEntries = 256
const statuses = { invalid: 400, 'not-found': 404, unavailable: 503, 'too-large': 413, stale: 409 } as const
class Refusal extends Error {
  readonly code: keyof typeof statuses
  constructor(code: keyof typeof statuses) { super(code); this.code = code }
}
const reject = (code: keyof typeof statuses): never => { throw new Refusal(code) }

type Run = JobSessionSeat extends { state: () => Promise<infer S> } ? S extends { runs: Record<string, infer R> } ? R : never : never

function admission(seat: ReportOutlineSeat, state: Awaited<ReturnType<JobSessionSeat['state']>>, report: string) {
  const snapshot = seat.snapshot()
  const listed = Array.isArray(snapshot.reports) ? snapshot.reports.filter(row => object(row)?.id === report) : []
  if (listed.length !== 1 || deletedReportIds(seat.dataRoot).has(report)) return reject('not-found')
  const completed = object(snapshot.completedJobReports) ?? {}
  const mappings = Object.entries(completed).filter(([, row]) => object(row)?.id === report)
  if (mappings.length > 1) return reject('unavailable')
  const id = mappings[0]?.[0] ?? report
  if ((id !== report && Object.hasOwn(state.runs, report)) || (Object.hasOwn(completed, id) && object(completed[id])?.id !== report)) return reject('unavailable')
  const run = Object.hasOwn(state.runs, id) ? state.runs[id] : undefined
  const meta = object(run)
  if (!run || run.kind !== 'background' || run.harness !== 'pi' || run.legacy || meta?.hobkin != null || typeof run.harnessId !== 'string' || !UUID.test(run.harnessId) || typeof run.result?.sessionId !== 'string' || !run.result.sessionId || typeof meta?.status !== 'string' || !terminal.has(meta.status) || typeof meta.finishedAt !== 'string' || !meta.finishedAt || meta.id !== id) return reject('unavailable')
  const row = object(listed[0])
  if (row?.at !== meta.finishedAt || row?.outcome !== meta.status) return reject('unavailable')
  if (mappings.length && (object(mappings[0]?.[1])?.at !== meta.finishedAt || object(mappings[0]?.[1])?.outcome !== meta.status)) return reject('unavailable')
  const targetHarness = run.harnessId.toLowerCase()
  const targetSession = run.result.sessionId
  for (const key in state.runs) {
    if (!Object.hasOwn(state.runs, key) || key === id) continue
    const other = state.runs[key]
    if (other?.harnessId?.toLowerCase() === targetHarness || other?.result?.sessionId === targetSession) return reject('unavailable')
  }
  return { identity: JSON.stringify([id, Boolean(mappings.length), run.harnessId, run.result.sessionId, meta.status, meta.startedAt, meta.finishedAt]), id, run: { kind: run.kind, harness: run.harness, harnessId: run.harnessId, result: { sessionId: run.result.sessionId } } satisfies Run }
}

const timestamp = (value: unknown): string | null => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null
  const time = new Date(value)
  if (!Number.isFinite(time.getTime())) return null
  const utc = time.toISOString()
  return /^\d{4}-/.test(utc) ? utc : null
}
type Tool = 'read' | 'write' | 'edit' | 'bash' | 'other' | null
type Entry = { kind: 'user-message' | 'assistant-message' | 'tool-call' | 'tool-result' | 'other'; at: string | null; tool: Tool }
const toolName = (name: unknown): Tool => name === 'read' || name === 'write' || name === 'edit' || name === 'bash' ? name : 'other'

function project(rows: Record<string, unknown>[]) {
  const entries: Entry[] = []
  let total = 0
  const append = (kind: Entry['kind'], at: string | null, tool: Tool = null) => {
    total++
    if (entries.length < maxEntries) entries.push({ kind, at, tool })
  }
  for (const row of rows) {
    const at = timestamp(row.timestamp)
    const message = row.type === 'message' ? object(row.message) : null
    if (message?.role === 'user') append('user-message', at)
    else if (message?.role === 'assistant') {
      append('assistant-message', at)
      if (Array.isArray(message.content)) for (const block of message.content) {
        const call = object(block)
        if (call?.type === 'toolCall') append('tool-call', at, toolName(call.name))
      }
    } else if (message?.role === 'toolResult') append('tool-result', at, toolName(message.toolName))
    else append('other', at)
  }
  return { total, omitted: total - entries.length, entries }
}

function pinRoot(seat: ReportOutlineSeat) {
  if (realpathSync(seat.home) !== seat.home) return reject('stale')
  const root = realpathSync(seat.dataRoot)
  const stat = statSync(root)
  if (!stat.isDirectory()) return reject('unavailable')
  return { root, dev: stat.dev, ino: stat.ino }
}

async function outline(capture: () => ReportOutlineSeat | null, pinned: ReportOutlineSeat, disk: ReturnType<typeof pinRoot>, report: string) {
  const current = () => {
    const fresh = capture()
    if (!fresh || fresh.home !== pinned.home || fresh.dataRoot !== pinned.dataRoot || fresh.epoch !== pinned.epoch) return reject('stale')
    const now = pinRoot(fresh)
    if (now.root !== disk.root || now.dev !== disk.dev || now.ino !== disk.ino) return reject('stale')
    return fresh
  }
  current()
  const firstState = await pinned.state()
  const first = admission(current(), firstState, report)
  // The canonical reader sees ONLY the admitted immutable mapping and metadata, never a newly rewired report.
  let saved
  try {
    saved = await readJobSession({ data: () => { current(); return disk.root }, snapshot: () => ({ reports: [{ id: report }], completedJobReports: { [first.id]: { id: report } } }), state: async () => ({ runs: { [first.id]: first.run } }) }, report, limit)
  } catch (error) {
    if (error instanceof Error && error.message === `The saved run exceeds the ${limit.toLocaleString('en-US')}-byte read limit; no partial branch was opened.`) return reject('too-large')
    return reject('unavailable')
  }
  const finalSeat = current()
  const finalState = await finalSeat.state()
  let final
  try { final = admission(current(), finalState, report) } catch { return reject('stale') }
  if (final.identity !== first.identity || saved.run !== first.id || saved.report !== report) return reject('stale')
  return { ok: true, home: pinned.home, report, source: 'saved-branch-outline', ...project(saved.entries), skippedFinal: saved.skipped > 0 }
}

/** Only an authenticated fixed projection, never the raw command/viewer result. */
export function reportOutlineHttp(token: string, capture: () => ReportOutlineSeat | null, inputTimeoutMs = 3000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/reports/saved-run') return false
    const sendJson = (status: number, encoded: string) => {
      if (!response.destroyed && !response.writableEnded) response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(encoded)
      return true
    }
    const reply = (status: number, body: object) => sendJson(status, JSON.stringify(body))
    const refuse = (status: number, code: keyof typeof statuses = 'invalid') => reply(status, { ok: false, code })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403)
    if (request.method !== 'POST') return refuse(405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401)
    let pinned: ReportOutlineSeat | null
    try { pinned = capture() } catch { return refuse(503, 'unavailable') }
    if (!pinned) return refuse(503, 'unavailable')
    if (request.headers['x-hobkin-home'] !== encodeURIComponent(pinned.home)) return refuse(409, 'stale')
    const seat = pinned
    let disk: ReturnType<typeof pinRoot>
    try { disk = pinRoot(seat) } catch { return refuse(503, 'unavailable') }
    const chunks: Buffer[] = []
    let bytes = 0, reading = true
    const stop = () => { reading = false; clearTimeout(timer) }
    const timer = setTimeout(() => { stop(); refuse(408) }, inputTimeoutMs)
    response.once('close', stop)
    request.once('error', () => { stop(); refuse(400) })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > 2048) { stop(); refuse(413, 'too-large'); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      stop()
      let body: Record<string, unknown> | null
      try { body = object(JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))) } catch { return refuse(400) }
      if (!body || Object.keys(body).length !== 1 || typeof body.report !== 'string' || !ID.test(body.report)) return refuse(400)
      if (!response.destroyed) void outline(capture, seat, disk, body.report).then(result => {
        const encoded = JSON.stringify(result)
        return encoded.includes(token) ? refuse(503, 'unavailable') : sendJson(200, encoded)
      }, error => {
        const code = error instanceof Refusal ? error.code : 'unavailable'
        return refuse(statuses[code], code)
      })
    })
    return true
  }
}
