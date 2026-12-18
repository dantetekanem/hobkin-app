/** bun ui/test/review-defense-bench.ts
 * Local CPU benchmark, NOT elapsed time to an assessed review. No git scan, model, test runner, network or writes.
 * The fixed-size rows change a simple guard in many independent definitions. The rewrite measures only
 * a reader with file metadata and no nodes, not building a 100k-file graph or reading 100k files.
 */
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { observations } from '#host/review/observations.ts'
import { captureChange } from '#shared/review/capture.ts'
import { prepareReview } from '#shared/review/prepare.ts'
import { IDLE_STATUS } from '#shared/review/status.ts'
import type { Review } from '#shared/review/types.ts'
import { DecisionPage } from '../src/features/review/panel/DecisionPage.tsx'
import { primaryDecision } from '../src/features/review/panel/investigate.ts'
import { whatMatters } from '../src/features/review/panel/sidebar.ts'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createSession } from '../src/features/review/state/session.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'

const base = 'b'.repeat(40), head = 'a'.repeat(40)
const change = { project: 'bench', item: '123456', branch: 'local', title: 'Require an active order with remaining items' }
const id = 'change:bench:123456'
const status = { ...IDLE_STATUS(id), state: 'ready' as const, head, startsAt: base }
const ms = (n: number) => Number(n.toFixed(1))
function draw(review: Review) {
  const session = createSession(review, createReviewMemory(memoryStorage()))
  const { view } = session.getState()
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const matters = whatMatters(review, null, view.story, view.nodes)
  const decision = primaryDecision(review, matters, status, view.story)
  assert.notEqual(decision?.verdict, 'ready')
  const children = createElement(DecisionPage, { status, matters, decision, left: 300, ask: null })
  return renderToStaticMarkup(createElement(StageProvider, { value: stage, children })).length
}

for (const lines of [100, 1_000, 10_000]) {
  const paths = Array.from({ length: lines / 100 }, (_, i) => ({ status: 'modified' as const, path: `src/orders${i}.ts` }))
  const before = performance.now()
  const capture = await captureChange({
    changed: async () => paths,
    read: async (commit, path) => ({ kind: 'text', text: Array.from({ length: 50 }, (_, i) =>
      `export function ready${path.match(/\d+/)![0]}_${i}(order: Order) {\n  return ${commit === base ? '' : 'order.active && '}order.items > 0;\n}`).join('\n') }),
  }, base, head)
  assert.equal(capture.additions + capture.deletions, lines)
  const review = await prepareReview({ change, capture, id, readHead: async () => null, spec: null })
  const prepared = performance.now()
  const facts = observations(review.nodes, capture.files.map(file => ({ ...file, fileId: file.id })))
  const extracted = performance.now()
  const html = draw({ ...review, observations: facts })
  const done = performance.now()
  console.log({ lines, files: capture.files.length, summarized: capture.files.filter(f => f.summarized).length,
    nodes: review.nodes.length, facts: facts.length, html, preparationMs: ms(prepared - before),
    extractionMs: ms(extracted - prepared), sessionOpeningMs: ms(done - extracted), totalMs: ms(done - before) })
  if (lines === 100) {
    const files = Array.from({ length: 100_000 }, (_, index) => ({ ...review.files[0]!, id: `f${index}`, path: `src/module${index}.ts`, summarized: true }))
    const start = performance.now()
    const html = draw({ ...review, files, change: { ...review.change, files: files.length, additions: 100_000, deletions: 100_000 },
      nodes: [], edges: [], paths: [], story: review.story.slice(0, 1), notices: ['All files summarized.'] })
    console.log({ metadataOnly: files.length, sessionOpeningMs: ms(performance.now() - start), html })
  }
}
