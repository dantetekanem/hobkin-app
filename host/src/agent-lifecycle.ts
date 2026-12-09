import { createHash } from 'node:crypto'

const handle = /^(?:main:main|durable:[0-9a-f]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const actions = ['show', 'rename', 'change-model', 'change-effort', 'stop', 'end', 'reopen'] as const
export type LifecycleAction = typeof actions[number]
export type LifecycleScope = 'read' | 'identity' | 'current-run' | 'future-turns' | 'current-and-future-turns' | 'durable-conversation' | 'reopen-conversation'
export type LifecycleError = 'invalid' | 'forbidden' | 'unauthorized' | 'unavailable' | 'stale' | 'cancelled' | 'busy' | 'unconfirmed'
export interface LifecycleRequest { v: 1; id: string; action: LifecycleAction; preview: boolean; value?: string; binding?: string }
export interface LifecycleAgent {
  id: string; kind: 'main' | 'durable' | 'job'; name: string
  state: 'working' | 'waiting' | 'running' | 'idle' | 'ended' | 'unknown'
  model?: string; effort?: string; run?: string
  /** Native lifecycle revision, including ended/reopened generations even without a new turn. */
  generation: string
  work?: boolean
}
export type PublicLifecycleAgent = Omit<LifecycleAgent, 'generation' | 'work'>
export interface LifecycleSeat { home: string; epoch: string; agents: readonly LifecycleAgent[] }
export interface LifecycleIntent { agent: LifecycleAgent; scope: LifecycleScope; action: LifecycleAction; value?: string }
export type LifecycleResult = { ok: true; home: string; preview: boolean; agent: PublicLifecycleAgent; scope: LifecycleScope; binding: string; message?: string }
  | { ok: false; error: { code: LifecycleError } }
  | { ok: false; error: { code: 'unconfirmed' }; persisted: { id: string; state: 'ended' } }
export const lifecycleFailure = (code: LifecycleError): LifecycleResult => ({ ok: false, error: { code } })

const bounded = (value: unknown, max: number): value is string => typeof value === 'string' && !!value.trim() && value.length <= max && !controls.test(value)
export function isLifecycleRequest(input: unknown): input is LifecycleRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const { v, id, action, preview, value, binding } = input as Partial<LifecycleRequest>
  if (Object.keys(input).some(key => !['v', 'id', 'action', 'preview', 'value', 'binding'].includes(key)) || v !== 1 || typeof id !== 'string' || !handle.test(id) || !action || !actions.includes(action) || typeof preview !== 'boolean') return false
  if (preview || action === 'show') { if (binding !== undefined) return false }
  else if (typeof binding !== 'string' || !/^[0-9a-f]{64}$/.test(binding)) return false
  if (action === 'stop') return value === 'for-now' || value === 'not-approved'
  if (action === 'rename' || action === 'change-model' || action === 'change-effort') return bounded(value, action === 'rename' ? 120 : 256) && value.trim() === value
  return value === undefined
}

function publicAgent(agent: LifecycleAgent): PublicLifecycleAgent | null {
  const { id, kind, name, state, model, effort, run, generation } = agent
  if (!handle.test(id) || !id.startsWith(`${kind}:`) || !['main', 'durable', 'job'].includes(kind) || !['working', 'waiting', 'running', 'idle', 'ended', 'unknown'].includes(state) || !bounded(name, 256) || !bounded(generation, 256) || [model, effort, run].some(field => field !== undefined && !bounded(field, 256))) return null
  return { id, kind, name, state, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }), ...(run === undefined ? {} : { run }) }
}

function scopeFor(agent: LifecycleAgent, { action, value }: LifecycleRequest): LifecycleScope | null {
  if (action === 'show') return 'read'
  if (agent.kind === 'main' || agent.state === 'unknown') return null
  if (action === 'reopen') return agent.kind === 'durable' && agent.state === 'ended' ? 'reopen-conversation' : null
  if (agent.state === 'ended') return null
  if (action === 'end' || action === 'rename') return agent.kind === 'durable' ? action === 'end' ? 'durable-conversation' : 'identity' : null
  if (action === 'stop') {
    if (value === 'not-approved' && (agent.kind !== 'job' || !agent.work)) return null
    return agent.run && (agent.state === 'running' || agent.state === 'working' || (agent.kind === 'job' && ['waiting', 'idle'].includes(agent.state))) ? 'current-run' : null
  }
  if (agent.kind === 'durable') return agent.state === 'working' && agent.run ? 'current-and-future-turns' : agent.state === 'waiting' ? 'future-turns' : null
  return agent.run && ['running', 'idle'].includes(agent.state) ? 'current-run' : null
}

