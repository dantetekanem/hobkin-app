import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashLines } from '#shared/review/lines.ts'
import type { Review, ReviewFileContents, ReviewNode } from '#shared/review/types.ts'
import { observations } from '../src/review/observations.ts'
import { citedPrediction } from '../src/review/comparison.ts'

function source(id: string, path: string, base: string, head: string, kind: 'code' | 'test' | 'file' = 'code') {
  const file: ReviewFileContents = { fileId: id, path, head, base, binary: false }
  const node: ReviewNode = { id, title: id, subtitle: path, kind, change: 'modified', summary: '', position: { x: 0, y: 0 },
    anchors: [base, head].flatMap((body, i) => {
      const endLine = body.split('\n').length
      return body ? [{ fileId: id, side: i ? 'added' as const : 'deleted' as const, startLine: 1, endLine, hash: hashLines(body, 1, endLine) }] : []
    }) }
  return { file, node }
}

const previous = `class Member
  FLAGS = {
    show_city: false,
  }.freeze
  define_method "#{setting}?" do
    value = send(setting)
    [true, '1'].include?(value)
  end
end`
const after = `class Member
  FLAGS = {
    show_city: false,
  }.freeze
  include Preferences
  stores_settings FLAGS
end`
const shared = `module Preferences
  ENABLED = [true, '1', 'true'].freeze
  def stores_settings(defaults)
    define_method(key) do
      value = settings.fetch(key, default)
      ENABLED.include?(value)
    end
    alias_method "#{key}?", key
  end
end`
const visit = (value: string, absent: boolean) => `@member.update!(show_city: ${value})
get directory_path(@member)
assert_response :success
assert_select ".info", text: @member.city${absent ? ', count: 0' : ''}`
const scenario = `test "show the city" do\n${visit('false', true)}\n${visit('"true"', false)}\nend`
function fixtures() {
  return [source('old', 'lib/member.rb', previous, after), source('new', 'lib/preferences.rb', '', shared),
    source('case', 'test/directory_test.rb', '', scenario, 'test')]
}
function compare(parts = fixtures()) {
  return observations(parts.map(p => p.node), parts.map(p => p.file)).find(row => row.comparison)?.comparison
}

test('captured settings generate a discriminating typed input, controls and exact citations, without a page verdict', () => {
  const result = compare()
  assert.equal(result?.kind, 'rule')
  assert.equal(result?.subject, 'show city')
  assert.equal(result?.expectation, 'The directory test expects the member’s city to appear.')
  assert.deepEqual(result?.choices.slice(0, 3), [
    { input: '"true"', before: 'Off', after: 'On', expectation: 'city present' },
    { input: 'true', before: 'On', after: 'On' },
    { input: 'false', before: 'Off', after: 'Off', expectation: 'city absent' },
  ])
  assert.deepEqual(result?.base, { node: 'old', line: 7 })
  assert.deepEqual(result?.head, { node: 'new', line: 2 })
  assert.deepEqual(compare(fixtures().reverse()), result)
  const reversed = fixtures()
  reversed[0] = source('old', 'lib/member.rb', previous.replace("true, '1'", "true, 'true'"), after)
  reversed[1] = source('new', 'lib/preferences.rb', '', shared.replace(", 'true'", ''))
  assert.deepEqual(compare(reversed)?.choices[0], { input: '"true"', before: 'On', after: 'Off', expectation: 'city present' })
  assert.equal(compare(reversed)?.expectation, result?.expectation)
  const hidden = fixtures()
  hidden[2] = source('case', 'test/directory_test.rb', '', visit('"true"', true), 'test')
  assert.match(compare(hidden)?.expectation ?? '', /expects the member’s city to be hidden\./)
})

