import { pullOfReview, targetOfReviewId } from '#shared/review/ids.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { Review, ReviewNode, ReviewObservation, StoryStep } from '#shared/review/types.ts'
import type { ReviewView } from '../state/memory.ts'
import type { Session, SessionStore } from '../state/session.ts'
import { plainSentences } from '../story/words.ts'
import type { WalkLesson } from './defense.ts'
import { exampleQuestion, quotedInput } from './example-question.ts'
import type { WhatMatters } from './sidebar.ts'
import { pullMergeOf } from './merge.ts'

/** A Work item keeps its own title and description even after it opens a PR. */
export function reviewIdentity(review: Review, status: ReviewStatus | null) {
  const target = targetOfReviewId(review.id)
  const pull = target?.kind === 'pull'
  const linked = pullOfReview(review.id, status?.pr)
  const merge = pull ? pullMergeOf(status) : null
  const draft = merge?.head === review.change.head && merge.state === 'draft'
  const localOnly = target?.kind === 'change' && !linked
  const kind = pull ? `${draft ? 'Draft pull request' : 'Pull request'} #${target.number}`
    : !target ? 'Review'
    : linked ? `Local change · ${target.item} · linked PR #${linked.number}`
    : `${review.change.description?.trim() ? 'Work item' : 'Local change only'} · ${target.item}`
  const description = localOnly ? 'Local change only' : 'Description'
  const missing = review.change.description === undefined ? 'No description saved'
    : pull ? 'No PR description' : 'No description'
  return { kind, description, missing, pull, linked }
}

/** The current implementation has an explanation already. A citation (a test,
 * previous rule or another source) gets its own, without moving the guide. */
export function briefSource({ mode, story, code, nodeOf, walk }: Session) {
  if (mode !== 'story' || !code || story.detour || story.whole || story.group) return null
  const step = walk.detail ?? walk.steps[walk.index]
  return step?.kind === 'walk' && step.focus.includes(code) && nodeOf.get(code)?.kind !== 'test'
    && walk.lesson?.earlier?.node.id !== code ? 'alongside' : 'reference'
}

/** A presentation of the existing outcome, not another cursor, progress marker or verdict. */
export function showsBrief({ mode, look, story, view, code, wire, notesShown }: Session): boolean {
  return look === 'graph' && mode === 'story' && story.step === 0 && view.story[0]?.kind === 'outcome' &&
    !story.whole && !story.detour && !story.group && !code && !wire && !notesShown
}

