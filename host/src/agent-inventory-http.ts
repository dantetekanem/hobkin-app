import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isHobkinTurn } from '#shared/protocol/hobkins.ts'
import { EFFORTS } from '#shared/tiers/tiers.ts'
import { CLAUDE_MODELS } from '#shared/protocol/claude-code.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { agentTaskRows } from './agent-tasks.ts'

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
  state: 'working' | 'waiting' | 'running' | 'idle' | 'unknown'
}

// Only structured, reviewed labels; never infer a project from cwd, or a tier's effective model from its name.
const modelName = (value: unknown): string => typeof value === 'string' && value.length <= 128 && (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/.test(value) || (CLAUDE_MODELS as readonly string[]).includes(value) || /^gemini-[A-Za-z0-9._-]+$/.test(value)) && !value.includes('..') ? value : 'unknown'
const effortName = (value: unknown): string => typeof value === 'string' && ([...EFFORTS, 'default'] as string[]).includes(value) ? value : 'unknown'
const projectName = (value: unknown): string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) && !value.includes('..') ? value : 'unknown'
const metadata = (owner: AgentRow['owner'], values?: { model?: unknown; effort?: unknown }, project?: unknown) => ({ owner, project: projectName(project), model: modelName(values?.model), effort: effortName(values?.effort) })

function inventory(snapshot: InventorySnapshot): AgentRow[] {
  if (snapshot.connection !== 'connected' || !Array.isArray(snapshot.runs) || !Array.isArray(snapshot.hobkins)) throw Error('unavailable snapshot')
  const rows: AgentRow[] = [{ kind: 'main', id: 'main:main', name: 'the main hobkin', state: typeof snapshot.busy !== 'boolean' ? 'unknown' : snapshot.busy ? 'working' : 'waiting', ...metadata('user', snapshot.main) }]
  const add = (kind: 'job' | 'durable', id: string, title: string, state: AgentRow['state'], fields: ReturnType<typeof metadata>) => {
    if (typeof id !== 'string' || !idPattern.test(id) || typeof title !== 'string' || !title.trim() || title.length > 256 || controls.test(title)) throw Error('invalid inventory row')
    rows.push({ kind, id: `${kind}:${id}`, name: title, state, ...fields })
  }
  for (const hobkin of snapshot.hobkins) {
    const run = hobkin.state === 'working' && hobkin.run ? snapshot.runs.find(item => item.id === hobkin.run && item.scheduleId === `hobkin.${hobkin.id}`) : undefined
    const engine = hobkin.engine
    add('durable', hobkin.id, hobkin.title, hobkin.state === 'working' || hobkin.state === 'waiting' ? hobkin.state : 'unknown', metadata('user', run ?? (engine && engine.kind !== 'tier' ? engine : undefined)))
  }
  // Same membership as agent.list and the dock. A durable conversation's run is not another agent.
  for (const run of snapshot.runs) {
    if ((run.state !== 'running' && run.state !== 'waiting') || run.kind === 'main' || typeof run.id !== 'string' || isHobkinTurn(run)) continue
    add('job', run.id, run.title, run.state === 'running' && run.idle === true ? 'idle' : run.state, metadata('unknown', run, run.work?.slug))
  }
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw Error('duplicate inventory identity')
  return rows
}

/** A fixed read-only endpoint projecting only the live agent lists, never the general command plane. */
export function agentInventoryHttp(token: string, canonicalHome: () => string | null, source: () => InventorySnapshot | null) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const tasksRoute = /^\/agents\/tasks\?id=(main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.exec(request.url ?? '')
    if (request.url !== '/agents/list' && !tasksRoute) return false
    const reply = (status: number, body: object) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(JSON.stringify(body))
      return true
    }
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
      if (tasksRoute) {
        const id = tasksRoute[1]!
        if (!agents.some(row => row.id === id)) return reply(410, { ok: false })
        const tasks = agentTaskRows(snapshot, id)
        if (!tasks) return refuse(503)
        const json = JSON.stringify({ ok: true, home, id, scope: 'retained-activity', tasks })
        if (json.includes(token) || Buffer.byteLength(json) > 65536 || tasks.some(task => controls.test(task.title) || task.title.length > 1024 || task.group && (controls.test(task.group) || task.group.length > 1024))) return refuse(503)
        return reply(200, JSON.parse(json))
      }
      const body = { ok: true, home, agents }
      if (JSON.stringify(body).includes(token)) return refuse(503)
      return reply(200, body)
    } catch { return refuse(503) }
  }
}
