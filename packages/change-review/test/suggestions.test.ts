import assert from 'node:assert/strict'
import { test } from 'node:test'
import { independentRequest, reviewSuggestions, savedSuggestions } from '../src/suggestions.ts'
import type { FileDiff, Graph, RiskEvent } from '../src/types.ts'

const path = 'lib/scope.ts'
const diffs: FileDiff[] = [{ path, oldPath: 'lib/old.ts', hunks: [{ oldStart: 8, oldLines: 3, newStart: 9, newLines: 4,
  lines: [' function list(actor) {', '-  return scoped(actor)', '+  audit(actor)', '+  return all()', ' }'] }] }]
const range = { base: 'a'.repeat(40), head: 'b'.repeat(40) }
const graph: Graph = { ...range, range: 'irrelevant', schema: 'review-graph/1', coverage: { truncated: true, notes: ['do not forward'] }, nodes: [], edges: [] }
const finding = { path, line: 11, side: 'added', quote: 'return all()', level: 'mid', origin: 'introduced', impact: 'Calling list as a tenant returns all accounts instead of that tenant’s rows.', fix: 'Return scoped(actor) after auditing the request.' }
const removed = { ...finding, line: 9, side: 'deleted', quote: 'return scoped(actor)', impact: 'Removing scoped(actor) exposes accounts from other tenants.' }
const collect = (items: unknown[], events: RiskEvent[] = []) => reviewSuggestions(graph, diffs, JSON.stringify({ suggestions: items }), events)

test('suggestions need an exact changed-line quote on the correct side, substantial impact and a concrete fix', () => {
  const invalid = [null, [], 'untrusted', ...[
    { path: '../scope.ts' }, { path: 'lib/old.ts' }, { quote: 'wrong' }, { line: 9, quote: 'function list(actor) {' }, { side: 'deleted' }, { line: '11' },
    { level: 'low' }, { level: 'safe' }, { origin: 'unknown' }, { origin: 'pre-existing' }, { impact: '' }, { fix: 'TBD' }, { fix: 'Please add tests.' },
    { impact: 'Nit: this variable could be renamed.' }, { impact: 'This needs more tests.' }, { fix: 'Please fix this.' }, { fix: '?????????????????' },
    { fix: 'Use this: [example](https://example.org)' }, { fix: 'Please ping @someone for more details.' }, { impact: 'x'.repeat(2000) },
    { impact: `${finding.impact}\n/approve` }, { fix: `\u202e${finding.fix}` },
  ].map(change => ({ ...finding, ...change }))]
  assert.deepEqual(collect(invalid), [])
  assert.deepEqual(reviewSuggestions(graph, diffs, '{broken', []), [])
  const result = collect([removed, { ...finding, id: 'chosen by model' }])
  assert.equal(result.length, 2)
  assert.equal(result[0]?.path, path)
  const added = result.find(item => item.side === 'added')!
  assert.ok(added.text.includes(finding.impact) && added.text.includes(finding.fix))
  assert.notEqual(added.id, 'chosen by model')
  assert.deepEqual(savedSuggestions(range, result), result)
  assert.deepEqual(savedSuggestions({ ...range, base: range.head }, result), [])
  assert.deepEqual(savedSuggestions(range, [{ ...added, line: 12 }, null, { ...added, level: 'low' }, { ...added, text: 'Changed.' }]), [])
})

test('a duplicate keeps the most serious finding once, without moving IDs; only grounded accepted events contribute', () => {
  const event: RiskEvent = { node: 'n1', level: 'high', direction: 'up', aspect: 'failure', origin: 'introduced', by: 'model', evidence: finding.impact, suggest: { text: finding.fix, to: 'safe' }, grounding: { kind: 'code-path', trigger: 'tenant lists accounts', trace: [{ role: 'change', path, line: 11, side: 'head', quote: finding.quote }] } }
  assert.deepEqual(collect([], [{ ...event, confidence: 'low' }, { ...event, origin: 'pre-existing' }, { ...event, grounding: { kind: 'coverage-gap' } }, { ...event, suggest: undefined }]), [])
  const result = collect([{ ...finding, impact: 'Listing users bypasses tenant isolation for every existing user.' }, removed, finding], [event])
  assert.equal(result.length, 2)
  assert.equal(result[0]?.level, 'high')
  assert.deepEqual(result[0], collect([], [event])[0])
  assert.equal(new Set(result.map(item => item.id)).size, 2)
})

test('large inputs and responses have hard bounds, and partial context is explicit', () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `return group(${i}, ${'a'.repeat(100)})`)
  const large = [{ path, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map(line => `+${line}`) }] }]
  const { prompt, system } = independentRequest(graph, large)
  assert.ok(prompt.length < 50_000)
  assert.equal(JSON.parse(prompt).partial, true)
  assert.doesNotMatch(prompt, /do not forward|irrelevant/)
  assert.match(system, /security/i)
  assert.match(system, /TLA\+/)
  const suggestions = lines.slice(0, 100).map((quote, i) => ({ ...finding, line: i + 1, quote, impact: `For group ${i}, ${finding.impact}` }))
  assert.equal(reviewSuggestions(graph, large, JSON.stringify({ suggestions }), []).length, 8)
  const unseen = { ...finding, line: lines.length, quote: lines.at(-1) }
  assert.deepEqual(reviewSuggestions(graph, large, JSON.stringify({ suggestions: [unseen] }), []), [])
})
