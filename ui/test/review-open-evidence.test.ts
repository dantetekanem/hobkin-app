import assert from 'node:assert/strict'
import { test } from 'node:test'
import { escapeReview } from '../src/features/review/entry.ts'
import { showsBrief } from '../src/features/review/panel/brief.ts'
import { openEvidenceNode } from '../src/features/review/panel/open-evidence.ts'
import { pullReview } from '../src/features/review/sample/pull.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'

const pull = pullReview('pr:hobkin-sample/storefront/482')
const start = (review = pull) => createSession(review, createReviewMemory(memoryStorage()))

test('opening a folded test from Brief shows only its code, not its group or another stop', () => {
  const store = start()
  const before = store.getState()
  assert.equal(showsBrief(before), true)
  assert.ok(before.view.groupOf.u14)
  before.openProof('run')
  openEvidenceNode(store, 'u14')
  const reading = store.getState()
  assert.equal(reading.code, 'u14')
  assert.equal(reading.proof, null)
  assert.equal(reading.story, before.story)
  assert.equal(reading.walk, before.walk)
  assert.deepEqual([...reading.seen].filter(id => !before.seen.has(id)), ['u14'])
  escapeReview(reading, () => assert.fail('closed the review'))
  assert.equal(showsBrief(store.getState()), true)
})

test('a test can replace another topic’s code and re-open at its own lines without navigating', () => {
  const store = start()
  store.getState().goTo(1)
  store.getState().openCode()
  const before = store.getState()
  openEvidenceNode(store, 'u14')
  const reading = store.getState()
  assert.equal(reading.code, 'u14')
  assert.equal(reading.story, before.story)
  assert.equal(reading.focus, before.focus)
  const anchor = reading.nodeOf.get('u14')!.anchors[0]!
  reading.selectLines({ kind: 'lines', ...anchor, startLine: 1, endLine: 1 })
  openEvidenceNode(store, 'u14')
  assert.equal(store.getState().selection, null)
  assert.ok(store.getState().codeAt > reading.codeAt)
})

test('missing evidence and an active editor cannot redirect the review; code links still reach their node', () => {
  const store = start()
  const before = store.getState()
  openEvidenceNode(store, 'missing')
  assert.equal(store.getState(), before)
  openEvidenceNode(store, 'u1')
  assert.equal(store.getState().pointed, 'u1')
  store.getState().startNote('comment')
  const editing = store.getState()
  assert.ok(editing.editor)
  openEvidenceNode(store, 'u14')
  assert.equal(store.getState(), editing)
})

test('opening a previous rule shows its code without replacing the current lesson', () => {
  const store = start()
  store.getState().goTo(2)
  const before = store.getState()
  const old = pull.nodes.find(node => node.kind === 'code' && node.anchors.length && !before.focus.includes(node.id))!
  openEvidenceNode(store, old.id, 'source')
  const read = store.getState()
  assert.equal(read.code, old.id)
  assert.equal(read.walk, before.walk)
  assert.equal(read.story, before.story)
  escapeReview(read, () => assert.fail('review closed'))
  assert.equal(store.getState().code, null)
  assert.equal(store.getState().focus, before.focus)
})

test('a test without a source anchor never opens the first change of its file as evidence', () => {
  const store = start({ ...pull, nodes: pull.nodes.map(node => node.id === 'u14' ? { ...node, anchors: [] } : node) })
  openEvidenceNode(store, 'u14')
  assert.equal(store.getState().code, null)
  assert.match(store.getState().notice?.text ?? '', /source|lines/i)
})
