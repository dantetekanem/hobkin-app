import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { existsSync, realpathSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { fileVersion } from 'hobkin/src/cli/file-version.mjs'
import { changeGoal, goalRows } from 'hobkin/src/cli/work/goals.mjs'
import { paths, readProjects } from 'hobkin/src/cli/work/store.mjs'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { Unavailable } from './commands.ts'
import { startGoal, type GoalsSeat } from './work-goals.ts'
import type { WorkInspectSeat } from './work-inspect-http.ts'

export type GoalSeat = WorkInspectSeat & Pick<GoalsSeat, 'start' | 'refresh'> & { planners: readonly Pick<HobkinSummary, 'id' | 'state' | 'waiting'>[] }
type Confirm = (text: string, signal: AbortSignal) => Promise<boolean>
type Action = { action: 'list'; project: string } | { action: 'show' | 'pause' | 'resume' | 'remove'; project: string; goal: string } | { action: 'add'; project: string; words: string }
type Payload = Action & { v: 1; preview?: boolean; generation?: string }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const projectId = (value: unknown) => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(value) && value.length <= 60 && (!value.endsWith('-') || value.length === 60)
const goalId = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{6}$/.test(value)
function parse(value: unknown): Payload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  if (r.v !== 1 || typeof r.action !== 'string' || !projectId(r.project)) return null
  const read = r.action === 'list' || r.action === 'show'
  const fields = [ 'v', 'action', 'project', ...(r.action === 'list' ? [] : r.action === 'add' ? ['words'] : ['goal']), ...(read ? [] : r.preview === true ? ['preview'] : ['preview', 'generation']) ]
  if (Object.keys(r).length !== fields.length || !fields.every(key => Object.hasOwn(r,key))) return null
  if (!read && !(r.preview === true || (r.preview === false && typeof r.generation === 'string' && /^[a-f0-9-]{36}$/.test(r.generation)))) return null
  if (r.action === 'add') {
    if (typeof r.words !== 'string' || !r.words.trim() || r.words.length > 4000 || r.words !== r.words.trim()) return null
  } else if (r.action !== 'list' && (!['show','pause','resume','remove'].includes(r.action) || !goalId(r.goal))) return null
  return r as Payload
}
function observe(seat: GoalSeat, r: Payload) {
  const files = paths(seat.dataRoot, r.project)
  const sources = [join(seat.dataRoot, 'work', 'projects.jsonl'), files.goals, files.items]
  const versions = sources.map(fileVersion)
  const project = readProjects(seat.dataRoot).find(row => row.slug === r.project)
  if (project?.state !== 'chosen') return null
  const rawGoals = goalRows(seat.dataRoot, r.project)
  const plannersById = new Map<string, GoalSeat['planners'][number]>()
  if (rawGoals.length) {
    for (const planner of seat.planners) {
      if (!plannersById.has(planner.id)) plannersById.set(planner.id, planner)
    }
  }
  const rows = rawGoals.map(goal => {
    const planner = goal.hobkin ? plannersById.get(goal.hobkin) : undefined
    return { ...goal, planner: planner ? { state: planner.state, waiting: planner.waiting } : null }
  })
  const row = 'goal' in r ? rows.find(goal => goal.id === r.goal) : undefined
  if (new Set(rows.map(goal => goal.id)).size !== rows.length) return null
  if ('goal' in r && !row || r.action === 'pause' && (row?.phase === 'paused' || row?.phase === 'done') || r.action === 'resume' && row?.phase !== 'paused') return null
  let folder: string | null = null
  if (r.action === 'add') {
    folder = [project.path, files.clone].find((place): place is string => typeof place === 'string' && existsSync(place)) ?? null
    if (!folder) throw new Unavailable(`hobkin has no folder for ${project.name ?? r.project} on this Mac, so it cannot plan a goal there.`)
  }
  const directory = folder ? statSync(folder, { bigint: true }) : null
  if (directory && !directory.isDirectory()) return null
  const folderIdentity = folder && directory ? [realpathSync(folder), directory.dev.toString(), directory.ino.toString()] : null
  if (sources.some((source,index) => fileVersion(source) !== versions[index])) return null
  const fingerprint = digest({ project, folder, folderIdentity, versions })
  return { rows: row ? [row] : rows, fingerprint }
}

