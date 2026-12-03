import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Review, ReviewEdge, ReviewNode } from '#shared/review/types.ts'
import { reconcileWithMap } from '../src/review/assessment.ts'

const node = (id: string, kind: ReviewNode['kind'], more: Partial<ReviewNode> = {}) => ({ id, kind, title: id, ...more }) as ReviewNode
const wire = (from: string, kind: ReviewEdge['kind'], to: string): ReviewEdge => ({ id: `${from}-${kind}-${to}`, from, to, kind, certainty: 'host' })
const review = (nodes: ReviewNode[], edges: ReviewEdge[], paths: Review['paths'] = []) => ({ nodes, edges, paths, notices: [] }) as unknown as Review

test("a node the scan found no caller for, while the map wires one to it, says none of its callers leads to a way in", () => {
  const lone = { role: 'changed', hops: 0, none: 'no-callers', path: 'Found nothing that calls it.' } as const
  const nodes = [node('total', 'code', { lifecycle: lone }), node('checkout', 'context'), node('tax', 'code', { lifecycle: lone }), node('round', 'code', { lifecycle: lone })]
  // checkout calls total through a called-by wire; tax is called by total; round has no caller in the map.
  const reconciled = reconcileWithMap(review(nodes, [wire('total', 'called-by', 'checkout'), wire('total', 'calls', 'tax')]), {})

  assert.deepEqual(reconciled.nodes.map((entry) => entry.lifecycle?.path), ['None of its callers in the review leads to a way in.', undefined, 'None of its callers in the review leads to a way in.', 'Found nothing that calls it.'])
  assert.equal(reconciled.notices.filter((notice) => /None of its callers/.test(notice)).length, 2)
})

test('code that tests reach only through a caller they test is named, along call wires and the tests\' paths', () => {
  const nodes = [node('t1', 'test'), node('controller', 'code'), node('service', 'code'), node('repo', 'code'), node('helper', 'file'), node('alone', 'code')]
  const edges = [wire('t1', 'exercises', 'controller'), wire('controller', 'calls', 'service'), wire('service', 'calls', 'repo')]
  const reconciled = reconcileWithMap(review(nodes, edges, [{ id: 'p1', test: 't1', hops: ['t1', 'controller', 'helper'] }]), {})

  const crossed = reconciled.notices.filter((notice) => notice.startsWith('Tests reach'))
  assert.equal(crossed.length, 1, 'one notice for each caller they test')
  for (const name of ['service', 'repo', 'helper']) assert.ok(crossed[0]!.includes(name), name)
  assert.ok(crossed[0]!.includes('controller') && !crossed[0]!.includes('alone'))
})

test('a blind check that did not run, unless there was no model to ask, and a scan that ran without refused options are said in the notices', () => {
  const refused = 'This agentic-search does not take --callers, so the scan ran without it: its caller and test coverage may be incomplete. agentic-search 0.8.0 or newer takes it.'
  const said = (blind: { ran: boolean; check: null; note?: string } | null) => reconcileWithMap(review([], []), { blind, coverage: { notes: [refused, 'The scan stopped at 400 nodes.'] } }).notices

  assert.deepEqual(said({ ran: false, check: null, note: 'the checker failed (timeout), so the check did not run' }), [refused, 'The blind check did not run: the checker failed (timeout), so the check did not run.'])
  assert.deepEqual(said({ ran: false, check: null, note: 'no model to ask' }), [refused])
  assert.deepEqual(said(null), [refused])
})