/** Pull requests often begin with a heading or template comment. Never render their markup here. */
export function purpose(body: string | undefined, implementation = false): string | undefined {
  if (!body) return undefined
  const lines = body.slice(0, 4096).split('\n')
  let comment = false
  let fence = ''
  let inSection = !implementation
  for (let line of lines) {
    line = line.trim()
    if (fence) {
      if (line.startsWith(fence)) fence = ''
      continue
    }
    if (line.startsWith('<!--')) comment = true
    if (comment) {
      if (line.includes('-->')) comment = false
      continue
    }
    if (/^(?:```|~~~)/.test(line)) { fence = line.slice(0, 3); continue }
    if (/^(?:#+\s*|\*\*)?(?:validation|testing|checklist|tests?)\s*(?::|\*\*|$)/i.test(line)) break
    if (implementation && /^(?:#+\s*|\*\*)(?:what|how|implementation)(?::|\*\*)?$/i.test(line)) { inSection = true; continue }
    if (!inSection) continue
    if (implementation && /^(?:#|\*\*[^*]+\*\*$)/.test(line)) break
    if (!line || /^(?:#|<|!\[|\| |https?:|[-*] \[[ xX]\])/.test(line)) continue
    if (/^(?:issue(?: id)?\s*:|(?:fixes|closes|resolves)\s+(?:#\d+|https?:)|\*\*(?:what|context|summary)\*\*$)/i.test(line)) continue
    const clean = line.replace(/^[-*+]\s+/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '').trim()
    if (clean.length > 4) return clean
  }
  return undefined
}

const generic = new Set('the and for but are was has not its this that from with into when then have your they will does should would need change update review test code more only make each what how now'.split(' '))
export function terms(text: string) {
  return new Set((text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [])
    .map((term) => term.length > 4 ? term.replace(/s$/, '') : term).filter((term) => !generic.has(term)))
}

/** Only choose between equally severe results. An unrelated failure must still outrank a matching unknown. */
export function relevantTest(review: Review, tests: ReviewNode[]) {
  if (tests.length < 2) return tests[0]
  const query = terms(`${review.change.title} ${purpose(review.change.description) ?? ''}`)
  const input = quotedInput(review.change.title)
  const inputs = new Map<string, ReviewObservation[]>()
  if (input) for (const fact of review.observations ?? []) {
    if (fact.question?.quoted !== input) continue
    if (!inputs.has(fact.node)) inputs.set(fact.node, [])
    inputs.get(fact.node)!.push(fact)
  }
  let best = 0
  let first = tests[0]
  for (const test of tests) {
    const matches = [...terms(test.title)].filter(term => query.has(term)).length
    const facts = inputs.get(test.id)
    const exact = facts && matches >= 2 && exampleQuestion(test, facts, input)
    const score = matches + (exact ? query.size : 0)
    if (score > best) { best = score; first = test }
  }
  return first
}

/** Resolve once for an assessed comparison. Caller chains belong to the graph, not the numbered walk.
 * Authored, non-unit spec stories retain their own order. Relevance never changes which risks are reported. */
export function mainDetail(review: Review): string | null {
  const { story } = review
  if (story[0]?.kind !== 'outcome') return null
  const units = story.filter((step) => step.kind === 'walk' && step.unit)
  if (!units.length) {
    if (story.some((step) => step.specStep)) return null
    // Before the assessment arrives the host has one stop per symbol, often tests and callers first.
    // Use names and paths, not the raw diff text, to find the corresponding code or file.
    const query = terms(`${review.change.title} ${purpose(review.change.description) ?? ''}`)
    const parts = new Map(review.nodes.map((node) => [node.id, node]))
    let target: string | null = null
    let best = -1
    for (const step of story) {
      if (step.kind !== 'walk') continue
      const part = parts.get(step.focus[0] ?? '')
      const source = part?.kind === 'code' || part?.kind === 'file'
      const words = terms(`${step.title} ${part?.subtitle ?? ''}`)
      const score = source ? 1 + [...words].filter((word) => query.has(word)).length : 0
      if (score > best) { best = score; target = step.id }
    }
    return target
  }
  const { step } = briefContext(review, { does: null }, story)
  if (step != null) return story[step]!.id
  return (units.find((unit) => unit.level === 'high') ?? units[0]!).id
}

/** Project the guide onto the visible cards, once per folded card. A named topic outside
 * the guide gets its own content, never another number. The guide stays where we left it. */
export function walkOf({ story, stepOf }: Pick<ReviewView, 'story' | 'stepOf'>, current: number, guide: ReadonlyMap<string, WalkLesson | null> | null, returnTo?: string) {
  if (guide == null) return { steps: story, index: current, lesson: null, detail: null }
  const stops = new Set([0])
  for (const id of guide.keys()) {
    const at = stepOf[id]
    if (at != null && story[at]) stops.add(at)
  }
  const steps = [...stops].map((at) => story[at]!)
  const selected = story[current]
  const detail = stops.has(current) ? null : selected ?? null
  const index = detail ? steps.findIndex((step) => step.id === returnTo) : steps.indexOf(selected!)
  return { steps, index: Math.max(index, 0), lesson: selected ? guide.get(selected.id) ?? null : null, detail }
}

/** A step can point to a catch-all card. Reveal the underlying definition before visiting the step, not the card. */
export function traceStep(store: Pick<SessionStore, 'getState'>, index: number) {
  const { review, view, reach } = store.getState()
  const step = view.story[index]
  if (!step) return
  const focus = review.story.find(({ id }) => id === step.id)?.focus ?? []
  const folded = focus.find((id) => view.foldOf[view.groupOf[id] ?? id])
  if (folded) reach(folded)
  // Opening a group can renumber the steps.
  const next = store.getState()
  const target = next.view.stepOf[step.id]
  if (target != null) next.goTo(target)
}

/** Rank *explanations* only. The comparison, risks and evidence are never filtered by word overlap. */
export function briefContext(review: Review, matters: Pick<WhatMatters, 'does'>, steps: readonly StoryStep[]) {
  const { change, spec } = review
  const description = purpose(change.description)
  // A range can include an unrelated spec. Never let it displace the named request.
  const claims = plainSentences(description ?? '')
  // A literal named in a bug title often has its input/output contract later in the description.
  const quoted = quotedInput(change.title)
  const example = quoted && claims.find((claim) => claim.includes(quoted) && !/\b(?:tests?|passed|CI|verified)\b/i.test(claim))
  const lead = example || claims[0]
  const useDescription = lead && (lead.length <= 114 || !change.title || example)
  const request = useDescription ? lead : change.title || spec?.outcome || ''
  const query = terms(`${change.title} ${request} ${claims[0] ?? ''}`)
  const opening = plainSentences(matters.does ?? steps[0]?.text ?? '')
  const first = opening.find((line) => line !== request && !/^This change has no spec|told below as [\d,]+ units?\b/i.test(line))
  // A concrete identifier shared with a relevant step ties the overview to its implementation. Ignore
  // manifest paths, version numbers, and bare literals: a dependency name alone explains no behavior.
  const symbols = first?.match(/`[a-zA-Z_][a-zA-Z\d_]{4,}`/g)?.filter(name => /[A-Z_]/.test(name)) ?? []
  const candidates = steps.flatMap((step, index) => {
    if (step.kind !== 'walk' || !step.unit) return []
    const first = plainSentences(step.text)[0] || step.title
    if (/^(?:changes?|adds?|removes?) (?:`[^`]+`, )?[\d,]+ lines?\b/i.test(first)) return []
    const titleMatches = step.title.length > 16 && !step.title.startsWith('`') && [...terms(step.title)].some((term) => query.has(term))
    const prose = first.replace(/`[^`]+`/g, ' ')
    const detailMatches = [...terms(prose)].some((term) => query.has(term))
    const wiring = first.startsWith('`') && (first.match(/`[^`]*[A-Z_][^`]*`/g)?.length ?? 0) > 1
    const sentence = titleMatches && (!detailMatches || wiring) ? step.title : first
    const anchored = symbols.some((name) => first.includes(name))
    return [{ index, sentence, anchored, words: terms(`${step.title} ${first}`) }]
  })
  // Prefer distinctive terms over generic ones that appear in every part of a large comparison.
  const frequency = new Map<string, number>()
  for (const { words } of candidates) for (const word of words) {
    if (query.has(word)) frequency.set(word, (frequency.get(word) ?? 0) + 1)
  }
  let best = 0
  let step: number | null = null
  let match: string | null = null
  let implementation: number | null = null
  let strongestAnchor = 0
  for (const { index, sentence, words, anchored } of candidates) {
    let score = 0
    for (const word of words) {
      const count = frequency.get(word)
      if (count) score += 1 + Math.log((1 + candidates.length) / count)
    }
    // A check about the subject is not the implementation of the subject.
    if (/\b(?:TLAPS?|TLC|\.tla|tests?)\b/i.test(sentence) && !/\b(?:TLAPS?|TLC|\.tla|tests?)\b/i.test(request)) score *= 0.35
    if (anchored && score > strongestAnchor) { strongestAnchor = score; implementation = index }
    if (score > best) { best = score; step = index; match = sentence }
  }
  const direct = first && [...terms(first)].some((term) => query.has(term))
  const changeLine = implementation != null || (direct && opening.length === 1) ? first : match ?? (candidates.length > 1 && !direct ? null : first)
  // A host-only scan may have nothing but line counts. An author's design is context, never proof or a trace.
  const detail = !changeLine || changeLine === request ? plainSentences(purpose(change.description, true) ?? '')[0] : undefined
  const author = detail && detail !== request && /`[^`]+`/.test(detail) && !/\b(?:CI|passed|verified)\b/i.test(detail) ? 'Author’s description: ' + detail : null
  return {
    request, source: useDescription ? 'Requested behavior' : change.title ? 'Change title' : 'Spec',
    change: changeLine && changeLine !== request ? changeLine : author,
    // If the opening already supplies the outcome sentence, use the matching unit for the mechanism.
    mechanism: match,
    step: author ? null : implementation ?? (changeLine === match ? step : null),
  }
}
