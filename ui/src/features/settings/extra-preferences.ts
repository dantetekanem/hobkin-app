import { ANTIGRAVITY_MODEL_PATTERN } from '#shared/protocol/antigravity.ts'
import { CLAUDE_MODELS } from '#shared/protocol/claude-code.ts'
import { HOBKIN_ANTIGRAVITY_EFFORTS, HOBKIN_CLAUDE_EFFORTS } from '#shared/protocol/hobkins.ts'
import { EFFORTS, TIER_IDS } from '#shared/tiers/tiers.ts'
import { baseTheme, applyBaseTheme } from '../../app/base-theme.ts'
import { CONVERSATION_WIDTH, useView } from '../../app/view-store.ts'
import { applyComputeDefaults, readComputeDefaults, subscribeCompute } from '../hobkins/last-compute.ts'
import { useNewHobkin } from '../hobkins/store.ts'
import type { EngineChoice } from '../hobkins/rules.ts'
import { applyPanelLayout, panelPreferences } from '../review/state/panel-preferences.ts'
import { groupChoices } from '../routines/groups.ts'
import { useRoutines } from '../routines/store.ts'
import { readReviewOrder, useReviewOrder } from '../work/review-order.ts'

const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
const member = <T extends string>(list: readonly T[], v: unknown) => list.find(x => x === v)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Only the folder and ordinary engine that prefill the next launch. Never the prompt, job ID or execution grants. */
function launchDefaults(value: unknown) {
  const v = object(value), e = object(v.engine), c = object(v.claude), a = object(v.antigravity), p = object(v.pi)
  const cwd = typeof v.cwd === 'string' && (v.cwd === '~' || v.cwd.startsWith('/')) && v.cwd.length <= 4096 && !v.cwd.includes('\0') ? v.cwd : null
  let engine: EngineChoice | null = null
  const tier = member(TIER_IDS, e.tier)
  if (e.kind === 'tier' && tier) engine = { kind: 'tier', tier }
  if (e.kind === 'pi') engine = { kind: 'pi', model: typeof e.model === 'string' && e.model.length <= 512 ? e.model : null, effort: member(EFFORTS, e.effort) ?? null }
  if (e.kind === 'claude') {
    const model = member(CLAUDE_MODELS, e.model), effort = member(HOBKIN_CLAUDE_EFFORTS, e.effort)
    engine = { kind: 'claude', ...(model && { model }), ...(effort && { effort }) }
  }
  if (e.kind === 'antigravity') {
    const model = typeof e.model === 'string' && ANTIGRAVITY_MODEL_PATTERN.test(e.model) ? e.model : undefined
    const effort = member(HOBKIN_ANTIGRAVITY_EFFORTS, e.effort)
    engine = { kind: 'antigravity', ...(model && { model }), ...(effort && { effort }) }
  }
  const model = member(CLAUDE_MODELS, c.model), effort = member(HOBKIN_CLAUDE_EFFORTS, c.effort)
  const aModel = typeof a.model === 'string' && ANTIGRAVITY_MODEL_PATTERN.test(a.model) ? a.model : undefined
  const aEffort = member(HOBKIN_ANTIGRAVITY_EFFORTS, a.effort)
  const piModel = typeof p.model === 'string' && p.model.length > 0 && p.model.length <= 512 ? p.model : undefined
  const piEffort = member(EFFORTS, p.effort) ?? null
  return {
    cwd,
    engine,
    ...(model && effort ? { claude: { model, effort } } : {}),
    ...(aModel && aEffort ? { antigravity: { model: aModel, effort: aEffort } } : {}),
    ...(piModel ? { pi: { model: piModel, effort: piEffort } } : {}),
  }
}

function widthOf(v: unknown) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(CONVERSATION_WIDTH.min, Math.min(CONVERSATION_WIDTH.max, Math.round(v))) : CONVERSATION_WIDTH.initial
}
function routinesOf(v: unknown) {
  const { view, groups } = object(v)
  return { view: view === 'week' ? 'week' as const : 'all' as const, groups: groupChoices(groups) }
}
const orderOf = (v: unknown) => readReviewOrder(typeof v === 'string' ? v : null)

/** The durable preferences outside the main settings store. Each store still owns its own live actions. */
export const extraPreferences = {
  /** Project only a reviewed live preference. No launch-form, scoped compute or file reads. */
  readNamed(key: string): unknown {
    switch (key) {
      case 'themeChoice': return baseTheme.getState()
      case 'reviewOrder': return orderOf(useReviewOrder.getState().order)
      case 'conversationWidth': return widthOf(useView.getState().conversationWidth)
      case 'routines': return routinesOf(useRoutines.getState())
      case 'reviewPanel': return panelPreferences.getState()
      default: return undefined
    }
  },
  read(home?: string): Record<string, unknown> {
    return {
      themeChoice: baseTheme.getState(), reviewOrder: orderOf(useReviewOrder.getState().order),
      conversationWidth: widthOf(useView.getState().conversationWidth), routines: routinesOf(useRoutines.getState()),
      reviewPanel: panelPreferences.getState(), newHobkin: launchDefaults(useNewHobkin.getState().last),
      lastCompute: readComputeDefaults(home),
    }
  },
  apply(values: Record<string, unknown>, home?: string) {
    const order = orderOf(values.reviewOrder), width = widthOf(values.conversationWidth)
    if (useReviewOrder.getState().order !== order) useReviewOrder.getState().choose(order)
    if (useView.getState().conversationWidth !== width) useView.getState().resizeConversation(width)
    const last = launchDefaults(values.newHobkin)
    if (!same(useNewHobkin.getState().last, last)) useNewHobkin.setState({ last })
    const routines = routinesOf(values.routines), current = useRoutines.getState()
    if (routines.view !== current.view || !same(current.groups, routines.groups)) useRoutines.setState(routines)
    applyPanelLayout(values.reviewPanel)
    applyComputeDefaults(values.lastCompute, home)
    applyBaseTheme(values.themeChoice)
  },
  subscribe(listener: () => void) {
    const stops = [
      baseTheme.subscribe(listener), panelPreferences.subscribe(listener), subscribeCompute(listener),
      useView.subscribe((a, b) => { if (a.conversationWidth !== b.conversationWidth) listener() }),
      useReviewOrder.subscribe((a, b) => { if (a.order !== b.order) listener() }),
      useNewHobkin.subscribe((a, b) => { if (a.last !== b.last) listener() }),
      useRoutines.subscribe((a, b) => { if (a.view !== b.view || a.groups !== b.groups) listener() }),
    ]
    return () => { for (const stop of stops) stop() }
  },
}