test('unrelated settings, broken bindings, ambiguous literals and stale anchors cannot supply comparisons', () => {
  for (const input of [previous.replace('Member', 'Shop'), previous.replace('show_city:', 'show_cost:'),
    previous.replace('send(setting)', 'send(other)'), previous.replace('value)', 'fallback)'),
    previous.replace('true,', 'true, "true",'), previous.replace('true,', 'read_secret(),')]) {
    const parts = fixtures()
    parts[0] = source('old', 'lib/member.rb', input, after)
    assert.equal(compare(parts), undefined, input)
  }
  for (const body of [shared.replace('ENABLED.include?', 'OTHER.include?'), shared.replace('Preferences', 'Other'),
    shared.replace('value = settings', 'other = settings'), shared.replace('ENABLED.include?', 'return false\n      ENABLED.include?'),
    shared.replace('true,', 'true, fetch_external(),'), shared.replace('def stores_settings', 'def another_method')]) {
    const parts = fixtures()
    parts[1] = source('new', 'lib/preferences.rb', '', body)
    assert.equal(compare(parts), undefined, body)
  }
  for (const body of [after.replace('stores_settings FLAGS', 'stores_settings OTHER'), after.replace('  include', '  def show_city? = true\n  include')]) {
    const parts = fixtures()
    parts[0] = source('old', 'lib/member.rb', previous, body)
    assert.equal(compare(parts), undefined, body)
  }
  for (const at of [0, 1, 2]) {
    const parts = fixtures()
    parts[at]!.node.anchors[0]!.hash = 'stale'
    assert.equal(compare(parts), undefined)
  }
  assert.equal(compare([...fixtures(), source('duplicate', 'lib/other.rb', '', shared)]), undefined)
})

test('numeric boundaries in captured JavaScript and TypeScript yield a changed value and controls without running application code', () => {
  const gate = (condition: string) => 'export function expired(hours: number) {\n  return ' + condition + '\n}'
  const from = gate('hours > 24')
  const pair = (now: string, before = from) => compare([source('guard', 'packages/invoices/expiry.ts', before, now)])
  const result = pair(gate('hours >= 24'))
  assert.equal(result?.subject, 'hours')
  assert.equal(result?.summary, 'With hours set to 24, the old condition is false. The new one is true.')
  assert.deepEqual(result?.choices, [
    { input: '24', before: 'False', after: 'True' },
    { input: '23', before: 'False', after: 'False' },
    { input: '25', before: 'True', after: 'True' },
  ])
  assert.deepEqual(result?.base, { node: 'guard', line: 2 })
  assert.deepEqual(result?.head, result?.base)
  assert.equal(pair(gate('hours > 100'))?.choices[0]?.input, '25')
  assert.equal(pair(gate('minutes >= 24')), undefined)
  assert.equal(pair(gate('hours >= limit()')), undefined)
  assert.equal(pair(gate('hours > 24 || admin')), undefined)
  assert.equal(pair(gate('hours > 24')), undefined)
  assert.equal(pair(gate('hours >= 24') + '\nfunction other(hours) { return hours >= 23 }'), undefined)
  const arrow = (op: string) => 'export const late = days => days ' + op + ' 7'
  assert.equal(compare([source('late', 'app.js', arrow('<'), arrow('<='))])?.choices[0]?.input, '7')
})

test('a dependency update tests admissible versions, not installation or security outcomes', () => {
  const json = (v: string, section = 'devDependencies') => JSON.stringify({ [section]: { postcss: v } }, null, 2)
  const pkg = (before: string, after: string, broken = false) => {
    const row = source('manifest', 'tools/site/package.json', before, after, 'file')
    row.node.anchors = row.node.anchors.map(a => ({ ...a, startLine: 3, endLine: 3,
      hash: broken && a.side === 'added' ? 'stale' : hashLines(a.side === 'added' ? after : before, 3, 3) }))
    return compare([row])
  }
  assert.equal(pkg(json('8.5.32'), json('8.5.34'), true), undefined)
  const result = pkg(json('^8.5.32'), json('^8.5.34'))
  assert.equal(result?.subject, 'postcss')
  assert.match(result?.summary ?? '', /no longer allows postcss 8\.5\.32/)
  assert.deepEqual(result?.choices.slice(0, 2), [
    { input: '8.5.32', before: 'Allowed', after: 'Excluded' },
    { input: '8.5.34', before: 'Allowed', after: 'Allowed' },
  ])
  assert.deepEqual(result?.base, { node: 'manifest', line: 3 })
  assert.deepEqual(result?.head, result?.base)
  assert.match(result!.why, /manifest/i)
  assert.equal(pkg(json('8.5.32'), json('8.5.34'))?.choices[1]?.before, 'Excluded')
  assert.equal(pkg(json('~0.4.0'), json('^0.4.0')), undefined)
  assert.equal(pkg(json('8.5.32'), json('workspace:*')), undefined)
  assert.equal(pkg(json('8.5.32', 'scripts'), json('8.5.34', 'scripts')), undefined)
  assert.equal(pkg(json('8.5.32'), json('8.5.34', 'dependencies')), undefined)
  assert.equal(pkg(json('8.5.32'), json('8.5.34').replace('"postcss"', '"postcss": "9.0.0", "postcss"')), undefined)
  assert.equal(pkg(json('8.5.32'), json('8.5.34').replace('"postcss"', '"postcss": "9.0.0",\n    "postcss"')), undefined)
})

