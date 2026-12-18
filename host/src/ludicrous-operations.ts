import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { LudicrousPhase, LudicrousPlan, LudicrousRun, LudicrousState, LudicrousTierAgents } from '#shared/protocol/ludicrous.ts'
import { poolTargetOf, type PoolTarget } from '#shared/protocol/pool.ts'
import { projectPublishedPlan } from './ludicrous-plan-http.ts'

/** Inputs to the producer's serialized preview. Neither these inputs nor the returned pin express human approval. */
type Asked = { action: 'plan'; slug: string; idea: string; tier: LudicrousTierAgents; machine?: string }
  | { action: 'go'; runId: string; answers: Record<string, string>; machine?: string }
  | { action: 'resume' | 'stop'; runId: string }
type Action = Asked['action']
interface Display {
  action: Action; slug: string; runId: string | null; phase: LudicrousPhase | null; tier: LudicrousTierAgents
  idea: string; folder: string; branch: string; head: string; base: string; baseCommit: string
  workerMachine: PoolTarget | null; plan: LudicrousPlan | null; answers: Record<string, string>; approved: boolean; hasRemote: boolean
  bindings: Partial<Record<'max' | 'high' | 'mid' | 'fast', { model: string; effort: string }>>
}
export interface LudicrousOperationsConductor {
  previewControl(asked: Asked): Promise<{ pin: object; display: Display }>
  /** Validates the private pin and calls the throwing owner guard INSIDE the ordered native transition at the effect. */
  commitControl(pin: object, assertOwner: () => void): Promise<{ runId: string; slug: string; phase: LudicrousPhase }>
}
export function hasLudicrousOperations(value: unknown): value is LudicrousOperationsConductor {
  return !!value && typeof value === 'object' && 'previewControl' in value && typeof value.previewControl === 'function'
    && 'commitControl' in value && typeof value.commitControl === 'function'
}
export interface LudicrousOperationsSeat {
  home: string; root: string; epoch: string; conductor: LudicrousOperationsConductor
  /** Only the view published by this concrete conductor (not a saved run or a previous owner's frame). */
  state: LudicrousState | undefined
}

type Request = { kind: 'preview'; asked: Asked } | { kind: 'effect'; action: Action; target: string; ticket: string } | { kind: 'follow'; run: string }
const paths = ['/ludicrous/preflight', '/ludicrous/plan/start', '/ludicrous/answers', '/ludicrous/go', '/ludicrous/resume', '/ludicrous/stop', '/ludicrous/follow'] as const
const PATHS = new Set<string>(paths)
export const ludicrousOperationsPath = (url: string | undefined) => url !== undefined && PATHS.has(url)
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const safeLine = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !controls.test(v)
const selector = (v: unknown): v is string => safeLine(v, 256) && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(v)
const choiceId = (v: unknown): v is string => selector(v) && !Object.hasOwn(Object.prototype, v)
const project = (v: unknown): v is string => safeLine(v, 60) && /^[a-z0-9][a-z0-9-]*$/.test(v)
const machineName = (v: unknown): v is string => project(v) && v.length <= 32
const tier = (v: unknown): v is LudicrousTierAgents => v === 30 || v === 50 || v === 100
const revision = (v: unknown) => safeLine(v, 64) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v)
const uuid = (v: unknown): v is string => safeLine(v, 36) && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v)
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const keys = (body: Record<string, unknown>, ...fields: string[]) => Object.keys(body).length === fields.length && fields.every(field => Object.hasOwn(body, field))
const answerMap = (v: unknown): v is Record<string, string> => record(v) && Object.keys(v).length <= 128 && Object.entries(v).every(([k, value]) => choiceId(k) && choiceId(value))
const words = (v: unknown): v is string => typeof v === 'string' && v.length <= 8192 && !!v.trim() && !controls.test(v.replace(/[\n\t]/g, ''))

