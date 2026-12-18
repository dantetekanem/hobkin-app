import { createHash, randomUUID } from 'node:crypto'
import { MAX_AGENTS } from 'hobkin/src/cli/work/store.mjs'
import { applyExactControl, inspectExactControl } from 'hobkin/src/cli/work/exact-control.mjs'
import type { SheetConfirmation } from './confirm-sheet.ts'

export type WorkControlError = 'invalid' | 'forbidden' | 'unauthorized' | 'unavailable' | 'stale' | 'cancelled' | 'busy' | 'unconfirmed'
interface RequestBase { v: 1; preview: boolean; generation?: string }
export type WorkControlRequest = RequestBase & (
  { action: 'start-now' | 'run-next' | 'skip' | 'back'; row: string }
  | { action: 'proposal'; project: string; value: 'take' | 'skip' }
  | { action: 'issues'; project: string; value: 'off' | 'labeled' | 'all' }
  | { action: 'cancel'; run: string }
  | { action: 'allow'; requestAt: string; accept: boolean }
  | { action: 'workload'; setting: string; value: unknown }
)
export interface ProjectTarget { slug: string; name: string; path: string | null; remote: string | null; state: string; issues: string }
export interface WorkControlEffect { status: 'queued' | 'held' | 'started' | 'updated' | 'cancel-requested'; startedId?: string; reason?: string; project?: ProjectTarget }
export type WorkControlResult = { ok: true; home: string; preview: boolean; generation: string; action: WorkControlRequest['action']; status: 'preview' | WorkControlEffect['status']; startedId?: string; reason?: string; project?: ProjectTarget } | { ok: false; error: { code: WorkControlError } }
export const workControlFailure = (code: WorkControlError): WorkControlResult => ({ ok: false, error: { code } })

const selector = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value)
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const clock = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
function workloadValue(setting: unknown, value: unknown): boolean {
  switch (setting) {
    case 'agents': return integer(value) && value <= MAX_AGENTS
    case 'dailyTokens': case 'shipFirstAt': return integer(value)
    case 'changesADay': return value === null || integer(value)
    case 'autoPick': case 'shipFirst': case 'reviewOnFinish': return typeof value === 'boolean'
    case 'reviewPulls': return typeof value === 'string' && ['none', 'mine', 'waiting', 'both'].includes(value)
    case 'hours': {
      if (value === null) return true
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) return false
      const { from, to } = value as Record<string, unknown>
      return clock(from) && clock(to) && from !== to
    }
    default: return false
  }
}
export function isWorkControlRequest(body: unknown): body is WorkControlRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const r = body as Record<string, unknown>
  if (r.v !== 1 || typeof r.preview !== 'boolean' || (r.preview ? Object.hasOwn(r, 'generation') : !selector(r.generation))) return false
  const base = r.preview ? 3 : 4
  switch (r.action) {
    case 'start-now': case 'run-next': case 'skip': case 'back': return Object.keys(r).length === base + 1 && selector(r.row)
    case 'proposal': case 'issues': return Object.keys(r).length === base + 2 && typeof r.project === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(r.project) && typeof r.value === 'string' && (r.action === 'proposal' ? ['take','skip'] : ['off','labeled','all']).includes(r.value)
    case 'cancel': return Object.keys(r).length === base + 1 && selector(r.run)
    case 'allow': return Object.keys(r).length === base + 2 && typeof r.requestAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.requestAt) && typeof r.accept === 'boolean'
    case 'workload': return Object.keys(r).length === base + 2 && workloadValue(r.setting, r.value)
    default: return false
  }
}

export interface WorkControlSeat {
  home: string
  epoch: string
  root: string
  director: { outlook(): Record<string, unknown>; startExactNow(key: string, guard: () => void): WorkControlEffect }
}
export interface WorkStartTarget { title: string; project: string }
interface Options {
  capture(): WorkControlSeat | null
  confirm(prompt: string, signal: AbortSignal): Promise<boolean>
  confirmStart?(target: WorkStartTarget, signal: AbortSignal): Promise<boolean>
  confirmSheet?(request: SheetConfirmation, signal: AbortSignal): Promise<boolean>
  /** Injected only for isolated tests. */
  inspect?: typeof inspectExactControl
  apply?: typeof applyExactControl
  timeoutMs?: number
}

