import type { ChangeAssessment } from '#shared/review/assessment.ts'
import { validatedCi } from '#shared/review/ci.ts'
import { fileRole } from '#shared/review/paths.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { Review, ReviewNode, ReviewObservation, StoryStep } from '#shared/review/types.ts'
import { plainSentences } from '../story/words.ts'
import { briefContext, mainDetail, purpose, terms } from './brief.ts'
import { exampleQuestion, quotedInput } from './example-question.ts'
import { differentRange, type PrimaryDecision } from './investigate.ts'
import { pullMergeOf } from './merge.ts'

/** The opening is an index into the existing graph. Text similarity can order examples, never establish
 * their outcome or a relationship, dismiss another change, or select the decision. */
function receipt(node: ReviewNode, setup: ReadonlySet<string>) {
  if (node.status === 'failed') return node.ranIn ? 'Failed in CI' : 'Failed locally'
  if (node.runnerError) return 'Suite error · test unverified'
  if (node.status === 'proves-change') {
    if (node.testContrast?.kind === 'probe') return 'Passed locally · reached by the test'
    return node.testContrast ? 'Passed locally · failed on reversal' : 'Passed locally · sensitive to a code change'
  }
  if (node.status === 'passed') return node.ranIn ? 'Passed in CI' : 'Passed locally'
  if (node.status === 'not-run' && node.subtitle && setup.has(node.subtitle)) return 'Setup failed before this test could run'
  return 'No result recorded for this test'
}

/** A small, contiguous route. Model links, dangling endpoints and a shared word never form a hop. */
function mappedPath(review: Review, nodes: Map<string, ReviewNode>, cases: ReviewNode[], focus: Set<string>) {
  const calls = new Map<string, string[]>()
  for (const edge of review.edges) {
    if (edge.certainty !== 'host' || !['exercises', 'calls', 'called-by'].includes(edge.kind)) continue
    const [from, to] = edge.kind === 'called-by' ? [edge.to, edge.from] : [edge.from, edge.to]
    if (!nodes.has(from) || !nodes.has(to)) continue
    if (!calls.has(from)) calls.set(from, [])
    calls.get(from)!.push(to)
  }
  const paths = cases.map(node => [node])
  const seen = new Set<string>()
  for (const path of paths) {
    const end = path.at(-1)!
    if (seen.has(end.id)) continue
    if (path.length > 1 && focus.has(end.id)) return path
    seen.add(end.id)
    if (path.length === 5) continue
    for (const id of calls.get(end.id) ?? []) paths.push([...path, nodes.get(id)!])
  }
  return []
}

