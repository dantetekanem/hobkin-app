import { turnKind, type Measure, type Stage, type TurnContext } from '../claude-code/timing.ts'

/**
 * Turn timing & token accounting for an Antigravity CLI (`agy acp`) turn (`092-antigravity-cli`), matching
 * hobkin's `run_performance` event schema (`packages/hobkin/src/cli/turn-metrics.mjs`). Pure: no I/O, never throws.
 */

export interface AntigravityTimingStart {
  runId: string
  purpose?: unknown
  scheduleId?: unknown
  model?: string | null
  effort?: string | null
  turn?: TurnContext
}

export type AntigravityTurnFacts = {
  schemaVersion: 1
  runId: string
  sessionId: string
  responses: number
  incomplete: boolean
  firstObservedOutputMs: number | null
  dispatchElapsedMs: number | null
  input: Measure
  output: Measure
  cacheRead: Measure
  cacheWrite: Measure
  estimatedUsd: Measure
  responseDurationMs: Measure
  kind: string
  engine: 'antigravity'
  model: string | null
  effort: string | null
  origin: string
  stages: Partial<Record<Stage, number>>
  steps: { at: number | null; first: number | null; text: number | null; end: number | null; input: number | null; cacheRead: number | null; output: number | null }[]
}

export type AntigravityTurnTiming = ReturnType<typeof antigravityTurnTiming>

const ORIGINS = new Set(['window', 'host', 'tool', 'run'])
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const word = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null)
const span = (from: unknown, to: unknown): number | null =>
  typeof from === 'number' && typeof to === 'number' && isCount(to - from) ? to - from : null
const measure = (value: unknown, complete: boolean): Measure =>
  isCount(value) ? { value, state: complete ? 'complete' : 'partial' } : { value: null, state: 'unavailable' }

export function antigravityTurnTiming(start: AntigravityTimingStart, now = () => performance.now(), wall = Date.now) {
  const known = typeof start.turn?.since === 'number' && Number.isFinite(start.turn.since)
  const origin = known && ORIGINS.has(start.turn?.origin ?? '') ? start.turn!.origin! : 'run'
  const moments: Partial<Record<Stage, number>> = {}
  let since = Number.NaN
  let zero = Number.NaN
  let session: string | null = null
  let model: string | null = word(start.model)
  let effort: string | null = word(start.effort)
  let firstDelta: number | undefined
  let firstText: number | undefined
  let responses = 0
  let finalUsage: Record<string, unknown> | null = null
  let completed = false

  try {
    const entry = wall()
    since = known ? start.turn!.since! : entry
    zero = now() - (entry - since)
  } catch {
    // Clock unavailable.
  }

  const mark = (stage: Stage) => {
    try {
      moments[stage] ??= now()
    } catch {
      // Ignored.
    }
  }

  return {
    spawned(id?: string) {
      if (id) session = id
      mark('spawned')
    },
    ready(id: string, liveModel?: string | null, liveEffort?: string | null) {
      session = word(id) ?? session
      model = word(liveModel) ?? model
      effort = word(liveEffort) ?? effort
      mark('ready')
    },
    prompted() {
      mark('prompted')
      mark('requested')
    },
    observeUpdate(update: Record<string, unknown>) {
      try {
        const at = now()
        const kind = update.sessionUpdate
        if (kind === 'agent_thought_chunk') {
          firstDelta ??= at
          moments.thinking ??= at
        } else if (kind === 'agent_message_chunk') {
          firstDelta ??= at
          firstText ??= at
          moments.text ??= at
        } else if (kind === 'tool_call') {
          firstDelta ??= at
          moments.tool ??= at
        } else if (kind === 'usage_update') {
          responses++
        }
      } catch {
        // Never fail a turn for timing.
      }
    },
    observeUsage(usage: Record<string, unknown> | null | undefined, done = true) {
      if (usage && typeof usage === 'object') finalUsage = usage
      if (done) completed = true
    },
    setBinding(liveModel?: string | null, liveEffort?: string | null) {
      if (liveModel !== undefined) model = word(liveModel) ?? model
      if (liveEffort !== undefined) effort = word(liveEffort) ?? effort
    },
    facts(): AntigravityTurnFacts | null {
      try {
        if (moments.spawned === undefined || !session) return null
        mark('ended')
        const placed = (moment: number | undefined) => span(zero, moment)
        const stages: Partial<Record<Stage, number>> = {}
        const place = (stage: Stage, value: number | null) => {
          if (value !== null) stages[stage] = value
        }
        place('host', span(since, start.turn?.marks?.host))
        place('admitted', span(since, start.turn?.marks?.admitted))
        for (const [stage, at] of Object.entries(moments) as [Stage, number][]) place(stage, placed(at))

        const inputVal = isCount(finalUsage?.inputTokens) ? finalUsage.inputTokens : null
        const outputVal = isCount(finalUsage?.outputTokens) ? finalUsage.outputTokens : null
        const cacheReadVal = isCount(finalUsage?.cachedReadTokens) ? finalUsage.cachedReadTokens : null
        const cacheWriteVal = isCount(finalUsage?.cachedWriteTokens) ? finalUsage.cachedWriteTokens : null
        const incomplete = !completed || finalUsage === null
        const complete = !incomplete
        const stepResponses = Math.max(responses, completed ? 1 : 0)

        return {
          schemaVersion: 1,
          runId: start.runId,
          sessionId: session,
          responses: stepResponses,
          incomplete,
          firstObservedOutputMs: span(moments.prompted, firstDelta),
          dispatchElapsedMs: span(moments.prompted, moments.ended),
          input: measure(inputVal, complete),
          output: measure(outputVal, complete),
          cacheRead: measure(cacheReadVal, complete),
          cacheWrite: measure(cacheWriteVal, complete),
          estimatedUsd: { value: null, state: 'unavailable' },
          responseDurationMs: measure(span(moments.prompted, moments.ended), complete),
          kind: word(start.turn?.kind) ?? turnKind(start),
          engine: 'antigravity',
          model,
          effort,
          origin,
          stages,
          steps: stepResponses > 0
            ? [{
                at: placed(moments.requested ?? moments.prompted),
                first: placed(firstDelta),
                text: placed(firstText),
                end: placed(moments.ended),
                input: inputVal,
                cacheRead: cacheReadVal,
                output: outputVal,
              }]
            : [],
        }
      } catch {
        return null
      }
    },
  }
}
