import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstatSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isWorkflowTargetAction, type WorkflowTargetAction } from 'hobkin/src/cli/workflow-target-contract.mjs'
import type { HostHandlers, CommandOutcome } from './commands.ts'
import { Unavailable } from './commands.ts'
import type { HobkinApplication } from 'hobkin/src/cli/application.mjs'

/**
 * An integration's workflows (_specs/065-integration-drops): routines in its `workflows/` folder that hobkin's runtime
 * reads. These start one on the user's press and turn one on or off, through the application's own calls. A runtime
 * from before workflows has none of those calls, and the commands say so.
 */

export interface WorkflowSeat {
  /** hobkin's application. Throws, with the reason, while hobkin is not open in this host. */
  app: () => Pick<HobkinApplication, 'startWorkflow' | 'setWorkflowEnabled' | 'workflowObservationVersion'>
  verify?: (candidate?: unknown) => boolean
  accepts?: (id: string, operation: WorkflowTargetAction['operation']) => boolean
}

const NO_WORKFLOWS = "hobkin's runtime in this host has no workflows yet."

/** The runtime's refusal, passed on as the command's, in its own words. */
const refused = (error: unknown): never => {
  throw new Unavailable(error instanceof Error ? error.message : String(error))
}

/** The application's call to start a workflow, or the reason it cannot. */
export function startOf(app: Pick<HobkinApplication, 'startWorkflow'>): (id: string, input?: unknown) => Promise<{ run: string }> {
  const { startWorkflow } = app
  if (typeof startWorkflow !== 'function') throw new Unavailable(NO_WORKFLOWS)
  return (id, input) => startWorkflow.call(app, id, input).catch(refused)
}

export function workflowHandlers({ app, verify, accepts }: WorkflowSeat): Pick<HostHandlers, 'workflow.run' | 'workflow.enable'> {
  return {
    'workflow.run': ({ id, handoff }) => {
      if (handoff) throw new Unavailable('Workflow observation requires the originating native window.')
      if (accepts && !accepts(id,'run')) throw new Unavailable('Workflow handoff is stale.')
      const current = app()
      if (!verify) return startOf(current)(id)
      if (current.workflowObservationVersion !== 1 || typeof current.startWorkflow !== 'function') throw new Unavailable('This runtime cannot verify the observed workflow.')
      return current.startWorkflow(id,undefined,verify).catch(refused)
    },
    'workflow.enable': async ({ id, on, handoff }) => {
      if (handoff) throw new Unavailable('Workflow observation requires the originating native window.')
      if (accepts && !accepts(id,on?'enable':'disable')) throw new Unavailable('Workflow handoff is stale.')
      const current = app()
      const { setWorkflowEnabled } = current
      if (typeof setWorkflowEnabled !== 'function') throw new Unavailable(NO_WORKFLOWS)
      try {
        if (verify && current.workflowObservationVersion !== 1) throw new Unavailable('This runtime cannot verify the observed workflow.')
        return await setWorkflowEnabled.call(current, id, on, verify)
      } catch (error) {
        return refused(error)
      }
    },
  }
}

/** Only the live host's admitted contribution projection, never a folder discovered by the CLI. */
export interface WorkflowAccessSeat {
  home: string
  epoch: string
  catalog: readonly { id: string; name: string; running: boolean }[]
  details: readonly { id: string; paused: boolean; workflowFolder: boolean }[]
  rows?: readonly unknown[]
  lifetime: (id: string) => AbortSignal | undefined
}