function workSheetConfirmation(request: WorkControlRequest, observed: { project?: ProjectTarget; proposed?: number }): SheetConfirmation | null {
  if (request.action === 'issues') {
    const project = observed.project?.name?.trim() || request.project
    const before = observed.project?.issues ?? 'unknown'
    const effect = request.value === 'off'
      ? 'Automatic GitHub issue pickup will be turned off. No Work tick starts now.'
      : `Future Work ticks may read GitHub and queue ${request.value === 'all' ? 'matching' : 'labeled'} issues. No Work tick starts now.`
    return {
      from: 'Work',
      question: `Change GitHub issue pickup for ${project}?`,
      detail: `Changes pickup from ${before} to ${request.value}.\n${effect}`,
      approveLabel: 'Save',
    }
  }
  if (request.action === 'proposal') {
    const project = observed.project?.name?.trim() || request.project
    const verb = request.value === 'take' ? 'Add' : 'Skip'
    return {
      from: 'Work',
      question: request.value === 'take' ? `Add ${project} to Work?` : `Skip ${project} in Work?`,
      detail: 'Changes future Work eligibility only. Project files and existing work stay as they are.',
      approveLabel: verb,
    }
  }
  if (request.action === 'allow' && request.accept) {
    return {
      from: 'Work',
      question: 'Approve extra Work tokens for today?',
      detail: `Adds ${observed.proposed} fresh tokens to today’s Work allowance.`,
      approveLabel: 'Approve',
    }
  }
  return null
}
interface Ticket { home: string; epoch: string; root: string; director: WorkControlSeat['director']; fingerprint: string; intent: string; expires: number }
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const intentOf = (request: WorkControlRequest) => {
  switch (request.action) {
    case 'start-now': case 'run-next': case 'skip': case 'back': return digest([request.action, request.row])
    case 'proposal': case 'issues': return digest([request.action, request.project, request.value])
    case 'cancel': return digest([request.action, request.run])
    case 'allow': return digest([request.action, request.requestAt, request.accept])
    case 'workload': return digest([request.action, request.setting, request.value])
  }
}

/** Tickets pin the target, including what the user sees. They never grant approval. */
export class WorkControl {
  private tickets = new Map<string, Ticket>()
  private busy = false
  private readonly options: Options
  constructor(options: Options) { this.options = options }