test('sparse review: a detailed rule still works among 100,000 summarized files without opening their bodies', () => {
  const gate = source('deadline', 'payments/time.ts', 'const expired = hours => hours > 24', 'const expired = hours => hours >= 24')
  let unavailable = 0
  const skipped: ReviewFileContents = { fileId: 'omitted', path: 'other/bulk.ts', binary: false,
    get head(): never { unavailable++; throw Error('not in the sparse checkout') },
    get base(): never { unavailable++; throw Error('not in the sparse checkout') } }
  const meta = (file: ReviewFileContents, summarized: boolean): Review['files'][number] =>
    ({ id: file.fileId, path: file.path, binary: false, summarized, status: 'modified', additions: 1, deletions: 1 })
  const count = 100_000
  const catalog = Array(count).fill(meta(skipped, true))
  const inputs = Array(count).fill(skipped)
  const nodes = Array(count).fill({ ...gate.node, id: 'skip', anchors: gate.node.anchors.map(a => ({ ...a, fileId: skipped.fileId })) })
  const seen = observations([...nodes, gate.node], [...inputs, gate.file], [...catalog, meta(gate.file, false)])
  assert.equal(seen.find(f => f.comparison)?.comparison?.choices[0]?.input, '24')
  assert.equal(unavailable, 0)
  assert.deepEqual(observations([gate.node], [...inputs, gate.file], [...catalog, meta(gate.file, true)]), [])
})

const prediction = { question: 'When is a parcel late?', choices: [
  { input: 'Day 5', before: 'On time', after: 'Late' }, { input: 'Day 4', before: 'On time', after: 'On time' },
], why: 'The new limit includes the last day.', base: { path: 'lib/ship.go', line: 2 }, head: { path: 'lib/ship.go', line: 2 } }
function pair() {
  const { file, node } = source('delivery', 'lib/ship.go', 'func late(day int) bool {\n return day > 5\n}', 'func late(day int) bool {\n return day >= 5\n}')
  const review: Pick<Review, 'files' | 'nodes'> = { files: [{ id: file.fileId, path: file.path, status: 'modified', binary: false, summarized: false, additions: 1, deletions: 1 }], nodes: [node] }
  return { file, review }
}

test('a proposed comparison needs two concrete, verified source witnesses; it never becomes a run', () => {
  const { file, review } = pair()
  const result = citedPrediction(review, [file], prediction)
  assert.equal(result?.kind, 'prediction')
  assert.deepEqual(result?.choices, prediction.choices)
  assert.deepEqual(result?.base, { node: 'delivery', line: 2 })
  assert.deepEqual(result?.head, result?.base)
  assert.equal(citedPrediction(review, [file], { ...prediction, head: { ...prediction.head, line: 10 } }), undefined)
  assert.equal(citedPrediction(review, [file], { ...prediction, base: { ...prediction.base, path: '../secret' } }), undefined)
  assert.equal(citedPrediction(review, [file], { ...prediction, base: { ...prediction.base, line: 1 }, head: { ...prediction.head, line: 1 } }), undefined)
  assert.equal(citedPrediction(review, [{ ...file, base: 'stale' }], prediction), undefined)
  assert.equal(citedPrediction(review, [{ ...file, head: null }], prediction), undefined)
  assert.equal(citedPrediction(review, [file], { ...prediction, choices: [] }), undefined)
  review.files[0]!.summarized = true
  assert.equal(citedPrediction(review, [file], prediction), undefined)
})

test('sparse capture: never touch unrelated contents, even when the witness is last', () => {
  const { file, review } = pair()
  let reads = 0
  const skipped: ReviewFileContents = { fileId: 'skip', path: 'other/pkg', binary: false,
    get head(): never { reads++; throw Error('uncaptured side') }, get base(): never { reads++; throw Error('uncaptured side') } }
  const sparse = Array.from({ length: 100_000 }, () => skipped)
  assert.equal(citedPrediction(review, [...sparse, file], prediction)?.kind, 'prediction')
  assert.equal(citedPrediction(review, sparse, prediction), undefined)
  assert.equal(reads, 0)
})