const identities = new WeakMap<AbortSignal, string>()
const qualified = /^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9._-]{0,79}$/
const integrationId = /^[a-z0-9][a-z0-9-]{0,63}$/
const words = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
function inventory(seat: WorkflowAccessSeat, prior?: WorkflowTargetAction) {
  if (!Array.isArray(seat.rows)) throw new Unavailable('No current workflow snapshot.')
  const integrations = seat.catalog.flatMap(item => {
    const detail = seat.details.find(detail => detail.id === item.id)
    if (!integrationId.test(item.id) || !words(item.name) || !detail?.workflowFolder) return []
    return [{ id: item.id, name: item.name, state: item.running ? 'running' : detail.paused ? 'paused' : 'unavailable' }]
  })
  const workflows = seat.rows.flatMap(raw => {
    if (!raw || typeof raw !== 'object') return []
    const row = raw as Record<string, unknown>
    const { id, integration, title, enabled, cadence, on } = row
    if (!words(id) || !qualified.test(id) || !words(integration) || id.split('/')[0] !== integration || !words(title) || typeof enabled !== 'boolean' || !(cadence === null || ['daily','weekly','monthly','once'].includes(String(cadence))) || !Array.isArray(on) || !on.every(words)) return []
    if (!integrations.some(item => item.id === integration && item.state === 'running')) return []
    const lifetime = seat.lifetime(integration)
    if (!lifetime || lifetime.aborted) return []
    let identity = identities.get(lifetime)
    if (!identity) { identity = randomUUID(); identities.set(lifetime, identity) }
    // Exclude volatile next/last-run observations, but hash the complete contributed definition privately.
    const { nextRun: _next, lastRun: _last, ...definition } = row
    // The actual runtime's admitted row has its source path; detect an in-place edit or file replacement even before
    // the next scheduler snapshot. A missing source is no longer an available contribution.
    let sourceVersion: string | null = null
    if (typeof row.path === 'string') {
      const stat = lstatSync(row.path, { bigint: true, throwIfNoEntry: false })
      if (!stat?.isFile()) return []
      sourceVersion = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
    }
    if (prior?.id === id && prior.operation !== 'run') {
      // The native switch writer may add/remove enabledAt in its returned snapshot. Preserve the source fingerprint
      // separately; the switch's actual result is the writer receipt, never a later matching row.
      delete definition.enabled
      delete definition.enabledAt
    }
    const version = createHash('sha256').update(JSON.stringify([seat.epoch, identity, definition, sourceVersion])).digest('hex')
    return [{ id, integration, title, enabled, cadence, starts: [...on], presses: on.includes('press'), state: enabled ? 'enabled' : 'disabled', version }]
  })
  if (new Set(workflows.map(row => row.id)).size !== workflows.length || new Set(integrations.map(row => row.id)).size !== integrations.length) throw new Unavailable('Ambiguous workflow identity.')
  return { integrations, workflows }
}

/** Pin the current observed definition and running integration instance across a native handoff. This grants no execution authority. */
export function bindWorkflowTarget(capture: () => WorkflowAccessSeat | null, action: WorkflowTargetAction): ((returning?: boolean, candidate?: unknown) => boolean) | null {
  if (!isWorkflowTargetAction(action)) return null
  const initial = capture()
  if (!initial) return null
  const owner = action.id.split('/')[0]!
  const lifetime = initial.lifetime(owner)
  if (!lifetime || lifetime.aborted) return null
  let stale = false
  let returnVersion: string | undefined
  try { returnVersion = inventory(initial,action).workflows.find(row=>row.id===action.id)?.version } catch { return null }
  const check = (returning = false, candidate?: unknown) => {
    if (stale) return false
    try {
      const seat = capture()
      if (!seat || seat.home !== initial.home || seat.epoch !== action.epoch || seat.lifetime(owner) !== lifetime || lifetime.aborted) { stale = true; return false }
      const selected = candidate === undefined ? seat : {...seat, rows:[candidate]}
      const row = inventory(selected, returning ? action : undefined).workflows.find(item => item.id === action.id)
      stale = !row || row.version !== (returning ? returnVersion : action.version) || (!returning && row.enabled !== action.enabled) || row.presses !== action.presses
        || (action.operation === 'run' && (!row.presses || !row.enabled))
        || (!returning && action.operation !== 'run' && row.enabled === (action.operation === 'enable'))
      return !stale
    } catch { stale = true; return false }
  }
  return check() ? check : null
}

/** A Spotlight ref is offered only from the exact current admitted workflow, bound now (not when chosen). */
export function offerWorkflowTarget(capture: () => WorkflowAccessSeat | null, id: string, spotlightRef: string): { action: WorkflowTargetAction; guard: NonNullable<ReturnType<typeof bindWorkflowTarget>> } | null {
  try {
    const seat = capture()
    if (!seat || !qualified.test(id)) return null
    const row = inventory(seat).workflows.find(item => item.id === id)
    if (!row || !row.enabled || !row.presses) return null
    const action: WorkflowTargetAction = {kind:'workflow-target', id, epoch:seat.epoch, version:row.version, operation:'run', enabled:true, presses:true, spotlightRef}
    const guard = bindWorkflowTarget(capture, action)
    return guard ? { action, guard } : null
  } catch { return null }
}

const handoffPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
type Observation = {status:'unobserved'|'pending'|'refused'} | {status:'run-returned'; run:string} | {status:'switch-saved'; enabled:boolean}
/** Receipt-only registry. It cannot invoke any command. */
export class WorkflowObservations {
  private entry?: { handoff: string; action: WorkflowTargetAction; seat: object; live: () => boolean; guard: (returning?: boolean, candidate?: unknown) => boolean; expires: number; receipt: Observation; used: boolean; verified: boolean }
  private readonly now: () => number
  constructor(now = () => performance.now()) { this.now = now }
  revoke() { this.entry = undefined }
  issue(handoff: string, action: WorkflowTargetAction, seat: object, live: () => boolean, guard: (returning?: boolean, candidate?: unknown) => boolean) {
    if (!handoffPattern.test(handoff) || !live() || !guard()) return false
    this.entry = { handoff, action, seat, live, guard, expires: this.now()+120_000, receipt: { status:'unobserved' }, used:false, verified:false }
    return true
  }
  private current() {
    const e = this.entry
    if (e && (this.now() >= e.expires || !e.live() || !e.guard(e.verified))) this.entry = undefined
    return this.entry
  }
  begin(handoff: unknown, seat: object, id: unknown, operation: unknown) {
    const e = this.current()
    if (!e || e.used || e.handoff !== handoff || e.seat !== seat || e.action.id !== id || e.action.operation !== operation || !e.guard()) return
    e.used = true
    e.receipt = {status:'pending'}
    return {
      accepts: (nextId:string, nextOperation:WorkflowTargetAction['operation']) => this.current()===e && e.guard() && nextId===e.action.id && nextOperation===e.action.operation,
      verify: (candidate?: unknown) => {
        if (this.current() !== e || !e.guard() || candidate === undefined || !e.guard(false,candidate)) return false
        e.verified = true
        return true
      },
      finish: (outcome: CommandOutcome) => {
        if (this.current() !== e || e.receipt.status !== 'pending') return
        const v = outcome.ok ? outcome.value as Record<string, unknown> | undefined : undefined
        e.receipt = !outcome.ok ? {status:'refused'} : !e.verified ? {status:'unobserved'} : e.action.operation === 'run' && typeof v?.run === 'string' && /^once:[a-f0-9]{64}$/.test(v.run) ? {status:'run-returned',run:v.run} : e.action.operation !== 'run' && v?.id === id && v.enabled === (operation === 'enable') ? {status:'switch-saved',enabled:v.enabled} : {status:'unobserved'}
      },
    }
  }
  read(handoff: string): Observation { const e=this.current(); return e?.handoff===handoff ? {...e.receipt} : {status:'unobserved'} }
}

export function workflowsHttp(token: string, capture: () => WorkflowAccessSeat | null, observations?: WorkflowObservations) {
  const auth = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const list = request.url === '/workflows/list'
    const show = /^\/workflows\/show\/([a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9._-]{0,79})$/.exec(request.url ?? '')
    const outcome = /^\/workflows\/outcome\/([a-f0-9-]{36})$/.exec(request.url ?? '')
    if (!list && !show && !outcome) return false
    const reply = (status: number, body: object) => {
      let text = JSON.stringify(body)
      if (text.includes(token)) { status = 503; text = JSON.stringify({ ok: false, error: 'Workflow inventory unavailable.' }) }
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(text)
      return true
    }
    const refuse = (status: number, error: string) => reply(status, { ok: false, error })
    const { remoteAddress, localPort } = request.socket
    if (request.headers.origin !== undefined || !['127.0.0.1', '::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(request.headers.host ?? '')) return refuse(403, 'Local workflow inventory only.')
    if (request.method !== 'GET') return refuse(405, 'Workflow inventory is read-only.')
    const given = Buffer.from(request.headers.authorization ?? '')
    if (given.length !== auth.length || !timingSafeEqual(given, auth)) return refuse(401, 'Unauthorized.')
    try {
      const seat = capture()
      if (!seat || request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home)) return refuse(409, 'No matching live workflow owner.')
      if (outcome) return reply(200, {ok:true,home:seat.home, handoff:outcome[1], ...(observations?.read(outcome[1]!) ?? {status:'unobserved'})})
      const data = inventory(seat)
      const envelope = { ok: true, home: seat.home, epoch: seat.epoch }
      if (list) return reply(200, { ...envelope, ...data })
      const row = data.workflows.find(item => item.id === show![1])
      if (row) return reply(200, { ...envelope, workflow: row })
      const integration = data.integrations.find(item => item.id === show![1].split('/')[0])
      return refuse(404, integration && integration.state !== 'running' ? `Integration ${integration.id} is ${integration.state}; workflow unavailable.` : 'No exact available workflow.')
    } catch { return refuse(503, 'Workflow inventory unavailable.') }
  }
}
