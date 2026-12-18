/** Opt-in local replay: bun ui/test/review-defense-replay.ts <saved reviews root's parent home> <slug> <item> <head12> [public card line]
 * Receipts, source and the two displayed components come from the given snapshot. No host, AI, browser or writes.
 * The public line is supplied separately because old snapshots didn't save Work's description. No status or CI invented.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { observations } from '#host/review/observations.ts'
import { Assessments } from '#host/review/assessment.ts'
import { scrubText } from '#shared/integrations/redact.ts'
import { reviewFolder, reviewIdOf } from '#shared/review/ids.ts'
import { IDLE_STATUS } from '#shared/review/status.ts'
import type { ReviewFileContents } from '#shared/review/types.ts'
import { openReview } from '#shared/review/validate.ts'
import { DecisionPage } from '../src/features/review/panel/DecisionPage.tsx'
import { primaryDecision } from '../src/features/review/panel/investigate.ts'
import { whatMatters } from '../src/features/review/panel/sidebar.ts'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { StepBody } from '../src/features/review/story/StepBody.tsx'
import { ratingGap } from '../src/features/review/story/words.ts'
import { showsBrief, traceStep } from '../src/features/review/panel/brief.ts'

const [, , root, slug, item, prefix, description] = process.argv
assert(root && /^[a-z0-9-]+$/.test(slug!) && /^[a-f0-9]{6}$/.test(item!) && /^[a-f0-9]{12}$/.test(prefix!))
const target = { kind: 'change', slug: slug!, item: item! } as const
const folder = join(root, 'client', 'reviews', reviewFolder(target))
const start = performance.now()
const read = (part: string) => JSON.parse(readFileSync(join(folder, `${part}-${prefix}.json`), 'utf8'))
const files: ReviewFileContents[] = read('files')
const byId = new Map(files.map(file => [file.fileId, file]))
const saved = openReview(read('review'), (id, side) => (side === 'added' ? byId.get(id)?.head : byId.get(id)?.base) ?? null)
assert.equal(saved.id, reviewIdOf(target))
const { head, base } = saved.change
assert.equal(head.slice(0, 12), prefix)
if (description && description.length <= 420) saved.change.description = scrubText(description)
const host = new Assessments({ root, repoOf: () => null, run: async () => { throw Error('no runs in replay') } })
const assessment = host.read(target, head, base)
const shown = host.present(target, saved, files, null) ?? { ...saved, story: saved.story.filter(step => step.kind !== 'walk').map(({ travel: _travel, ...step }) => step) }
const review = { ...shown, observations: observations(shown.nodes, files) }
const status = { ...IDLE_STATUS(saved.id), state: 'ready' as const, head, startsAt: base, assessment: host.status(target, head, base) }
const presented = performance.now()
const session = createSession(review, createReviewMemory(memoryStorage()))
const stage = { session } as Parameters<typeof StageProvider>[0]['value']
const { view } = session.getState()
const matters = whatMatters(review, assessment, view.story, view.nodes)
const decision = primaryDecision(review, matters, status, view.story)
const render = (children: ReactElement) => renderToStaticMarkup(createElement(StageProvider, { value: stage, children }))
const text = (html: string) => scrubText(html.replace(/<\/(?:summary|button|h\d|p|li|div)>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\n+/g, '\n'))
assert(showsBrief(session.getState()))
const html = render(createElement(DecisionPage, { matters, decision, status, assessment, ask: null, left: 300 }))
const opening = performance.now()
console.log(`${base.slice(0, 8)}..${prefix} • ${status.assessment.state} • ${decision?.verdict} • ${review.nodes.length} nodes\n`, text(html))
const units = assessment?.units?.units
const route = session.getState().walk.steps.map(step => step.id)
for (let i = 1; i < route.length; i++) {
  session.getState().step(1)
  const { walk, nodeOf, view } = session.getState()
  const step = walk.steps[walk.index]!
  assert.equal(step.id, route[i])
  if (step.kind !== 'walk') continue
  const detail = render(createElement(StepBody, {
    content: { kind: 'step', step, index: walk.index, total: walk.steps.length, key: step.id },
    unit: units?.find(unit => unit.id === step.unit), blind: assessment?.blind?.check ?? null, gap: ratingGap(units), ask: null,
    actions: { openCode() {}, back() {}, showTest() {}, goTo() {} }, canOpenCode: true, compact: false, code: null, lesson: walk.lesson,
    graph: { nodeOf, covers: view.covers, groups: view.groups, nodes: review.nodes, edges: review.edges, paths: review.paths },
  }))
  console.log('→', text(detail))
  if (walk.lesson) assert(detail.includes('data-review-explanation'))
  for (const node of [walk.lesson?.earlier?.node, walk.lesson?.example?.node]) {
    if (!node) continue
    const before = session.getState().story.seen
    session.getState().reach(node.id)
    const at = session.getState()
    assert(at.focus.includes(at.view.groupOf[node.id] ?? node.id))
    at.back()
    assert.deepEqual(session.getState().story.seen, before)
    assert.equal(session.getState().walk.index, i)
  }
}
for (let i = route.length - 2; i >= 0; i--) {
  session.getState().step(-1)
  assert.equal(session.getState().walk.index, i)
}
assert(showsBrief(session.getState()))
// Exercise the destinations on the rendered controls. A test can have a folded graph card;
// its reference must land on that card, not a different test, and Back must keep the remembered step.
const refs = [...new Set([...html.matchAll(/data-review-reference="([\w.:-]+)"/g)].map(match => match[1]!))]
const topics = [...html.matchAll(/data-review-topic="([\w.:-]+)"/g)].map(match => match[1]!)
const checkLinks = performance.now()
for (const id of refs) {
  const before = session.getState().story.seen
  session.getState().reach(id)
  const at = session.getState()
  assert(at.focus.includes(at.view.groupOf[id] ?? id), `Missing reference: ${id}`)
  session.getState().back()
  assert(showsBrief(session.getState()))
  assert.deepEqual(session.getState().story.seen, before)
}
for (const id of topics) {
  const current = session.getState()
  traceStep(session, current.view.stepOf[id]!)
  const topic = session.getState()
  assert.equal(topic.view.story[topic.story.step]?.id, id)
  topic.walkTo(0)
  assert(showsBrief(session.getState()))
}
console.log(`Visited ${refs.length} linked nodes and ${topics.length} topics + return in ${(performance.now() - checkLinks).toFixed(1)}ms`)
console.log(`Read + present ${(presented - start).toFixed(1)}ms; session + opening ${(opening - presented).toFixed(1)}ms; ${html.length} HTML chars incl disclosures`)
