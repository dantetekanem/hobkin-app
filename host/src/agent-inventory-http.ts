import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isHobkinTurn } from '#shared/protocol/hobkins.ts'
import { EFFORTS } from '#shared/tiers/tiers.ts'
import { CLAUDE_MODELS } from '#shared/protocol/claude-code.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { agentTaskRows } from './agent-tasks.ts'
import { inspectAgent, inspectQuery, inspectScheduleRuns, inspectTurnFiles, scheduleOwner } from './agent-activity-inspect.ts'
import type { HobkinConversation } from '#shared/protocol/hobkins.ts'
import type { ScheduleRunsOf } from '#shared/protocol/schedules.ts'

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
type InventorySnapshot = Pick<WireSnapshot, 'connection' | 'busy' | 'runs' | 'hobkins' | 'main'> & Partial<Pick<WireSnapshot, 'jobActivity' | 'mainActivity'>>

interface AgentRow {
  kind: 'main' | 'durable' | 'job'
  id: string
  name: string
  owner: 'user' | 'unknown'
  project: string
  model: string
  effort: string
  requestedEffort?: string
  effectiveEffort?: string | null
  state: 'working' | 'waiting' | 'running' | 'idle' | 'unknown'
}

const CLAUDE_MODEL_SET = new Set<string>(CLAUDE_MODELS)
const EFFORT_SET = new Set<string>([...EFFORTS, 'default'])

// Only structured, reviewed labels; never infer a project from cwd, or a tier's effective model from its name.
const modelName = (value: unknown): string => typeof value === 'string' && value.length <= 128 && (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/.test(value) || CLAUDE_MODEL_SET.has(value) || /^gemini-[A-Za-z0-9._-]+$/.test(value)) && !value.includes('..') ? value : 'unknown'
const effortName = (value: unknown): string => typeof value === 'string' && EFFORT_SET.has(value) ? value : 'unknown'
const optionalEffort = (value: unknown): string | undefined => typeof value === 'string' && EFFORT_SET.has(value) ? value : undefined
const projectName = (value: unknown): string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) && !value.includes('..') ? value : 'unknown'
const metadata = (owner: AgentRow['owner'], values?: { model?: unknown; effort?: unknown; requestedEffort?: unknown; effectiveEffort?: unknown }, project?: unknown) => {
  const requestedEffort = optionalEffort(values?.requestedEffort)
  const effectiveEffort = values?.effectiveEffort === null ? null : optionalEffort(values?.effectiveEffort)
  return {
    owner,
    project: projectName(project),
    model: modelName(values?.model),
    effort: effortName(values?.effort),
    ...(requestedEffort !== undefined ? { requestedEffort } : {}),
    ...(effectiveEffort !== undefined ? { effectiveEffort } : {}),
  }
}

function inventory(snapshot: InventorySnapshot): AgentRow[] {
  if (snapshot.connection !== 'connected' || !Array.isArray(snapshot.runs) || !Array.isArray(snapshot.hobkins)) throw Error('unavailable snapshot')
  const rows: AgentRow[] = [{ kind: 'main', id: 'main:main', name: 'the main hobkin', state: typeof snapshot.busy !== 'boolean' ? 'unknown' : snapshot.busy ? 'working' : 'waiting', ...metadata('user', snapshot.main) }]
  const add = (kind: 'job' | 'durable', id: string, title: string, state: AgentRow['state'], fields: ReturnType<typeof metadata>) => {
    if (typeof id !== 'string' || !idPattern.test(id) || typeof title !== 'string' || !title.trim() || title.length > 256 || controls.test(title)) throw Error('invalid inventory row')
    rows.push({ kind, id: `${kind}:${id}`, name: title, state, ...fields })
  }
  const runsByKey = new Map<string, (typeof snapshot.runs)[number]>()
  for (const item of snapshot.runs) {
    if (typeof item.id === 'string' && typeof item.scheduleId === 'string' && item.scheduleId.startsWith('hobkin.')) {
      const key = `${item.id}\0${item.scheduleId}`
      if (!runsByKey.has(key)) runsByKey.set(key, item)
    }
  }
  for (const hobkin of snapshot.hobkins) {
    const run = hobkin.state === 'working' && hobkin.run ? runsByKey.get(`${hobkin.run}\0hobkin.${hobkin.id}`) : undefined
    const engine = hobkin.engine
    const fallback = engine && engine.kind !== 'tier' ? engine : engine?.kind === 'tier' && engine.effort ? { effort: engine.effort, requestedEffort: engine.effort } : undefined
    add('durable', hobkin.id, hobkin.title, hobkin.state === 'working' || hobkin.state === 'waiting' ? hobkin.state : 'unknown', metadata('user', run ?? fallback))
  }
  // Same membership as agent.list and the dock. A durable conversation's run is not another agent.
  for (const run of snapshot.runs) {
    if ((run.state !== 'running' && run.state !== 'waiting') || run.kind === 'main' || typeof run.id !== 'string' || isHobkinTurn(run)) continue
    add('job', run.id, run.title, run.state === 'running' && run.idle === true ? 'idle' : run.state, metadata('unknown', run, run.work?.slug))
  }
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw Error('duplicate inventory identity')
  return rows
}

