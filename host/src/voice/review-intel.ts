import { deployOf, deployWhy, type Unit } from '#shared/review/assessment.ts'
import { foldNotes, whereInWords, type NoteEntry } from '#shared/review/notes.ts'
import type { VoiceActiveReviewState } from '#shared/protocol/voice.ts'
import type { OpenedReview, ReviewCode, ReviewMap } from '#shared/review/status.ts'
import type { Review, ReviewNode, StoryStep } from '#shared/review/types.ts'

export interface ReviewIntelSeat {
  reviewGet?: (id: string) => Promise<OpenedReview>
  reviewMap?: (id: string) => Promise<ReviewMap>
  reviewCode?: (id: string, node: string) => Promise<ReviewCode>
}

export interface VoiceReviewCache {
  id: string
  head: string
  revision?: string
  loadedAt: number
  opened?: OpenedReview
  map?: ReviewMap
  codeByNode: Map<string, ReviewCode>
  codeInFlight: Map<string, Promise<ReviewCode | null>>
}

export interface StepPreview {
  stepId?: string
  step: number
  title: string
  level?: string
}

export interface ReviewStepIntel {
  reviewId: string
  reviewTitle: string
  outdated: boolean
  step?: number
  totalSteps?: number
  stepId?: string
  stepKind?: string
  stepTitle?: string
  storyText?: string
  wholeGraph?: boolean
  overview?: {
    summary: string
    deploy?: 'safe' | 'risky' | null
    deployWhy?: string
    counts?: { needsYou: number; worthALook: number; safe: number }
    description?: string
    notices?: string[]
    risk?: string
    openComments?: number
    openQuestions?: number
  }
  unit?: {
    id: string
    title: string
    level: string
    critical: boolean
    where?: string
    what?: string
    catch?: string
    whyLevel?: string[]
    proof?: string
    exposure?: string
    undo?: string
    questions?: string[]
    watch?: string[]
    members?: Array<{ name: string; what: string }>
    diffExcerpts?: Array<{ path: string; lines?: [number, number]; why: string; diff: string }>
  }
  focusNodes?: Array<{
    id: string
    kind: string
    title: string
    path?: string
    change?: string
    stats?: string
    summary: string
    io?: { in: string; out: string }
    status?: string
    level?: string
    warning?: string
    unwired?: string
    attention?: { tier: string; reasons: string[] }
    runsFrom?: string
    assertionsRemoved?: number
  }>
  tests?: Array<{
    id: string
    title: string
    path?: string
    status?: string
    change?: string
    assertionsRemoved?: number
  }>
  connections?: string[]
  code?: Array<{
    node: string
    title: string
    path?: string
    parts: Array<{ side: 'added' | 'deleted'; startLine: number; endLine: number; text: string }>
  }>
  notes?: Array<{
    id: string
    intent: string
    author: string
    about: string
    text: string
  }>
  prevStep?: StepPreview
  nextStep?: StepPreview
}

const PREWARM_NODE_LIMIT = 10
const RULE_PREFIX = /^Floor rule \d+:\s*/i