/** Every path names one operation; no user-selected command, pin contents, confirmation flag or fallback. */
export function parseLudicrousOperation(url: string | undefined, body: unknown): Request | null {
  if (!record(body)) return null
  const machine = body.machine
  const optionalMachine = Object.hasOwn(body, 'machine') ? ['machine'] : []
  if (optionalMachine.length && !machineName(machine)) return null
  const destination = machineName(machine) ? { machine } : {}
  const { run, ticket } = body
  switch (url) {
    case '/ludicrous/preflight': return keys(body, 'project', 'idea', 'tier', ...optionalMachine) && project(body.project) && words(body.idea) && tier(body.tier)
      ? { kind: 'preview', asked: { action: 'plan', slug: body.project, idea: body.idea.trim(), tier: body.tier, ...destination } } : null
    case '/ludicrous/plan/start': return keys(body, 'project', 'ticket') && project(body.project) && uuid(ticket) ? { kind: 'effect', action: 'plan', target: body.project, ticket } : null
    case '/ludicrous/answers': return keys(body, 'run', 'answers', ...optionalMachine) && selector(run) && answerMap(body.answers)
      ? { kind: 'preview', asked: { action: 'go', runId: run, answers: { ...body.answers }, ...destination } } : null
    case '/ludicrous/go': return keys(body, 'run', 'ticket') && selector(run) && uuid(ticket) ? { kind: 'effect', action: 'go', target: run, ticket } : null
    case '/ludicrous/resume': case '/ludicrous/stop': {
      if (!selector(run)) return null
      const action = url === '/ludicrous/resume' ? 'resume' : 'stop'
      if (keys(body, 'run')) return { kind: 'preview', asked: { action, runId: run } }
      return keys(body, 'run', 'ticket') && uuid(ticket) ? { kind: 'effect', action, target: run, ticket } : null
    }
    case '/ludicrous/follow': return keys(body, 'run') && selector(run) ? { kind: 'follow', run } : null
    default: return null
  }
}

export type OperationError = 'invalid' | 'unauthorized' | 'forbidden' | 'not-found' | 'unavailable' | 'stale' | 'cancelled' | 'busy' | 'unconfirmed'
export const ludicrousFailure = (code: OperationError) => ({ ok: false as const, code })
function refusal(error: unknown, fallback: OperationError) {
  const code = record(error) && error.code
  return ludicrousFailure(code === 'invalid' || code === 'unavailable' || code === 'stale' || code === 'busy' ? code : fallback)
}
const phases = ['planning', 'plan-ready', 'building', 'waiting', 'compiling', 'stopped', 'done'] as const
const stoppable = ['planning', 'plan-ready', 'building', 'waiting']
const sameSeat = (left: LudicrousOperationsSeat, right: LudicrousOperationsSeat | null) => !!right && left.home === right.home && left.epoch === right.epoch && left.root === right.root && left.conductor === right.conductor

/** The producer owns the pin. This projection is for display only. Never rebuild a grant from it. */
function previewOf(asked: Asked, d: Display) {
  if (asked.action !== d.action || !project(d.slug) || !tier(d.tier) || !safeLine(d.folder, 4096) || !isAbsolute(d.folder) || !safeLine(d.branch, 256) || !revision(d.head)
    || !safeLine(d.base, 256) || !revision(d.baseCommit) || !answerMap(d.answers) || typeof d.approved !== 'boolean' || typeof d.hasRemote !== 'boolean') return null
  const machine = d.workerMachine === null ? null : poolTargetOf(d.workerMachine)
  if (d.workerMachine !== null && !machine) return null
  if ((asked.action === 'go' || asked.action === 'plan') && asked.machine !== machine?.name) return null
  if (asked.action === 'plan') {
    if (d.slug !== asked.slug || d.idea !== asked.idea || d.tier !== asked.tier || !(d.phase === null && d.runId === null || d.phase === 'stopped' && selector(d.runId))) return null
  } else if (d.runId !== asked.runId || (asked.action === 'go' ? d.phase !== 'plan-ready' : asked.action === 'resume' ? d.phase !== 'stopped' : !d.phase || !stoppable.includes(d.phase))) return null
  const approving = asked.action === 'go' || asked.action === 'resume'
  const plan = approving && d.plan ? projectPublishedPlan(d.plan) : null
  if (approving ? !plan : d.plan !== null || Object.keys(d.answers).length > 0) return null
  const selected = { ...d.answers }
  if (asked.action === 'go' && !(keys(selected, ...Object.keys(asked.answers)) && Object.entries(asked.answers).every(([id, value]) => selected[id] === value))) return null
  const defaults: Record<string, string> = {}
  const questions = plan?.questions ?? []
  const questionIds = new Set(questions.map(q => q.id))
  if (Object.keys(selected).some(id => !questionIds.has(id))) return null
  for (const q of questions) {
    if (!choiceId(q.id) || !q.options.every(o => choiceId(o.id))) return null
    if (Object.hasOwn(selected, q.id)) { if (!q.options.some(o => o.id === selected[q.id])) return null }
    else defaults[q.id] = q.pick
  }
  return { action: d.action, project: d.slug, run: d.runId, tier: d.tier, revision: d.head, phase: d.phase, machine, plan, selected, defaults }
}
type Preview = NonNullable<ReturnType<typeof previewOf>>