  async run(request: WorkControlRequest, home: string, epoch: string, signal: AbortSignal): Promise<WorkControlResult> {
    if (!isWorkControlRequest(request)) return workControlFailure('invalid')
    const generation = request.generation ?? randomUUID()
    const ticket = this.tickets.get(generation)
    if (!request.preview) this.tickets.delete(generation)
    if (signal.aborted) return workControlFailure('cancelled')
    const seat = this.options.capture()
    if (!seat || seat.home !== home || seat.epoch !== epoch) return workControlFailure('stale')
    const inspect = this.options.inspect ?? inspectExactControl
    const apply = this.options.apply ?? applyExactControl
    let observed: ReturnType<typeof inspect>
    try { observed = inspect(seat.root, seat.director, request) } catch { return workControlFailure('unavailable') }
    if (!observed) return workControlFailure('stale')
    const fingerprintOf = (snapshot: NonNullable<typeof observed>) => digest(request.action === 'start-now' ? snapshot : snapshot.identity)
    const fingerprint = fingerprintOf(observed)
    const intent = intentOf(request)
    const receipt = { ok: true as const, home, generation, action: request.action, preview: request.preview }
    if (request.preview) {
      for (const [id, ticket] of this.tickets) if (ticket.expires <= Date.now()) this.tickets.delete(id)
      if (this.tickets.size >= 128) this.tickets.delete(this.tickets.keys().next().value!)
      this.tickets.set(generation, { home, epoch, root: seat.root, director: seat.director, fingerprint, intent, expires: Date.now() + 60_000 })
      return { ...receipt, status: 'preview', ...(observed.project ? { project: observed.project } : {}) }
    }
    if (!ticket || ticket.expires <= Date.now() || ticket.home !== home || ticket.epoch !== epoch || ticket.root !== seat.root || ticket.director !== seat.director || ticket.intent !== intent || ticket.fingerprint !== fingerprint) return workControlFailure('stale')
    if (this.busy) return workControlFailure('busy')
    this.busy = true
    signal = AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs ?? 60_000)])
    let rejected: WorkControlError | undefined
    const guard = () => {
      if (signal.aborted) rejected = 'cancelled'
      else if (request.action === 'start-now' && ticket.expires <= Date.now()) rejected = 'stale'
      else {
        const current = this.options.capture()
        if (!current || current.home !== home || current.epoch !== epoch || current.root !== seat.root || current.director !== seat.director) rejected = 'stale'
        else {
          const fresh = inspect(current.root, current.director, request)
          if (!fresh || fingerprintOf(fresh) !== fingerprint) rejected = 'stale'
        }
      }
      if (rejected) throw Error('Work control is no longer current.')
    }
    let verifiedThisTurn = true
    const applyGuard = () => {
      if (verifiedThisTurn) {
        verifiedThisTurn = false
        return
      }
      guard()
    }
    try {
      if (request.action === 'start-now') {
        const target = observed.start
        if (!target || [target.title, target.project].some(word =>
          typeof word !== 'string' || !word.trim() || word.trim() === request.row || (request.row.includes(':') && word.includes(request.row))
        )) return workControlFailure('stale')
        if (!this.options.confirmStart) return workControlFailure('unavailable')
        let accepted: boolean
        verifiedThisTurn = false
        try { accepted = await this.options.confirmStart(target, signal) }
        catch { return workControlFailure(signal.aborted ? 'cancelled' : 'unavailable') }
        if (accepted !== true || signal.aborted) return workControlFailure('cancelled')
      } else if (request.action === 'proposal' || request.action === 'issues' || (request.action === 'allow' && request.accept)) {
        let accepted: boolean
        if (this.options.confirmSheet) {
          const sheetSpec = workSheetConfirmation(request, observed)
          if (!sheetSpec) return workControlFailure('stale')
          verifiedThisTurn = false
          try { accepted = await this.options.confirmSheet(sheetSpec, signal) } catch { return workControlFailure(signal.aborted ? 'cancelled' : 'unavailable') }
        } else {
          const prompt = request.action === 'proposal' || request.action === 'issues' ? request.action==='issues' ? `Change issue pickup for ${observed.project?.name} (${request.project}) at ${observed.project?.path ?? observed.project?.remote ?? 'unknown location'} from ${observed.project?.issues} to ${request.value}? ${request.value==='off'?'Future automatic issue pickup is disabled.':'Future Work ticks may read GitHub and queue matching issues.'} No Work tick is requested now.` : `${request.value} ${observed.project?.name} (${request.project}) at ${observed.project?.path ?? observed.project?.remote ?? 'unknown location'}? This changes future Work eligibility, not project files or existing work.` : `Approve today's exact Work allowance request ${request.requestAt} for ${observed.proposed} fresh tokens?`
          verifiedThisTurn = false
          try { accepted = await this.options.confirm(prompt, signal) } catch { return workControlFailure(signal.aborted ? 'cancelled' : 'unavailable') }
        }
        if (accepted !== true || signal.aborted) return workControlFailure('cancelled')
      }
      if (!verifiedThisTurn) {
        guard()
        verifiedThisTurn = true
      }
      const result = apply(seat.root, seat.director, request, applyGuard)
      return { ...receipt, ...result }
    } catch { return workControlFailure(rejected ?? 'unconfirmed') }
    finally { this.busy = false }
  }
}