function truncate(text: string | undefined, max = 360): string {
  if (!text) return ''
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`
}

function cleanReason(raw: string): string {
  const trimmed = raw.trim().replace(RULE_PREFIX, '')
  if (!trimmed) return ''
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
}

/** Builds a lightweight ReviewMap directly from an OpenedReview with zero extra host calls. */
export function reviewMapFromOpened(id: string, opened: OpenedReview): ReviewMap {
  const { review, notes, status } = opened
  return {
    id,
    title: review.change.title,
    summary: review.summary,
    ...(review.change.description?.trim() ? { description: review.change.description } : {}),
    head: review.change.head,
    outdated: status.stale,
    notices: review.notices,
    nodes: review.nodes.map(({ id: node, kind, title, subtitle, summary, io, status: state, warning }) => ({
      id: node,
      kind,
      title,
      ...(subtitle ? { path: subtitle } : {}),
      summary,
      ...(io ? { io } : {}),
      ...(state ? { status: state } : {}),
      ...(warning ? { warning } : {}),
    })),
    wires: review.edges.map(({ id: wire, from, to, kind, label, certainty }) => ({
      id: wire,
      from,
      to,
      kind,
      ...(label ? { label } : {}),
      ...(certainty === 'model' ? { proposed: true as const } : {}),
    })),
    paths: review.paths ?? [],
    steps: review.story.map((step, index) => ({
      id: step.id,
      step: index + 1,
      title: step.title,
      focus: step.focus,
      ...(step.path ? { path: step.path } : {}),
    })),
    notes: foldNotes(notes.entries as NoteEntry[])
      .filter((note) => note.intent !== 'question' || note.sent == null)
      .map((note) => ({
        id: note.id,
        step: review.story.findIndex((step) => step.id === note.step) + 1,
        about: whereInWords(review, note),
        intent: note.intent,
        author: note.author,
        text: note.text,
        sent: note.sent != null,
      })),
  }
}

/** Loads and caches a review's full model + assessment + map, then pre-warms focused node code snippets in the background. */
export async function warmReviewCache(
  seat: ReviewIntelSeat,
  id: string,
  existing?: VoiceReviewCache,
): Promise<VoiceReviewCache | null> {
  let opened: OpenedReview | undefined
  let map: ReviewMap | undefined

  if (seat.reviewGet) {
    try {
      opened = await seat.reviewGet(id)
      map = reviewMapFromOpened(id, opened)
    } catch {
      // Fall back to reviewMap when reviewGet is unavailable or the review is not ready.
    }
  }

  if (!map && seat.reviewMap) {
    try {
      map = await seat.reviewMap(id)
    } catch {
      return null
    }
  }

  if (!opened && !map) return null

  const head = opened?.review.change.head ?? map?.head ?? ''
  const revision = opened?.review.snapshot
  const reuseCode = existing && existing.id === id && existing.head === head && existing.revision === revision
  const cache: VoiceReviewCache = {
    id,
    head,
    revision,
    loadedAt: Date.now(),
    ...(opened ? { opened } : {}),
    ...(map ? { map } : {}),
    codeByNode: reuseCode ? existing.codeByNode : new Map(),
    codeInFlight: reuseCode ? existing.codeInFlight : new Map(),
  }

  // Non-blocking pre-warm of code snippets for the first focused nodes so step moves hit memory (<1ms).
  if (seat.reviewCode) {
    const candidateNodes: string[] = []
    const seen = new Set<string>()
    const addNode = (nodeId: string) => {
      if (seen.has(nodeId) || candidateNodes.length >= PREWARM_NODE_LIMIT) return
      if (opened) {
        const node = opened.review.nodes.find((n) => n.id === nodeId)
        if (!node || node.anchors.length === 0) return
      }
      seen.add(nodeId)
      candidateNodes.push(nodeId)
    }
    if (opened) {
      for (const step of opened.review.story) {
        for (const focusId of step.focus) addNode(focusId)
      }
    } else if (map) {
      for (const step of map.steps) {
        for (const focusId of step.focus) addNode(focusId)
      }
    }
    if (candidateNodes.length > 0) {
      void Promise.all(candidateNodes.map((nodeId) => loadNodeCode(cache, seat, nodeId))).catch(() => {})
    }
  }

  return cache
}

export async function loadNodeCode(
  cache: VoiceReviewCache,
  seat: ReviewIntelSeat,
  nodeId: string,
): Promise<ReviewCode | null> {
  const cached = cache.codeByNode.get(nodeId)
  if (cached) return cached
  if (!seat.reviewCode) return null
  if (cache.opened) {
    const node = cache.opened.review.nodes.find((entry) => entry.id === nodeId)
    if (!node || node.anchors.length === 0) return null
  }
  const existingPromise = cache.codeInFlight.get(nodeId)
  if (existingPromise) return existingPromise

  const pending = seat
    .reviewCode(cache.id, nodeId)
    .then((code) => {
      cache.codeByNode.set(nodeId, code)
      return code
    })
    .catch(() => null)
    .finally(() => {
      cache.codeInFlight.delete(nodeId)
    })

  cache.codeInFlight.set(nodeId, pending)
  return pending
}

/** Resolves a node id, symbol title, or file path query against the cached review. */
export function resolveReviewNodeId(cache: VoiceReviewCache | undefined, rawQuery: string | undefined): string | undefined {
  const query = rawQuery?.trim()
  if (!query) return undefined
  if (!cache) return query

  const nodes = cache.opened?.review.nodes ?? cache.map?.nodes ?? []
  if (nodes.length === 0) return query

  const exactId = nodes.find((n) => n.id === query)
  if (exactId) return exactId.id

  const lower = query.toLowerCase()
  const ciId = nodes.find((n) => n.id.toLowerCase() === lower)
  if (ciId) return ciId.id

  const exactTitle = nodes.find((n) => n.title.toLowerCase() === lower)
  if (exactTitle) return exactTitle.id

  const titleMatch = nodes.find((n) => n.title.toLowerCase().includes(lower))
  if (titleMatch) return titleMatch.id

  const pathMatch = nodes.find((n) => {
    const p = 'subtitle' in n ? n.subtitle : 'path' in n ? n.path : undefined
    return typeof p === 'string' && p.toLowerCase().includes(lower)
  })
  if (pathMatch) return pathMatch.id

  return query
}

export interface ResolvedStepMove {
  /** 1-based step index matching the visible UI story (or raw story when no UI stepOrder is known). */
  uiStep?: number
  totalUiSteps?: number
  /** Step id (`StoryStep.id`) when known. */
  stepId?: string
  /** Underlying 1-based `review.story` step number for host `review.show`. */
  rawStep?: number
  /** Relative step delta for exact keyboard-equivalent `session.step(delta)` in the UI. */
  delta?: number
  /** Underlying StoryStep from `OpenedReview`, if loaded. */
  storyStep?: StoryStep
  /** Focus node ids of the target step, if known. */
  stepFocus?: string[]
  stepTitle?: string
}

function parseStepCommand(raw: unknown):
  | { kind: 'number'; value: number }
  | { kind: 'delta'; value: number }
  | { kind: 'first' }
  | { kind: 'last' }
  | { kind: 'current' }
  | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return { kind: 'number', value: raw }
  }
  if (typeof raw !== 'string') return null
  const text = raw.trim().toLowerCase()
  if (!text) return null
  if (/^\d+$/.test(text)) {
    const n = Number(text)
    return n >= 1 ? { kind: 'number', value: n } : null
  }
  if (text === 'next' || text === 'forward' || text === 'advance' || text === '+1') return { kind: 'delta', value: 1 }
  if (text === 'prev' || text === 'previous' || text === 'back' || text === 'backward' || text === '-1') return { kind: 'delta', value: -1 }
  if (text === 'first' || text === 'start' || text === 'opening' || text === 'summary' || text === 'overview') return { kind: 'first' }
  if (text === 'last' || text === 'end' || text === 'closing' || text === 'finish') return { kind: 'last' }
  if (text === 'current' || text === 'this' || text === 'here') return { kind: 'current' }

  const nextMany = /^(?:next|forward|\+)\s*(\d+)$/.exec(text)
  if (nextMany) {
    const n = Math.max(1, Math.min(50, Number(nextMany[1])))
    return { kind: 'delta', value: n }
  }
  const prevMany = /^(?:prev|previous|back|-)\s*(\d+)$/.exec(text)
  if (prevMany) {
    const n = Math.max(1, Math.min(50, Number(prevMany[1])))
    return { kind: 'delta', value: -n }
  }
  return null
}

/**
 * Resolves a step command ("next", "prev", "3", "first", "last", "current", "next 2") against both the
 * UI's live visible `stepOrder` (when open on screen) and the host's cached review story.
 */
export function resolveStepMove(options: {
  rawStepInput: unknown
  cache?: VoiceReviewCache
  uiState?: VoiceActiveReviewState | null
  sessionStep?: number
  sessionStepOrder?: string[]
  sessionTotalSteps?: number
}): ResolvedStepMove | null {
  const cmd = parseStepCommand(options.rawStepInput)
  if (!cmd) return null

  const review = options.cache?.opened?.review
  const mapSteps = options.cache?.map?.steps
  const stepOrder =
    options.uiState?.stepOrder && options.uiState.stepOrder.length > 0
      ? options.uiState.stepOrder
      : options.sessionStepOrder && options.sessionStepOrder.length > 0
        ? options.sessionStepOrder
        : review
          ? review.story.map((s) => s.id)
          : undefined

  const totalUiSteps =
    options.uiState?.totalSteps ??
    stepOrder?.length ??
    options.sessionTotalSteps ??
    mapSteps?.length ??
    0

  const currentUiStep = options.uiState?.step ?? options.sessionStep ?? 0

  let targetUiStep: number
  let delta: number | undefined

  if (cmd.kind === 'number') {
    targetUiStep = totalUiSteps > 0 ? Math.min(totalUiSteps, Math.max(1, cmd.value)) : cmd.value
  } else if (cmd.kind === 'first') {
    targetUiStep = 1
  } else if (cmd.kind === 'last') {
    targetUiStep = Math.max(1, totalUiSteps)
  } else if (cmd.kind === 'current') {
    targetUiStep = Math.max(1, currentUiStep || 1)
  } else {
    // Relative delta: when already on a valid step, also send `delta` so UI calls `session.step(delta)` like ArrowRight/ArrowLeft.
    const base = currentUiStep >= 1 ? currentUiStep : cmd.value > 0 ? 0 : 1
    targetUiStep = totalUiSteps > 0 ? Math.min(totalUiSteps, Math.max(1, base + cmd.value)) : Math.max(1, base + cmd.value)
    if (options.uiState && options.uiState.step >= 1) {
      delta = cmd.value
    }
  }

  const stepId = stepOrder?.[targetUiStep - 1] ?? mapSteps?.[targetUiStep - 1]?.id
  let rawStep: number | undefined
  let storyStep: StoryStep | undefined
  let stepFocus: string[] | undefined
  let stepTitle: string | undefined

  if (review) {
    const rawIdx = stepId ? review.story.findIndex((s) => s.id === stepId) : targetUiStep - 1
    if (rawIdx >= 0 && rawIdx < review.story.length) {
      rawStep = rawIdx + 1
      storyStep = review.story[rawIdx]
      stepFocus = storyStep?.focus
      stepTitle = storyStep?.title
    }
  } else if (mapSteps && targetUiStep >= 1 && targetUiStep <= mapSteps.length) {
    const m = mapSteps.find((s) => stepId && s.id === stepId) ?? mapSteps[targetUiStep - 1]
    rawStep = m?.step ?? targetUiStep
    stepFocus = m?.focus
    stepTitle = m?.title
  } else {
    rawStep = targetUiStep
  }

  return {
    uiStep: targetUiStep,
    ...(totalUiSteps > 0 ? { totalUiSteps } : {}),
    ...(stepId ? { stepId } : {}),
    ...(rawStep !== undefined ? { rawStep } : {}),
    ...(delta !== undefined ? { delta } : {}),
    ...(storyStep ? { storyStep } : {}),
    ...(stepFocus ? { stepFocus } : {}),
    ...(stepTitle ? { stepTitle } : {}),
  }
}

function findUnitForStep(
  units: readonly Unit[] | undefined,
  step: StoryStep | undefined,
  focusNodeIds: readonly string[],
  nodeOf: ReadonlyMap<string, ReviewNode>,
): Unit | undefined {
  if (!units?.length) return undefined
  if (step?.unit) {
    const byStepUnit = units.find((u) => u.id === step.unit)
    if (byStepUnit) return byStepUnit
  }
  for (const id of focusNodeIds) {
    const node = nodeOf.get(id)
    if (node?.unit) {
      const byNodeUnit = units.find((u) => u.id === node.unit)
      if (byNodeUnit) return byNodeUnit
    }
  }
  // Fallback: match unit whose `nodes` list intersects focused node ids or titles.
  const focusSet = new Set(focusNodeIds)
  return units.find((u) => u.nodes.some((n) => focusSet.has(n)))
}

function formatRunsFrom(node: ReviewNode): string | undefined {
  const lc = node.lifecycle
  if (!lc) return undefined
  if (lc.origin) {
    const more = lc.origin.more && lc.origin.more > 0 ? ` (+${lc.origin.more} more)` : ''
    return `${lc.origin.kind}: ${lc.origin.label}${more}`
  }
  if (lc.path) return lc.path
  if (lc.none) return lc.none
  return undefined
}

function formatUnitIntel(unit: Unit, blind: NonNullable<OpenedReview['assessment']>['blind']): NonNullable<ReviewStepIntel['unit']> {
  const reasons = unit.why_level.map(cleanReason).filter(Boolean)
  const catchLine = unit.level === 'safe' ? undefined : reasons[0]
  const watchLines: string[] = []
  if (unit.level !== 'safe' && unit.watch !== 'not assessed') {
    for (const s of unit.watch.signals.slice(0, 3)) {
      watchLines.push(`Watch ${s.name} (${s.kind} at ${s.at})`)
    }
    for (const g of unit.watch.gaps.slice(0, 3)) {
      watchLines.push(`Gap: ${truncate(g, 140)}`)
    }
    if (unit.watch.undo) {
      watchLines.push(`Undo: ${truncate(unit.watch.undo, 140)}`)
    }
  }
  const questions = unit.questions.slice(0, 4).map((q) => truncate(q.text, 180))
  const blindEntry = blind?.check?.units?.find((entry) => entry.id === unit.id && entry.agree === 'no')
  if (blindEntry) {
    const why = blindEntry.because || blindEntry.note || blindEntry.missing || 'disagreed with the rating'
    questions.push(`Second reader disagreed (${blindEntry.level_i_would_give ?? 'different'}): ${truncate(why, 180)}`)
  }
  const proofText = unit.facts.proof.evidence
    ? `${unit.facts.proof.value}: ${truncate(unit.facts.proof.evidence, 160)}`
    : unit.facts.proof.value
  const exposureText = unit.facts.exposure.evidence
    ? `${unit.facts.exposure.value}: ${truncate(unit.facts.exposure.evidence, 140)}`
    : unit.facts.exposure.value
  const undoText = unit.facts.undo.evidence
    ? `${unit.facts.undo.value}: ${truncate(unit.facts.undo.evidence, 140)}`
    : unit.facts.undo.value

  return {
    id: unit.id,
    title: truncate(unit.title, 180),
    level: unit.level,
    critical: unit.critical,
    ...(unit.where ? { where: truncate(unit.where, 200) } : {}),
    ...(unit.what ? { what: truncate(unit.what, 500) } : {}),
    ...(catchLine ? { catch: truncate(catchLine, 240) } : {}),
    ...(reasons.length > 0 ? { whyLevel: reasons.slice(0, 3).map((r) => truncate(r, 200)) } : {}),
    proof: proofText,
    exposure: exposureText,
    undo: undoText,
    ...(questions.length > 0 ? { questions } : {}),
    ...(watchLines.length > 0 ? { watch: watchLines.slice(0, 5) } : {}),
    ...(unit.members && unit.members.length > 1
      ? { members: unit.members.slice(0, 6).map((m) => ({ name: m.name, what: truncate(m.what, 120) })) }
      : {}),
    ...(unit.code.length > 0
      ? {
          diffExcerpts: unit.code.slice(0, 3).map((c) => ({
            path: c.path,
            ...(c.lines ? { lines: c.lines } : {}),
            why: truncate(c.why, 100),
            diff: truncate(c.diff, 520),
          })),
        }
      : {}),
  }
}

/**
 * Builds complete, token-disciplined intel for a review step or node from the pre-warmed cache.
 * Runs in <2ms when cached and fetches any missing focused node code in parallel.
 */
export async function buildStepIntel(
  cache: VoiceReviewCache,
  seat: ReviewIntelSeat,
  target: {
    uiStep?: number
    totalUiSteps?: number
    stepId?: string
    stepIds?: string[]
    stepOrder?: string[]
    rawStep?: number
    node?: string
    includeCode?: boolean
    wholeGraph?: boolean
  },
): Promise<ReviewStepIntel> {
  const opened = cache.opened
  const review: Review | undefined = opened?.review
  const map = cache.map
  const assessment = opened?.assessment ?? null

  const reviewTitle = review?.change.title ?? map?.title ?? cache.id
  const outdated = opened?.status.stale ?? map?.outdated ?? false

  // Resolve exact StoryStep when available.
  let storyStep: StoryStep | undefined
  let rawStepNum = target.rawStep ?? target.uiStep
  if (review) {
    if (target.stepId) {
      const idx = review.story.findIndex((s) => s.id === target.stepId)
      if (idx >= 0) {
        storyStep = review.story[idx]
        rawStepNum = idx + 1
      }
    }
    if (!storyStep && rawStepNum !== undefined && rawStepNum >= 1 && rawStepNum <= review.story.length) {
      storyStep = review.story[rawStepNum - 1]
    }
  }

  const mapStep = storyStep ? undefined : map?.steps.find((s) => target.stepId && s.id === target.stepId) ?? map?.steps.find((s) => s.step === rawStepNum)
  if (mapStep) rawStepNum = mapStep.step

  const stepOrder =
    target.stepOrder && target.stepOrder.length > 0
      ? target.stepOrder
      : review
        ? review.story.map((s) => s.id)
        : undefined
  const totalSteps = target.totalUiSteps ?? stepOrder?.length ?? map?.steps.length
  const uiStep =
    target.uiStep ??
    (storyStep && stepOrder ? Math.max(1, stepOrder.indexOf(storyStep.id) + 1) : rawStepNum)

  const nodeOf = new Map<string, ReviewNode>((review?.nodes ?? []).map((n) => [n.id, n]))

  // Determine focused nodes (including folded raw steps when `stepIds` spans multiple raw steps).
  const focusIds: string[] = []
  const pushFocus = (id: string | undefined) => {
    if (id && !focusIds.includes(id)) focusIds.push(id)
  }
  if (target.node) {
    pushFocus(target.node)
  } else if (review && target.stepIds && target.stepIds.length > 0) {
    for (const sid of target.stepIds) {
      const s = review.story.find((entry) => entry.id === sid)
      for (const fid of s?.focus ?? []) pushFocus(fid)
    }
  } else if (storyStep) {
    for (const fid of storyStep.focus) pushFocus(fid)
  } else if (mapStep) {
    for (const fid of mapStep.focus) pushFocus(fid)
  }

  // Match change-review unit (exact same resolution order as StoryLayer.tsx).
  const units = assessment?.units?.units
  const matchedUnit = findUnitForStep(units, storyStep, focusIds, nodeOf)
  const unitIntel = matchedUnit ? formatUnitIntel(matchedUnit, assessment?.blind ?? null) : undefined

  // Build focused node summaries + lifecycle + attention.
  let focusNodes: ReviewStepIntel['focusNodes']
  if (review && focusIds.length > 0) {
    focusNodes = focusIds
      .slice(0, 4)
      .map((id) => nodeOf.get(id))
      .filter((n): n is ReviewNode => Boolean(n))
      .map((n) => {
        const runsFrom = formatRunsFrom(n)
        const stats = n.stats ? `+${n.stats.additions}/-${n.stats.deletions}` : undefined
        return {
          id: n.id,
          kind: n.kind,
          title: n.title,
          ...(n.subtitle ? { path: n.subtitle } : {}),
          change: n.change,
          ...(stats ? { stats } : {}),
          summary: truncate(n.summary, 220),
          ...(n.io && (n.io.in || n.io.out) ? { io: { in: truncate(n.io.in, 120), out: truncate(n.io.out, 120) } } : {}),
          ...(n.status ? { status: n.status } : {}),
          ...(n.level ? { level: n.level } : {}),
          ...(n.warning ? { warning: truncate(n.warning, 200) } : {}),
          ...(n.unwired ? { unwired: truncate(n.unwired, 140) } : {}),
          ...(n.attention ? { attention: { tier: n.attention.tier, reasons: n.attention.reasons.slice(0, 3) } } : {}),
          ...(runsFrom ? { runsFrom } : {}),
          ...(n.assertionsRemoved ? { assertionsRemoved: n.assertionsRemoved } : {}),
        }
      })
  } else if (map && focusIds.length > 0) {
    focusNodes = focusIds
      .slice(0, 4)
      .map((id) => map.nodes.find((n) => n.id === id))
      .filter((n): n is NonNullable<typeof n> => Boolean(n))
      .map((n) => ({
        id: n.id,
        kind: n.kind,
        title: n.title,
        ...(n.path ? { path: n.path } : {}),
        summary: truncate(n.summary, 220),
        ...(n.io ? { io: n.io } : {}),
        ...(n.status ? { status: n.status } : {}),
        ...(n.warning ? { warning: n.warning } : {}),
      }))
  }

  // Collect covering tests & direct connections for focused nodes.
  const tests: NonNullable<ReviewStepIntel['tests']> = []
  const connections: string[] = []
  if (review && focusIds.length > 0) {
    const focusSet = new Set(focusIds)
    const seenTests = new Set<string>()
    const addTest = (node: ReviewNode | undefined) => {
      if (!node || node.kind !== 'test' || seenTests.has(node.id) || tests.length >= 6) return
      seenTests.add(node.id)
      tests.push({
        id: node.id,
        title: truncate(node.title, 120),
        ...(node.subtitle ? { path: node.subtitle } : {}),
        ...(node.status ? { status: node.status } : {}),
        change: node.change,
        ...(node.assertionsRemoved ? { assertionsRemoved: node.assertionsRemoved } : {}),
      })
    }
    for (const node of review.nodes) {
      if (node.kind === 'test' && node.covers?.some((id) => focusSet.has(id))) {
        addTest(node)
      }
    }
    for (const edge of review.edges) {
      const touchesFrom = focusSet.has(edge.from)
      const touchesTo = focusSet.has(edge.to)
      if (!touchesFrom && !touchesTo) continue
      const fromNode = nodeOf.get(edge.from)
      const toNode = nodeOf.get(edge.to)
      if (edge.kind === 'exercises' && fromNode?.kind === 'test' && touchesTo) {
        addTest(fromNode)
      }
      if (connections.length < 8 && fromNode && toNode) {
        const label = edge.label ? `: ${truncate(edge.label, 60)}` : ''
        connections.push(`${fromNode.title} -[${edge.kind}${label}]-> ${toNode.title}`)
      }
    }
  } else if (map && focusIds.length > 0) {
    const focusSet = new Set(focusIds)
    for (const wire of map.wires) {
      if (!focusSet.has(wire.from) && !focusSet.has(wire.to)) continue
      const fromTitle = map.nodes.find((n) => n.id === wire.from)?.title ?? wire.from
      const toTitle = map.nodes.find((n) => n.id === wire.to)?.title ?? wire.to
      if (connections.length < 8) {
        connections.push(`${fromTitle} -[${wire.kind}${wire.label ? `: ${wire.label}` : ''}]-> ${toTitle}`)
      }
    }
  }

  // Fetch compact numbered diff code for focused nodes (cached in memory; parallel when cold).
  // Skip redundant code fetch only when unitIntel already includes curated diffExcerpts and no explicit node/code was asked.
  const needsCodeFetch = Boolean(
    seat.reviewCode &&
      focusIds.length > 0 &&
      (target.includeCode || Boolean(target.node) || !unitIntel?.diffExcerpts?.length),
  )
  let codePayloads: ReviewStepIntel['code']
  if (needsCodeFetch) {
    const codeTargetIds = target.node ? [target.node] : focusIds.slice(0, 2)
    const loaded = await Promise.all(codeTargetIds.map((nid) => loadNodeCode(cache, seat, nid)))
    const valid = loaded.filter((c): c is ReviewCode => Boolean(c && c.parts.length > 0))
    if (valid.length > 0) {
      codePayloads = valid.map((c) => ({
        node: c.node,
        title: c.title,
        ...(c.path ? { path: c.path } : {}),
        parts: c.parts.slice(0, 4).map((p) => ({
          side: p.side,
          startLine: p.startLine,
          endLine: p.endLine,
          text: truncate(p.text, 650),
        })),
      }))
    }
  }

  // Gather existing notes attached to this step or its focused nodes.
  let matchingNotes: ReviewStepIntel['notes']
  if (opened && review) {
    const stepIdSet = new Set<string>([...(target.stepIds ?? []), ...(storyStep ? [storyStep.id] : [])])
    const focusSet = new Set(focusIds)
    const activeNotes = foldNotes(opened.notes.entries as NoteEntry[]).filter(
      (n) => n.intent !== 'question' || n.sent == null,
    )
    const relevant = activeNotes.filter((n) => {
      if (stepIdSet.has(n.step)) return true
      if (n.target.kind === 'node' && focusSet.has(n.target.node)) return true
      return false
    })
    if (relevant.length > 0) {
      matchingNotes = relevant.slice(0, 6).map((n) => ({
        id: n.id,
        intent: n.intent,
        author: n.author,
        about: whereInWords(review, n),
        text: truncate(n.text, 220),
      }))
    }
  } else if (map && rawStepNum !== undefined) {
    const relevant = map.notes.filter((n) => n.step === rawStepNum)
    if (relevant.length > 0) {
      matchingNotes = relevant.slice(0, 6).map((n) => ({
        id: n.id,
        intent: n.intent,
        author: n.author,
        about: n.about,
        text: truncate(n.text, 220),
      }))
    }
  }

  // Overview block for outcome/closing/whole-graph steps.
  let overview: ReviewStepIntel['overview']
  const isOverviewStep = target.wholeGraph || storyStep?.kind === 'outcome' || storyStep?.kind === 'closing' || uiStep === 1
  if (isOverviewStep) {
    const summaryText = review?.summary ?? map?.summary ?? ''
    const allNotes = opened
      ? foldNotes(opened.notes.entries as NoteEntry[]).filter((n) => n.sent == null)
      : map?.notes.filter((n) => !n.sent) ?? []
    const openComments = allNotes.filter((n) => n.intent === 'comment').length
    const openQuestions = allNotes.filter((n) => n.intent === 'question').length
    const assessSummary = assessment?.summary
    overview = {
      summary: truncate(summaryText, 500),
      ...(assessSummary
        ? {
            deploy: deployOf(assessSummary),
            deployWhy: truncate(deployWhy(assessSummary), 260),
            counts: {
              needsYou: assessSummary.needsYou,
              worthALook: assessSummary.worthALook,
              safe: assessSummary.safe,
            },
          }
        : {}),
      ...(review?.change.description?.trim() ? { description: truncate(review.change.description, 320) } : {}),
      ...(review?.notices.length ? { notices: review.notices.slice(0, 4) } : {}),
      ...(review?.change.risk ? { risk: truncate(review.change.risk, 220) } : {}),
      ...(openComments > 0 ? { openComments } : {}),
      ...(openQuestions > 0 ? { openQuestions } : {}),
    }
  }

  // Prev / next step preview along visible order.
  const previewStepAt = (oneBasedUiStep: number): StepPreview | undefined => {
    if (!totalSteps || oneBasedUiStep < 1 || oneBasedUiStep > totalSteps) return undefined
    const sid = stepOrder?.[oneBasedUiStep - 1]
    if (review) {
      const s = sid ? review.story.find((entry) => entry.id === sid) : review.story[oneBasedUiStep - 1]
      if (!s) return undefined
      return { step: oneBasedUiStep, stepId: s.id, title: truncate(s.title, 100), ...(s.level ? { level: s.level } : {}) }
    }
    const m = map?.steps[oneBasedUiStep - 1]
    return m ? { step: oneBasedUiStep, stepId: m.id, title: truncate(m.title, 100) } : undefined
  }

  const prevStep = uiStep && uiStep > 1 ? previewStepAt(uiStep - 1) : undefined
  const nextStep = uiStep && totalSteps && uiStep < totalSteps ? previewStepAt(uiStep + 1) : undefined

  return {
    reviewId: cache.id,
    reviewTitle,
    outdated,
    ...(uiStep !== undefined ? { step: uiStep } : {}),
    ...(totalSteps !== undefined ? { totalSteps } : {}),
    ...(storyStep?.id ?? mapStep?.id ?? target.stepId ? { stepId: storyStep?.id ?? mapStep?.id ?? target.stepId } : {}),
    ...(storyStep?.kind ? { stepKind: storyStep.kind } : {}),
    ...(storyStep?.title ?? mapStep?.title ? { stepTitle: storyStep?.title ?? mapStep?.title } : {}),
    ...(storyStep?.text ? { storyText: truncate(storyStep.text, 550) } : {}),
    ...(target.wholeGraph ? { wholeGraph: true } : {}),
    ...(overview ? { overview } : {}),
    ...(unitIntel ? { unit: unitIntel } : {}),
    ...(focusNodes && focusNodes.length > 0 ? { focusNodes } : {}),
    ...(tests.length > 0 ? { tests } : {}),
    ...(connections.length > 0 ? { connections } : {}),
    ...(codePayloads && codePayloads.length > 0 ? { code: codePayloads } : {}),
    ...(matchingNotes && matchingNotes.length > 0 ? { notes: matchingNotes } : {}),
    ...(prevStep ? { prevStep } : {}),
    ...(nextStep ? { nextStep } : {}),
  }
}

/** Formats Step Intel as a compact silent screen-sync context note (`turnComplete: false`) for Gemini Live. */
export function formatSilentStepIntel(intel: ReviewStepIntel): string {
  return `[REVIEW STEP INTEL — SILENT SCREEN SYNC, DO NOT SPEAK UNTIL ASKED]\n${formatStepIntel(intel)}`
}

export function formatStepIntel(intel: ReviewStepIntel): string {
  const lines: string[] = [
    `Review: "${intel.reviewTitle}" (${intel.reviewId})${intel.outdated ? ' [OUTDATED]' : ''}`,
  ]

  if (intel.wholeGraph) {
    lines.push('View: Whole graph overview')
  } else if (intel.step !== undefined) {
    const ofTotal = intel.totalSteps ? ` of ${intel.totalSteps}` : ''
    lines.push(`Current step: Step ${intel.step}${ofTotal}${intel.stepTitle ? ` — ${intel.stepTitle}` : ''}`)
  }

  if (intel.overview) {
    if (intel.overview.deploy) {
      lines.push(`Overall verdict: ${intel.overview.deploy}${intel.overview.deployWhy ? ` (${intel.overview.deployWhy})` : ''}`)
    }
    if (intel.overview.summary) lines.push(`Summary: ${intel.overview.summary}`)
  }

  if (intel.storyText) {
    lines.push(`Story: ${intel.storyText}`)
  }

  if (intel.unit) {
    const u = intel.unit
    lines.push(`Risk: ${u.level}${u.critical ? ' (CRITICAL)' : ''} — ${u.title}`)
    if (u.what) lines.push(`What changed: ${u.what}`)
    if (u.catch) lines.push(`Catch: ${u.catch}`)
    if (u.proof) lines.push(`Proof: ${u.proof}`)
    if (u.exposure) lines.push(`Exposure: ${u.exposure}`)
    if (u.undo) lines.push(`Undo: ${u.undo}`)
    if (u.questions?.length) lines.push(`Review questions: ${u.questions.join(' | ')}`)
    if (u.watch?.length) lines.push(`Watch: ${u.watch.join(' | ')}`)
    if (u.diffExcerpts?.length) {
      for (const ex of u.diffExcerpts.slice(0, 2)) {
        lines.push(`Diff (${ex.path} — ${ex.why}):\n${truncate(ex.diff, 380)}`)
      }
    }
  }

  if (intel.focusNodes?.length) {
    for (const n of intel.focusNodes.slice(0, 3)) {
      const extras = [
        n.path,
        n.stats,
        n.level ? `risk:${n.level}` : '',
        n.runsFrom ? `from:${n.runsFrom}` : '',
        n.warning ? `WARNING:${n.warning}` : '',
      ]
        .filter(Boolean)
        .join(', ')
      lines.push(`Node [${n.id}] ${n.title}${extras ? ` (${extras})` : ''}: ${n.summary}`)
    }
  }

  if (intel.tests?.length) {
    lines.push(
      `Tests: ${intel.tests.map((t) => `${t.title} [${t.status ?? t.change ?? 'test'}]`).join('; ')}`,
    )
  }

  if (intel.code?.length) {
    for (const c of intel.code.slice(0, 2)) {
      const snippet = c.parts.map((p) => p.text).join('\n')
      lines.push(`Code (${c.title}${c.path ? ` @ ${c.path}` : ''}):\n${truncate(snippet, 420)}`)
    }
  }

  if (intel.notes?.length) {
    lines.push(`Notes on this step: ${intel.notes.map((n) => `[${n.intent} by ${n.author}] ${n.text}`).join(' | ')}`)
  }

  if (intel.nextStep) {
    lines.push(`Next step: Step ${intel.nextStep.step} — ${intel.nextStep.title}`)
  }

  return lines.join('\n')
}