export function activeAgentIdentity(snapshot: InventorySnapshot | null, id: string) {
  try { return !!snapshot && inventory(snapshot).some(row => row.id === id) } catch { return false }
}

/** A fixed read-only endpoint projecting only the live agent lists, never the general command plane. */
export function agentInventoryHttp(token: string, canonicalHome: () => string | null, source: () => InventorySnapshot | null, reads?: { binding(): { home: string; dataRoot: string; epoch: string } | null; scheduleRuns(owner: ScheduleRunsOf): Promise<unknown>; files(id: string): Promise<HobkinConversation | null> }) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const tasksRoute = /^\/agents\/tasks\?id=(main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.exec(request.url ?? '')
    const inspect = inspectQuery(request.url ?? '')
    if (request.url !== '/agents/list' && !tasksRoute && !inspect) return false
    const replyJson = (status: number, json: string) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(json)
      return true
    }
    const reply = (status: number, body: object) => replyJson(status, JSON.stringify(body))
    const refuse = (status: number) => reply(status, { ok: false })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
      || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403)
    if (request.method !== 'GET') return refuse(405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401)
    try {
      const home = canonicalHome()
      if (!home || controls.test(home) || request.headers['x-hobkin-home'] !== encodeURIComponent(home)) return refuse(409)
      const snapshot = source()
      if (!snapshot) return refuse(503)
      const agents = inventory(snapshot)
      if (inspect) {
        const binding = reads?.binding()
        if (!binding || binding.home !== home || request.headers['x-hobkin-data-root'] !== encodeURIComponent(binding.dataRoot)) return refuse(409)
        const active = agents.some(row => row.id === inspect.id)
        if (!active && !['schedule-runs','schedule-list'].includes(inspect.action)) return refuse(410)
        const send = (data: object | null) => {
          if (!data) return refuse(503)
          const json = JSON.stringify({ ok: true, home, ...data })
          if (json.includes(token) || Buffer.byteLength(json) > 65536) return refuse(503)
          return replyJson(200, json)
        }
        if (inspect.action === 'schedule-runs' || inspect.action === 'files') {
          if (!reads) return refuse(503)
          const read = async () => {
            const result = inspect.action === 'files' ? await reads.files(inspect.id.slice(8)) : await reads.scheduleRuns(scheduleOwner(inspect.id))
            const current = source()
            const now = reads.binding()
            if (!current || canonicalHome() !== home || !now || now.home !== binding.home || now.dataRoot !== binding.dataRoot || now.epoch !== binding.epoch || inventory(current).some(row => row.id === inspect.id) !== active) return refuse(410)
            return send(inspect.action === 'files' && result ? inspectTurnFiles(current, inspect, result as HobkinConversation) : inspect.action === 'schedule-runs' ? inspectScheduleRuns(result, inspect.id, active) : null)
          }
          void read().catch(() => refuse(503))
          return true
        }
        return send(inspectAgent(snapshot, inspect, token, binding.epoch, active))
      }
      if (tasksRoute) {
        const id = tasksRoute[1]!
        if (!agents.some(row => row.id === id)) return reply(410, { ok: false })
        const tasks = agentTaskRows(snapshot, id)
        if (!tasks) return refuse(503)
        if (tasks.some(task => controls.test(task.title) || task.title.length > 1024 || task.group && (controls.test(task.group) || task.group.length > 1024))) return refuse(503)
        const json = JSON.stringify({ ok: true, home, id, scope: 'retained-activity', tasks })
        if (json.includes(token) || Buffer.byteLength(json) > 65536) return refuse(503)
        return replyJson(200, json)
      }
      const json = JSON.stringify({ ok: true, home, agents })
      if (json.includes(token)) return refuse(503)
      return replyJson(200, json)
    } catch { return refuse(503) }
  }
}