interface LifecycleOptions {
  capture: () => LifecycleSeat | null
  /** False when the current runtime cannot compare-and-set this operation. */
  supports: (intent: LifecycleIntent) => boolean
  /** Trusted host-only user intent gate, never a command receipt or caller approval. */
  confirm: (intent: LifecycleIntent, signal: AbortSignal) => Promise<boolean>
  /** The only mutation seam. Native operation must check the intent's exact generation/run in its serialized transaction,
   * AND invoke guard directly before the effect. If not possible, supports must return false. */
  effect: (intent: LifecycleIntent, guard: () => void) => Promise<{ message?: string }>
  confirmationTimeoutMs?: number
}

export function lifecyclePrompt({ agent, action, scope, value }: LifecycleIntent): string {
  return `${action} ${agent.kind} ${agent.id} (“${agent.name}”)${value === undefined ? '' : ` to “${value}”`}?\nState: ${agent.state}. Scope: ${scope}.${agent.run ? ` Exact run: ${agent.run}.` : ''}\nChoose Approve only if you intend this exact change.`
}

export class AgentLifecycle {
  private open = false
  private readonly options: LifecycleOptions
  constructor(options: LifecycleOptions) { this.options = options }

  async run(request: LifecycleRequest, home: string, epoch: string, signal: AbortSignal): Promise<LifecycleResult> {
    if (!isLifecycleRequest(request)) return lifecycleFailure('invalid')
    if (signal.aborted) return lifecycleFailure('cancelled')
    const resolve = () => {
      const seat = this.options.capture()
      if (!seat || seat.home !== home || seat.epoch !== epoch) return null
      const matches = seat.agents.filter(row => row.id === request.id)
      if (matches.length !== 1) return null
      const agent = { ...matches[0]! }
      const row = publicAgent(agent)
      if (!row) return null
      const binding = createHash('sha256').update(JSON.stringify([home, epoch, row, agent.generation, agent.work ?? false, request.action, request.value ?? null])).digest('hex')
      return { agent, row, binding }
    }
    const current = resolve()
    if (!current) return lifecycleFailure('stale')
    if (request.binding !== undefined && request.binding !== current.binding) return lifecycleFailure('stale')
    const scope = scopeFor(current.agent, request)
    if (!scope) return lifecycleFailure('unavailable')
    const intent: LifecycleIntent = { agent: current.agent, scope, action: request.action, value: request.value }
    const success = { ok: true as const, home, preview: request.preview, agent: current.row, scope, binding: current.binding }
    if (scope === 'read') return success
    if (!this.options.supports(intent)) return lifecycleFailure('unavailable')
    if (request.preview) return success
    if (this.open) return lifecycleFailure('busy')
    signal = AbortSignal.any([signal, AbortSignal.timeout(this.options.confirmationTimeoutMs ?? 60_000)])
    let rejected: LifecycleError | undefined, guarded = false
    const guard = () => {
      if (signal.aborted) rejected = 'cancelled'
      else if (resolve()?.binding !== current.binding || !this.options.supports(intent)) rejected = 'stale'
      else { guarded = true; return }
      throw Error('Lifecycle intent no longer current.')
    }
    this.open = true
    try {
      let approved: boolean
      try { approved = await this.options.confirm(intent, signal) } catch { return lifecycleFailure(signal.aborted ? 'cancelled' : 'unavailable') }
      if (!approved || signal.aborted) return lifecycleFailure('cancelled')
      try {
        guard()
        guarded = false
        const receipt = await this.options.effect(intent, guard)
        const seat = this.options.capture()
        if (!guarded || signal.aborted || seat?.home !== home || seat.epoch !== epoch) return lifecycleFailure('unconfirmed')
        return { ...success, ...(bounded(receipt.message, 512) ? { message: receipt.message } : {}) }
      } catch (error) {
        // Native End can commit its identity before reporting failed process cleanup. Do not imply a rollback,
        // leak the raw cleanup error, or treat a later lookup (possibly a successor) as commit evidence.
        if (guarded && intent.action === 'end' && intent.agent.kind === 'durable' && error instanceof Error) {
          const native = error as Error & { code?: unknown; persisted?: { id?: unknown; state?: unknown } }
          if (native.code === 'END_CLEANUP_UNCONFIRMED' && native.persisted?.id === intent.agent.id && native.persisted.state === 'ended') {
            return { ok: false, error: { code: 'unconfirmed' }, persisted: { id: intent.agent.id, state: 'ended' } }
          }
        }
        return lifecycleFailure(rejected ?? 'unconfirmed')
      }
    } finally { this.open = false }
  }
}