/** Only a revision-bound project/goal intent is admitted. Tickets never stand in for the native approval. */
export class ProjectGoalControl {
  private tickets = new Map<string, { home: string; root: string; epoch: string; app: object; fingerprint: string; intent: string; expires: number }>()
  private busy = false
  private capture: () => GoalSeat | null
  private confirm: Confirm
  constructor(capture: () => GoalSeat | null, confirm: Confirm) { this.capture = capture; this.confirm = confirm }
  async run(r: Payload, seat: GoalSeat, signal: AbortSignal): Promise<object> {
    const fail = (code: string) => ({ ok: false, error: { code } })
    const origin = { home: seat.home, dataRoot: seat.dataRoot, epoch: seat.epoch, app: seat.app }
    const current = () => {
      const live = this.capture()
      return live && live.home === origin.home && live.dataRoot === origin.dataRoot && live.epoch === origin.epoch && live.app === origin.app ? live : null
    }
    const live = current()
    if (!live || signal.aborted) return fail('stale')
    const observed = observe(live,r)
    if (!observed) return fail('stale')
    const envelope = { ok:true, home:seat.home, epoch:seat.epoch, action:r.action, project:r.project }
    if (r.action === 'list' || r.action === 'show') return { ...envelope, rows:observed.rows }
    const intent = digest([r.action,r.project,'goal' in r ? r.goal : 'words' in r ? r.words : null])
    const generation = r.generation ?? randomUUID()
    if (r.preview) {
      for (const [id,ticket] of this.tickets) if (Date.now() >= ticket.expires) this.tickets.delete(id)
      if (this.tickets.size >= 100) this.tickets.delete(this.tickets.keys().next().value!)
      this.tickets.set(generation,{ home:seat.home, root:seat.dataRoot, epoch:seat.epoch, app:seat.app, fingerprint:observed.fingerprint, intent, expires:Date.now()+60_000 })
      return { ...envelope, generation, status:'preview', preview:true, ...('goal' in r ? {goal:r.goal} : {}) }
    }
    const ticket = this.tickets.get(generation)
    this.tickets.delete(generation)
    if (!ticket || ticket.home !== seat.home || ticket.root !== seat.dataRoot || ticket.epoch !== seat.epoch || ticket.app !== seat.app || ticket.fingerprint !== observed.fingerprint || ticket.intent !== intent || Date.now() >= ticket.expires) return fail('stale')
    if (this.busy) return fail('busy')
    this.busy = true
    try {
      signal = AbortSignal.any([signal,AbortSignal.timeout(60_000)])
      if (r.action === 'add' || r.action === 'remove') {
        const prompt = r.action === 'add' ? `Start a planner for ${r.project} and save this goal?\n\n${r.words}` : `Remove goal ${r.goal} of ${r.project}? Only its waiting tasks are dropped; running work, branches and PRs stay.\n\n${observed.rows[0]?.words ?? ''}`
        if (!await this.confirm(prompt,signal) || signal.aborted) return fail('cancelled')
      }
      const fresh = current()
      if (!fresh || signal.aborted || observe(fresh,r)?.fingerprint !== ticket.fingerprint) return fail('stale')
      const result = { ...envelope, generation, preview:false }
      if (r.action === 'add') {
        const added = await startGoal({root:()=>fresh.dataRoot,start:fresh.start,refresh:fresh.refresh},r.project,r.words)
        return { ...result, status:'saved', ...added }
      }
      if (!('goal' in r)) return fail('invalid')
      const state = r.action === 'pause' ? 'paused' : r.action === 'resume' ? 'active' : 'removed'
      const changed = changeGoal(fresh.dataRoot,r.project,r.goal,state)
      await fresh.refresh()
      return { ...result, status:'updated', goal:changed.goal.id, state, dropped:changed.dropped }
    } catch { return fail('unconfirmed') } finally { this.busy = false }
  }
}

export function workProjectGoalsHttp(token: string, capture: () => GoalSeat | null, confirm: Confirm) {
  const control = new ProjectGoalControl(capture,confirm)
  const expected = Buffer.from(`Bearer ${token}`)
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url !== '/work/goal') return false
    const reply = (status: number, body: object) => {
      if (res.destroyed || res.writableEnded) return
      let text = JSON.stringify(body)
      if (text.includes(token) || Buffer.byteLength(text) > 2*1024*1024) {status=503;text=JSON.stringify({ok:false,error:{code:'unconfirmed'}})}
      res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'}).end(text)
    }
    const refuse = (status: number, code: string) => {reply(status,{ok:false,error:{code}});return true}
    const actual = Buffer.from(req.headers.authorization ?? '')
    if (req.headers.origin !== undefined || !['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') || ![`127.0.0.1:${req.socket.localPort}`,`localhost:${req.socket.localPort}`].includes(req.headers.host ?? '')) return refuse(403,'forbidden')
    if (actual.length !== expected.length || !timingSafeEqual(actual,expected)) return refuse(401,'unauthorized')
    const seat = capture()
    if (!seat || req.headers['x-hobkin-home'] !== encodeURIComponent(seat.home)) return refuse(409,'stale')
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json' || Number(req.headers['content-length']) > 30_000) return refuse(400,'invalid')
    const stop = new AbortController(); const chunks: Buffer[] = []; let bytes = 0; let done = false
    const finish = () => { done=true;clearTimeout(timer) }
    const timer = setTimeout(()=>{finish();stop.abort();refuse(408,'cancelled')},2000)
    res.once('close',()=>{finish();stop.abort()})
    req.once('error',()=>{finish();stop.abort();refuse(400,'invalid')})
    req.on('data',(chunk:Buffer)=>{if(done)return;bytes+=chunk.length;if(bytes>30_000){finish();stop.abort();refuse(413,'invalid')}else chunks.push(chunk)})
    req.once('end',()=>{
      if(done)return;finish()
      let request: Payload | null
      try {request=parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))}catch{return void refuse(400,'invalid')}
      if(!request)return void refuse(400,'invalid')
      void control.run(request,{...seat},stop.signal).then(body=>reply('ok' in body && body.ok === true ? 200:409,body),()=>refuse(503,'unconfirmed'))
    })
    return true
  }
}