function promptFor(p: Preview, d: Display, advice: ReturnType<typeof adviceOf>) {
  const destination = p.machine ? `${p.machine.name} (pairing ${p.machine.pairingId})` : 'This Mac'
  // Keep project prose on a quoted line: it is data, not another button, warning or instruction.
  const quote = (s: string) => JSON.stringify(s)
  const lines = [
    p.action === 'plan' ? 'Start planning ONLY? Five planners work for four rounds on this Mac. This may spend tokens, switches the project branch and holds other Work. This is not approval to build.'
      : p.action === 'stop' ? (d.approved ? `Request Stop for this build? This ends workers and compiles saved work.${d.hasRemote ? ' This can push the branch and update a draft PR.' : ''} An offline worker may remain unconfirmed.` : 'Stop before Go? This stops the run without starting a compile, build or publication.')
      : `${p.action === 'go' ? 'Go: build' : 'Resume building'} this exact plan? This spends tokens. ${d.hasRemote ? 'It can push a branch and open a PR.' : 'No remote is configured for publication.'} It does not merge or deploy.${p.machine ? ' Packet workers receive project source on the named machine.' : ''}`,
    `Project: ${p.project} · folder: ${quote(d.folder)}`, `Run branch: ${quote(d.branch)} · checkout HEAD: ${p.revision}`, `Base: ${quote(d.base)} @ ${d.baseCommit}`,
    `Run: ${p.run ?? '(new)'} · phase: ${p.phase ?? '(new)'} · tier: ${p.tier}`, `${p.action === 'plan' ? 'Packet worker preference only (no grant)' : 'Packet workers'}: ${destination}`,
  ]
  if (p.action !== 'stop' || d.approved) {
    const roles = p.action === 'plan' ? ['max'] as const : ['max', 'high', 'mid', 'fast'] as const
    for (const role of roles) {
      const binding = d.bindings?.[role]
      if (!binding || !safeLine(binding.model, 256) || !safeLine(binding.effort, 64)) return null
      lines.push(`${role}: ${quote(binding.model)} · effort ${quote(binding.effort)}`)
    }
  }
  if (p.action !== 'stop') {
    const row = advice?.tiers.find(row => row.agents === p.tier)
    lines.push(row ? `Published tier estimate: ${row.needsMb} MB; ${row.fits ? 'fits' : 'does not fit'}.${row.risk ? ` Risk: ${quote(row.risk)}` : ''}` : 'Tier fit has not been verified in the published view.')
  }
  if (p.action === 'plan') lines.push(`Idea: ${quote(d.idea)}`)
  if (p.plan) {
    lines.push('Plan areas:')
    for (const a of p.plan.areas) lines.push(`  ${a.id}: ${quote(a.name)}${a.depends.length ? ` after ${a.depends.join(', ')}` : ''}${a.summary ? ` — ${quote(a.summary)}` : ''}`)
    lines.push('Answers for this build (a changed pick can require a planning adjustment):')
    for (const q of p.plan.questions) {
      const id = p.selected[q.id] ?? p.defaults[q.id]
      lines.push(`  ${q.id}: ${quote(q.question)} → ${id}: ${quote(q.options.find(o => o.id === id)!.label)} (${Object.hasOwn(p.selected, q.id) ? 'selected' : 'planner default'})`)
    }
    if (!p.plan.questions.length) lines.push('  No questions.')
  }
  const prompt = lines.join('\n')
  // Do not truncate an approval: an overly large prompt cannot faithfully represent the change in a native dialog.
  return prompt.length <= 8192 ? prompt : null
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
function adviceOf(state: LudicrousState | undefined) {
  const m = state?.machine
  if (!m || !tier(m.picked) || !Array.isArray(m.tiers) || m.tiers.length !== 3 || !m.tiers.every((t, i) => t && t.agents === [30, 50, 100][i]
    && count(t.needsMb) && typeof t.fits === 'boolean' && safeLine(t.line, 2048) && (t.risk === null || safeLine(t.risk, 2048)))) return null
  return { picked: m.picked, tiers: m.tiers.map(({ agents, needsMb, fits, line, risk }) => ({ agents, needsMb, fits, line, risk })) }
}
/** Only observed aggregates. Do not infer running agents from the phase or expose file/agent/packet records. */
function activityOf(r: LudicrousRun) {
  const { running, spawned, tokens, buildingMs } = r
  if (![running, spawned, tokens, buildingMs].every(count) || !Array.isArray(r.areas) || r.areas.length > 24 || !Array.isArray(r.history)) return null
  const ids = r.areas.map(a => a?.id)
  const areaId = (v: unknown): v is string => safeLine(v, 41) && /^[a-z0-9][a-z0-9-]*$/.test(v)
  if (!ids.every(areaId)) return null
  const idSet = new Set(ids)
  if (idSet.size !== ids.length || !r.areas.every(a => safeLine(a.name, 2048) && Array.isArray(a.depends) && a.depends.length <= 24 && a.depends.every(v => idSet.has(v))
    && typeof a.open === 'boolean' && typeof a.done === 'boolean' && typeof a.leader === 'boolean' && count(a.agents) && a.steps && count(a.steps.done) && count(a.steps.total) && a.steps.done <= a.steps.total)) return null
  const history = r.history.slice(-1440)
  if (!history.every(h => h && safeLine(h.at, 24) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(h.at) && Number.isFinite(Date.parse(h.at)) && count(h.running) && count(h.spawned))) return null
  return { running, spawned, tokens, buildingMs, areas: r.areas.map(({ id, name, depends, open, done, steps, agents, leader }) => ({ id, name, depends: [...depends], open, done, steps: { done: steps.done, total: steps.total }, agents, leader })), history: history.map(({ at, running, spawned }) => ({ at, running, spawned })) }
}

function follow(seat: LudicrousOperationsSeat, id: string) {
  if (!seat.state) return ludicrousFailure('unavailable')
  const r = seat.state.run
  if (!r || r.id !== id) return ludicrousFailure('not-found')
  if (!project(r.slug) || !phases.includes(r.phase) || !tier(r.tier) || typeof r.planned !== 'boolean' || !(r.round === null || r.round === 'answers' || [1, 2, 3, 4].includes(r.round))) return ludicrousFailure('unavailable')
  let pr = null, packetWorkers = null
  if (r.pr !== null) {
    if (!r.pr || typeof r.pr.draft !== 'boolean' || !safeLine(r.pr.url, 512) || !/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+\/pull\/[1-9]\d*$/.test(r.pr.url) || new URL(r.pr.url).href !== r.pr.url) return ludicrousFailure('unavailable')
    pr = { url: r.pr.url, draft: r.pr.draft }
  }
  if (r.workerMachine || r.packetWorkers) {
    if (!poolTargetOf(r.workerMachine) || !r.packetWorkers) return ludicrousFailure('unavailable')
    const { queued, running, unknown } = r.packetWorkers
    if (![queued, running, unknown].every(n => Number.isSafeInteger(n) && n >= 0)) return ludicrousFailure('unavailable')
    packetWorkers = { queued, running, unknown }
  }
  const activity = activityOf(r)
  return { ok: true as const, home: seat.home, run: id, project: r.slug, phase: r.phase, tier: r.tier, round: r.round, planned: r.planned, pr, packetWorkers, ...(activity ? { activity } : {}) }
}

interface Ticket {
  seat: LudicrousOperationsSeat; pin: object; action: Action; project: string; run: string | null; prompt: string | null; expires: number
}
interface Options {
  capture(): LudicrousOperationsSeat | null
  /** Only inject the trusted in-app confirmation sheet on a real live Mac desktop; absence is an unconditional refusal. */
  confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>
  now?: () => number
}
/** No spend, run start, stop or transfer at preview. No saved receipts, queued confirmations, or retries. */
export class LudicrousOperations {
  private readonly options: Options
  private readonly tickets = new Map<string, Ticket>()
  private busy = false
  private previewing = 0
  constructor(options: Options) { this.options = options }

  async run(request: Request, admitted: LudicrousOperationsSeat, signal: AbortSignal) {
    const now = this.options.now ?? Date.now
    const capture = () => { try { return this.options.capture() } catch { return null } }
    const seat = capture()
    const ticket = request.kind === 'effect' ? this.tickets.get(request.ticket) : undefined
    if (request.kind === 'effect') this.tickets.delete(request.ticket) // claim once, even on stale, cancellation or concurrent delivery
    if (signal.aborted) return ludicrousFailure('cancelled')
    if (!seat || !sameSeat(admitted, seat)) return ludicrousFailure('stale')
    if (request.kind === 'follow') return follow(seat, request.run)
    if (request.kind === 'preview') {
      if (this.previewing >= 4) return ludicrousFailure('busy')
      this.previewing++
      try {
        const { pin, display } = await seat.conductor.previewControl(request.asked)
        if (signal.aborted) return ludicrousFailure('cancelled')
        if (!sameSeat(seat, capture())) return ludicrousFailure('stale')
        const p = previewOf(request.asked, display)
        if (!p || !record(pin)) return ludicrousFailure('unavailable')
        const currentNow = now()
        for (const [id, t] of this.tickets) if (t.expires <= currentNow || !sameSeat(t.seat, seat)) this.tickets.delete(id)
        if (this.tickets.size >= 32) this.tickets.delete(this.tickets.keys().next().value!)
        const id = randomUUID()
        // Keep only the producer, not a potentially large published state snapshot.
        const advice = adviceOf(seat.state)
        this.tickets.set(id, { seat: { ...seat, state: undefined }, pin, action: p.action, project: p.project, run: p.run, prompt: promptFor(p, display, advice), expires: currentNow + 120_000 })
        return { ok: true as const, home: seat.home, ticket: id, ...p, ...(p.action === 'plan' && advice ? { advice } : {}) }
      } catch (error) { return refusal(error, 'unavailable') } finally { this.previewing-- }
    }
    if (!ticket || !sameSeat(ticket.seat, seat) || ticket.expires <= now() || ticket.action !== request.action || request.target !== (ticket.action === 'plan' ? ticket.project : ticket.run)) return ludicrousFailure('stale')
    if (!ticket.prompt || !this.options.confirm) return ludicrousFailure('unavailable')
    if (this.busy) return ludicrousFailure('busy')
    this.busy = true
    try {
      signal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.min(62_000, ticket.expires - now())))])
      let rejected: OperationError | undefined
      const guard = () => {
        if (signal.aborted) rejected = 'cancelled'
        else if (ticket.expires <= now() || !sameSeat(seat, capture())) rejected = 'stale'
        if (rejected) throw Error('Ludicrous approval is no longer current.')
      }
      let accepted: boolean
      try { accepted = await this.options.confirm(ticket.prompt, signal) } catch { return ludicrousFailure(signal.aborted ? 'cancelled' : 'unavailable') }
      if (accepted !== true || signal.aborted) return ludicrousFailure('cancelled')
      try {
        guard()
        const result = await seat.conductor.commitControl(ticket.pin, guard)
        const eligible = ticket.action === 'stop' ? ['compiling', 'stopped'] : ticket.action === 'plan' ? ['planning'] : ['building', 'planning']
        if (signal.aborted || !sameSeat(seat, capture()) || !selector(result.runId) || ticket.run !== null && result.runId !== ticket.run || result.slug !== ticket.project || !eligible.includes(result.phase)) return ludicrousFailure('unconfirmed')
        return { ok: true as const, home: seat.home, action: ticket.action, project: ticket.project, run: result.runId, phase: result.phase }
      } catch (error) { return rejected ? ludicrousFailure(rejected) : refusal(error, 'unconfirmed') }
    } finally { this.busy = false }
  }
}