export function defense(review: Review, steps: readonly StoryStep[], status: ReviewStatus | null, assessment?: ChangeAssessment | null) {
  const { change } = review
  const historical = differentRange(review, status)
  const context = briefContext(review, { does: null }, steps)
  const main = context.step == null ? null : steps[context.step]
  const intent = purpose(change.description)
  const query = terms(`${change.title} ${intent ?? ''} ${main?.title ?? ''}`)
  for (const word of ['still', 'use', 'uses', 'being', 'where', 'before', 'after', 'than', 'also', 'when', 'both', 'only', 'file', 'call', 'must', 'remain', 'from', 'without']) query.delete(word)
  const title = terms(change.title)
  const trigger = quotedInput(change.title)
  const scoreTitle = (text: string) => [...terms(text)].filter(word => title.has(word)).length
  const score = (text: string) => [...terms(text)].filter(word => query.has(word)).length
  const changeFiles = review.files.filter(file => file.status !== 'unchanged')
  const testOnly = changeFiles.length === change.files && change.files > 0 && changeFiles.every(file =>
    !file.binary && fileRole(file.path) === 'test' && (!file.oldPath || fileRole(file.oldPath) === 'test'))
  // Stay cheap on a replacement tree. This cap is only on reading suggestions, never the decision scan.
  const extreme = review.nodes.length > 8_000 || review.edges.length > 32_000
  const source = extreme ? [] : review.nodes
  const nodes = new Map(source.map(node => [node.id, node]))
  const focus = new Set(main?.focus ?? [])
  const small = change.files <= 3
  const ranked = source.flatMap(node => {
    if (node.kind === 'criterion' || node.kind === 'context' || node.change === 'deleted' && node.kind === 'test') return []
    const match = score(`${node.title} ${node.subtitle ?? ''}`)
    const primary = focus.has(node.id) || (main?.unit && node.unit === main.unit)
    const isCase = node.kind === 'test' && node.status && !node.supports?.length
    const literal = trigger && terms(node.title).has(trigger) ? 12 : 0
    const example = isCase ? scoreTitle(node.title) * 2 + literal : 0
    return [{ node, isCase, score: match + (primary ? 6 : 0) + example + (focus.has(node.id) ? 4 : 0), match }]
  }).sort((a, b) => b.score - a.score)
  // With no current assessment, the changed tests can still lead to code through the host map.
  // Never import a whole unit solely because another symbol shares a word with the request.
  const testFiles = new Set(ranked.filter(({ node, match, isCase }) => isCase && match >= 2 && node.subtitle).slice(0, 3).map(({ node }) => node.subtitle))
  if (!main) {
    for (const { node } of ranked) {
      if (node.kind === 'test' && testFiles.has(node.subtitle)) for (const id of node.covers ?? []) focus.add(id)
    }
  }
  // A location must resolve to this graph and side even on a legacy snapshot or a partially replaced graph.
  const facts = new Map<string, ReviewObservation[]>()
  for (const fact of review.observations ?? []) {
    const node = nodes.get(fact.node)
    if (!node?.anchors.some(a => a.side === fact.side && fact.line >= a.startLine && fact.line <= a.endLine)) continue
    if (!facts.has(node.id)) facts.set(node.id, [])
    facts.get(node.id)!.push(fact)
  }
  // Only identifiers and literals can supply the missing word. Generated prose and namespace
  // prefixes (e.g. a framework in an exception name) aren't terms from this change.
  const related = (node: ReviewNode, fact: ReviewObservation) => {
    if (fact.side !== 'added') return false
    const local = [...fact.text.matchAll(/`([^`]+)`/g)].map(match => match[1]!.split('::').at(-1)).join(' ')
    return score(`${node.title} ${local}`) >= 2
  }
  const sampled = ranked.filter(({ node, isCase, score: rank }) => !isCase && (testOnly || node.kind !== 'test') &&
    (small || rank >= 2 || focus.has(node.id) || (!main && (change.files <= 8 ||
      facts.get(node.id)?.some(fact => related(node, fact))))))
  for (const { node } of sampled.slice(0, 12)) focus.add(node.id)
  const rules = sampled.flatMap(({ node }) => (facts.get(node.id) ?? []).map(fact => ({ node, fact })))
  // Preserve every old site for the same rule. A predicate on a sibling class is not evidence for this one.
  const oldSites = new Map<string, typeof rules>()
  for (const row of rules) {
    if (row.fact.side !== 'deleted') continue
    if (!oldSites.has(row.fact.text)) oldSites.set(row.fact.text, [])
    oldSites.get(row.fact.text)!.push(row)
  }
  const before = [...oldSites.values()].slice(0, 3).map(sites => sites[0]!)
  const added = rules.filter(row => row.fact.side === 'added')
  // Preserve source order within a node. When the sample must be cut, prefer an operation that
  // distinguishes the named behavior to a generic early exit or incidental setup.
  const selected = new Set(added.map(row => ({ row, score: score(row.fact.text) + (row.fact.contrast ? 2 : 0) }))
    .sort((a, b) => b.score - a.score).slice(0, 10).map(({ row }) => row))
  const after = added.filter(row => selected.has(row))
  const examples = ranked.filter(({ node, match, isCase }) => isCase &&
    ((small && node.change !== 'unchanged') || match >= 3 || testFiles.has(node.subtitle) || (match > 0 && node.covers?.some(id => focus.has(id)))))
  const setup = new Set(review.setupFailed)
  const cases = examples.slice(0, 7).map(({ node }) => ({ node, result: historical ? null : receipt(node, setup),
    observations: facts.get(node.id)?.filter(f => f.side === 'added').slice(0, 4) ?? [] }))
  const path = cases.length ? mappedPath(review, nodes, cases.map(row => row.node), focus) : []
  const topics = steps.flatMap((step, index) => step.kind === 'walk' && step.unit && step.id !== main?.id ? [{ step, index }] : [])
  const detail = main?.text ?? (small || testOnly ? steps[0]?.text : null)
  const reading = plainSentences(detail ?? '').filter(line =>
    line !== context.change && line !== context.request && line !== change.title && !/^(?:[+\-]|This change has no spec)|told below as [\d,]+ units?\b/i.test(line))
  const merge = pullMergeOf(status)
  const fallback = merge?.ci && { ...merge.ci, head: merge.head, state: merge.ci.state === 'running' ? 'pending' : merge.ci.state }
  const ci = historical ? null : validatedCi(status?.ci ?? fallback, change.head)
  const models = historical ? [] : review.models ?? []
  const range = assessment?.summary.range
  const unit = !historical && main?.unit && assessment?.head === change.head && (!range || (range.head === change.head && range.base === change.base))
    ? assessment.units?.units.find(entry => entry.id === main.unit) : null
  const contrast = [...new Set(after.flatMap(row => row.fact.contrast ?? []))].slice(0, 2)
  const moreIntent = plainSentences(intent ?? '').filter(line => line !== context.request && line !== change.title).join(' ')
  return { main, facts, nodes, intent: moreIntent, unit, contrast, historical, testOnly, before, oldSites, after, path, cases, topics, reading, models, ci,
    partial: extreme || changeFiles.length !== change.files || changeFiles.some(file => file.summarized || file.binary) || review.notices.some(line => /stopped|left out|partial|summarized|could not list/i.test(line)),
    examples: examples.length, areas: [...new Set(changeFiles.slice(0, 64).map(file => file.path.split('/').slice(0, 2).join('/')))].slice(0, 8) }
}

type Reading = ReturnType<typeof defense>

/** The opening and source panel must name the same head line. A multi-file node
 * doesn't identify the file of a line unambiguously. */
export function currentRule(review: Review, node: ReviewNode) {
  if (node.kind !== 'code' || node.anchors.length === 0 || node.anchors.some(a => a.fileId !== node.anchors[0]!.fileId)) return
  const rules = review.observations?.filter(fact => fact.node === node.id && fact.side === 'added' &&
    node.anchors.some(a => a.side === fact.side && a.startLine <= fact.line && fact.line <= a.endLine))
  return rules?.find(fact => fact.contrast) ?? rules?.[0]
}

/** A graph can explain one concrete rule while its assessment is missing. Rank
 * tests by shared terms, but require a static path and report execution separately. */
export function graphExample(review: Review, plan: Reading) {
  if (plan.historical || plan.main || !plan.after.length) return null
  const row = plan.after.find(({ node, fact }) => currentRule(review, node) === fact &&
    review.files.some(file => file.id === node.anchors[0]?.fileId && !file.binary))
  if (!row) return null
  const { node, fact } = row
  const words = terms([node.title, fact.text, fact.contrast].join(' '))
  const score = (test: ReviewNode) => [...terms(test.title)].filter(term => words.has(term)).length
  const cases = plan.cases.map(entry => entry.node).filter(test => test.anchors.some(a => a.side === 'added' &&
    review.files.some(file => file.id === a.fileId && !file.binary))).sort((a, b) => score(b) - score(a))
  const [test] = mappedPath(review, plan.nodes, cases, new Set([node.id]))
  const location = review.files.find(file => file.id === node.anchors[0]!.fileId)!.path
  return { node, fact, location: `${location}:${fact.line}`, test: plan.cases.find(entry => entry.node === test) }
}

/** The sidebar stays mounted while a source reference covers the opening. Keep
 * its example tied to the same current graph, never to a previous assessment. */
export function graphReading(review: Review, steps: readonly StoryStep[], status: ReviewStatus | null, assessment: ChangeAssessment | null | undefined, hasWalk: boolean) {
  if (hasWalk || assessment || status?.assessment?.state === 'ready' || differentRange(review, status) ||
      (status?.storyBy !== 'host' && !status?.assessment)) return null
  const plan = defense(review, steps, status)
  return { plan, example: graphExample(review, plan) }
}

export interface WalkLesson {
  earlier?: Reading['before'][number]
  now: ReviewObservation[]
  example?: Reading['cases'][number]
  mapped: boolean
}

// Avoid promoting a second decision merely because two labels have the same sentence structure.
const filler = new Set('before after only their about between each use without must same also while one other own never both more over two three any stay even keep off line new old get first all'.split(' '))
const topicTerms = (title: string) => [...terms(title)].filter(word => !filler.has(word))

// Never turn a template, a file, or a proposed verdict into the headline of a review.
const unsuitable = /[$#]\{|%[sdif]|\n|…|\.(?:[cm]?[jt]sx?|rb|rs)$|\b(?:approve|merge now|ship it|safe to (?:merge|deploy)|ready to (?:ship|merge))\b/i

/** Choose a situation a reviewer can reason about. A test's name states intent, not an
 * execution result. Never pair a model question with an answer inferred from a nearby test. */
export function reviewOpening(review: Review, plan: Reading, assessment?: ChangeAssessment | null, decision?: PrimaryDecision | null) {
  const { change, story } = review
  const range = assessment?.summary.range
  if (plan.historical || assessment?.summary.carried || (assessment && assessment.head !== change.head) ||
      (range && (range.base !== change.base || range.head !== change.head))) return null
  // Do not assemble a match out of stray words from independent requests.
  const claims = [change.title, ...plainSentences(purpose(change.description) ?? '').slice(0, 2)].map(terms)
  const overlap = (title: string) => {
    const words = topicTerms(title)
    return Math.max(...claims.map(claim => words.filter(word => claim.has(word)).length))
  }
  const opening = story[0]
  if (opening?.kind === 'outcome' && range && assessment?.summary.storyBy === 'model' &&
      opening.title.endsWith('?') && opening.title !== change.title && !unsuitable.test(opening.title) && overlap(opening.title) >= 2) {
    // A later sentence may qualify the first. Keep the answer intact rather than claiming more certainty.
    const answer = plainSentences(opening.text).join(' ')
    if (answer && answer !== opening.title && !unsuitable.test(answer)) return { question: opening.title, answer, example: null }
  }

  const trigger = quotedInput(change.title)
  const target = decision?.evidenceTarget
  const targetId = target && 'node' in target ? target.node : undefined
  const failed = targetId && plan.nodes.get(targetId)?.status === 'failed'
  const candidates = plan.cases.flatMap(example => {
    const { node } = example
    const { title } = node
    const shared = overlap(title)
    if (node.change === 'unchanged' || title === change.title || title.length > 120 || unsuitable.test(title) ||
        title.split(/\s+/).length < 5 || shared < 2) return []
    const anchor = node.anchors.find(a => a.side === 'added')
    if (!anchor || node.anchors.some(a => a.fileId !== anchor.fileId) ||
        !review.files.some(file => file.id === anchor.fileId && !file.binary && !file.summarized)) return []
    const question = exampleQuestion(node, plan.facts.get(node.id) ?? [], trigger)
    const direct = node.id === targetId
    // Keep one failure in view. The hold already names the failed check and links to it.
    if (failed && node.status === 'failed' && (!direct || (!question && decision?.observed.includes(title)))) return []
    const sensitive = node.status === 'proves-change' || node.status === 'failed'
    if (!question && !direct && (plan.testOnly || (!sensitive && shared < 3))) return []
    // Prefer a specific input, then a check already in the decision, then a discriminating case.
    const priority = question ? 3 : direct ? 2 : sensitive ? 1 : 0
    return [{ question, answer: title, example, priority }]
  })
  return candidates.sort((a, b) => b.priority - a.priority)[0] ?? null
}

/** Maximum total stops in the guided walk, including the opening Decision brief (1 + 14 walk steps). */
export const MAX_GUIDE_STEPS = 15
const MAX_GUIDE_WALK = MAX_GUIDE_STEPS - 1

/** Resolve on the original, unfolded snapshot. Assessed reviews walk their units in narrative order,
 * capped at MAX_GUIDE_STEPS total stops (prioritizing high risks, then the primary request match,
 * then units with grounded lessons, then mid, then safe). Unassessed host-only scans stay short
 * (opening + primary) until Change Review units arrive. Grounded WalkLessons attach optionally
 * without dropping units that lack a direct static test match. */
export function guideOf(review: Review) {
  const main = mainDetail(review)
  if (main == null) return null
  const unitSteps = review.story.filter((step) => step.kind === 'walk' && Boolean(step.unit))
  const restStep = review.story.find((step) => step.kind === 'walk' && step.id === 'rest')
  const lessons = new Map<string, WalkLesson>()
  if (review.nodes.length <= 8_000 && review.edges.length <= 32_000) {
    const targets = new Map<string, Set<string>>()
    for (const edge of review.edges) {
      if (edge.certainty !== 'host' || edge.kind !== 'exercises') continue
      if (!targets.has(edge.from)) targets.set(edge.from, new Set())
      targets.get(edge.from)!.add(edge.to)
    }
    if (review.observations?.length || targets.size) {
      const plan = defense(review, review.story, null)
      const examples = plan.cases.filter(row => !/\.(?:[cm]?[jt]sx?|rb|rs)$/.test(row.node.title))
        .map(row => ({ row, words: topicTerms(row.node.title), targets: targets.get(row.node.id) }))
      const request = terms(review.change.title + ' ' + (purpose(review.change.description) ?? ''))
      const used = new Set<string>()
      const selected = new Set(plan.after.map(row => row.node.id))
      const recorded = new Set(review.observations?.map(row => row.node))
      const primary = review.story.find(step => step.id === main)!
      for (const step of [primary, ...unitSteps.filter(step => step !== primary)]) {
        if (step.kind !== 'walk') continue
        const first = step === primary
        const source = step.focus.some(id => selected.has(id))
        const heading = topicTerms(step.title)
        if (!source && (!step.text || step.focus.some(id => recorded.has(id)) || !heading.some(word => request.has(word)))) continue
        const subject = terms([step.title, plainSentences(step.text)[0], ...step.focus.map(id => plan.nodes.get(id)?.title)].join(' '))
        const linked = examples.find(example => !used.has(example.row.node.id) &&
          step.focus.some(id => example.targets?.has(id)) && example.words.some(word => heading.includes(word)) &&
          example.words.filter(word => subject.has(word)).length >= 2)
        if (!linked && !(first && source)) continue
        // Only the primary decision may suggest a test without a mapped path. It is labeled accordingly.
        const example = linked?.row ?? examples.find(({ row, words }) =>
          row.observations.length && words.filter(word => request.has(word)).length >= 2)?.row
        const rows = source ? step.focus.flatMap(id => plan.facts.get(id) ?? []) : []
        const now = rows.filter(row => row.side === 'added')
        const paired = rows.find(row => row.side === 'deleted' && now.some(other => other.node === row.node))
        // A rule removed from another site in the same unit is an example, never presented as a caller.
        const earlier = paired ? { node: plan.nodes.get(paired.node)!, fact: paired }
          : source ? plan.before.find(row => step.unit && row.node.unit === step.unit) : undefined
        if (example) used.add(example.node.id)
        lessons.set(step.id, { earlier, now, example, mapped: !!linked })
      }
    }
  }
  if (!unitSteps.length) {
    return new Map<string, WalkLesson | null>([[main, lessons.get(main) ?? null]])
  }
  const unitLimit = restStep ? MAX_GUIDE_WALK - 1 : MAX_GUIDE_WALK
  let chosen: StoryStep[]
  if (unitSteps.length <= unitLimit) {
    chosen = unitSteps
  } else {
    const rankOf = (step: StoryStep) => {
      if (step.level === 'high') return 0
      if (step.id === main) return 1
      if (lessons.has(step.id)) return 2
      if (step.level === 'mid') return 3
      return 4
    }
    const picked = new Set(
      unitSteps
        .map((step, index) => ({ step, index, rank: rankOf(step) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .slice(0, unitLimit)
        .map(({ step }) => step.id),
    )
    chosen = unitSteps.filter((step) => picked.has(step.id))
  }
  const guide = new Map<string, WalkLesson | null>()
  for (const step of chosen) guide.set(step.id, lessons.get(step.id) ?? null)
  if (restStep) guide.set(restStep.id, null)
  return guide
}
