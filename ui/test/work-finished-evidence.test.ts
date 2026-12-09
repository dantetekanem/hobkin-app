import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FinishedChange } from '#shared/protocol/work.ts'
import type { ProofRunSummary } from '#shared/protocol/proofs.ts'
import { finishedEvidenceControl, finishedEvidenceSelection, proofEvidenceReceipt } from '../src/features/work/finished-evidence-drive.ts'

const head = 'a'.repeat(40)
const change = (extra: Partial<FinishedChange> = {}) => ({
  slug: 'harbor', item: 'first', key: 'harbor:first', head, choices: [],
  proof: 'Text only', left: 'Text only', models: [{ spec: 'Model.tla', run: 'saved', state: 'holds' }], ...extra,
}) as FinishedChange
const run = (extra: Partial<ProofRunSummary> = {}) => ({ id: 'saved', project: 'harbor', item: 'first', head, outcome: 'holds', ...extra }) as ProofRunSummary

function node(attributes: Record<string, string>, kind = 'button', hidden = false) {
  return {
    getAttribute: (key: string) => attributes[key] ?? null,
    closest: () => hidden ? {} : null,
    matches: (selector: string) => selector === 'button' && kind === 'button' || selector === 'a[href]' && kind === 'a' && !!attributes.href,
  } as unknown as HTMLElement
}
function scope(...nodes: HTMLElement[]) {
  return { querySelectorAll: (selector: string) => nodes.filter(node => node.getAttribute(selector.slice(1, -1)) !== null) } as unknown as HTMLElement
}

test('only a saved run named by the exact card at its full head is navigable', () => {
  assert.equal(finishedEvidenceSelection(change(), { runs: [run()] }, 'proof', 'saved'), 'proof:saved')
  assert.equal(finishedEvidenceSelection(change(), { runs: [run(), run()] }, 'proof', 'saved'), undefined)
  assert.equal(finishedEvidenceSelection(change(), { runs: [run({ project: 'another' })] }, 'proof', 'saved'), undefined)
  assert.equal(finishedEvidenceSelection(change(), { runs: [run({ item: 'another' })] }, 'proof', 'saved'), undefined)
  assert.equal(finishedEvidenceSelection(change(), { runs: [run({ head: 'b'.repeat(40) })] }, 'proof', 'saved'), undefined)
  assert.equal(finishedEvidenceSelection(change(), { runs: [run({ head: head.slice(0, 7) })] }, 'proof', 'saved'), undefined)
  assert.equal(finishedEvidenceSelection(change(), { runs: [run({ outcome: 'checking' })] }, 'proof', 'saved'), undefined)
  assert.equal(finishedEvidenceSelection(change({ models: [] }), { runs: [run()] }, 'proof', 'saved'), undefined, 'text evidence is not a control')
  assert.equal(finishedEvidenceSelection(change(), null, 'proof', 'saved'), undefined)
})

test('Review and PR handoffs are exact ordinary choices and never generic row/stale links', () => {
  const pr = 'https://github.com/example/harbor/pull/7'
  const exact = change({ pr, choices: [{ value: 'diff', label: 'Review' }, { value: 'open', label: 'Open PR' }] })
  assert.equal(finishedEvidenceSelection(exact, null, 'review'), 'review:change:harbor:first')
  assert.equal(finishedEvidenceSelection(exact, null, 'pr'), pr)
  assert.equal(finishedEvidenceSelection(change({ pr }), null, 'pr'), undefined)
  assert.equal(finishedEvidenceSelection(change(), null, 'review'), undefined)
  assert.equal(finishedEvidenceSelection({ ...exact, head: null }, null, 'review'), undefined)
  assert.equal(finishedEvidenceSelection({ ...exact, pr: 'javascript:alert(1)' }, null, 'pr'), undefined)
  const review = node({ 'data-work-evidence-review': 'review:change:harbor:first' })
  const link = node({ 'data-work-evidence-pr': pr, href: pr }, 'a')
  assert.equal(finishedEvidenceControl(scope(review, link), 'review', 'review:change:harbor:first'), review)
  assert.equal(finishedEvidenceControl(scope(review, link), 'pr', pr), link)
  assert.equal(finishedEvidenceControl(scope(node({ 'data-work-evidence-pr': pr, href: pr + '/other' }, 'a')), 'pr', pr), undefined)
  assert.equal(finishedEvidenceControl(scope(review, review), 'review', 'review:change:harbor:first'), undefined)
})

test('native proof receipts require the whole mounted run, not selection or an unrelated matching label', () => {
  const markers = { 'data-work-proof-complete': 'saved', 'data-work-proof-project': 'harbor', 'data-work-proof-item': 'first', 'data-work-proof-head': head, 'data-ui-drive-entity-id': 'saved' }
  const visible = node(markers, 'div')
  assert.equal(proofEvidenceReceipt(scope(visible), 'harbor', 'first', head, 'saved', () => true), true)
  assert.equal(proofEvidenceReceipt(scope(visible), 'harbor', 'first', head, 'saved', () => false), false)
  assert.equal(proofEvidenceReceipt(scope(visible), 'harbor', 'second', head, 'saved', () => true), false)
  assert.equal(proofEvidenceReceipt(scope(visible, visible), 'harbor', 'first', head, 'saved', () => true), false)
  const { 'data-work-proof-complete': _, ...summary } = markers
  assert.equal(proofEvidenceReceipt(scope(node(summary, 'div')), 'harbor', 'first', head, 'saved', () => true), false)
  const chip = node({ 'data-work-proof-run': 'saved' })
  const score = node({ 'data-work-proof-score-run': 'saved' })
  assert.equal(finishedEvidenceControl(scope(chip, score), 'proof', 'proof:saved'), score)
  assert.equal(finishedEvidenceControl(scope(chip, chip), 'proof', 'proof:saved'), undefined)
  assert.equal(finishedEvidenceControl(scope(node({ 'data-work-proof-run': 'saved' }, 'button', true)), 'proof', 'proof:saved'), undefined)
})
