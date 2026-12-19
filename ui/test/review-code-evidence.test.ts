import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { hashLines } from '#shared/review/lines.ts'
import type { ReviewNode, ReviewObservation } from '#shared/review/types.ts'
import { CodePanel } from '../src/features/review/code/CodePanel.tsx'
import { DiffView } from '../src/features/review/code/DiffView.tsx'
import { Explanation } from '../src/features/review/code/Explanation.tsx'
import { toStepUnit } from '../src/features/review/reading/model.ts'
import { matchesTest, ruleEvidence, testEvidence } from '../src/features/review/code/test-evidence.ts'
import { openEvidenceNode } from '../src/features/review/panel/open-evidence.ts'
import { pullAssessment, pullReview } from '../src/features/review/sample/pull.ts'
import { sampleSource } from '../src/features/review/source.ts'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { createCameraRig } from '../src/features/review/story/rig.ts'

const pull = pullReview('pr:hobkin-sample/storefront/482')
const testCase = pull.nodes.find(node => node.id === 'u14')!
const units = pullAssessment().units!.units

function panel(evidence: ReviewNode, observations: ReviewObservation[] = []) {
  const review = { ...pull, observations, nodes: pull.nodes.map(node => node.id === evidence.id ? evidence : node) }
  const session = createSession(review, createReviewMemory(memoryStorage()))
  session.getState().goTo(1)
  openEvidenceNode(session, evidence.id)
  session.getInitialState = session.getState // Render the session as it stands after the click.
  const value = { session, source: sampleSource, camera: createCameraRig() }
  const children = createElement(CodePanel, { height: 300, windowHeight: 1000, units, ask: null })
  return renderToStaticMarkup(createElement(StageProvider, { value, children }))
}

test('the test explanation reports an unverified case and the suite observations, not the previous topic', () => {
  const html = panel({ ...testCase, title: 'a stored true string hides the profile email from another user',
    status: 'not-run', runnerError: true, testError: { suite: { errors: 16, tests: 17 }, assetLookup: true } })
  assert.match(html, /Suite error/i)
  assert.match(html, /unverified|no case result/i)
  assert.match(html, /16 errors in 17 tests/)
  assert.match(html, /no failed assertions/)
  assert.match(html, /Sprockets/)
  assert.doesNotMatch(html, /link_user_tags|so this fails|caused by|test failed/i)
})

test('a named failure identifies the case and its CI job even if a different unit is in focus', () => {
  const html = panel({ ...testCase, ranIn: { place: 'ci', job: 'Ruby 3', url: 'https://example.com' } })
  assert.match(html, /Failed in CI/)
  assert.match(html, /Ruby 3/)
  assert.match(html, /tries once more when the monitor times out/)
  assert.match(html, /production_errors_test\.rb:38/)
  assert.doesNotMatch(html, /link_user_tags|Suite error|unverified/i)
})

test('the code panel separates what this test expects from the effect of reverting the implementation', () => {
  const at = { node: testCase.id, side: 'added' as const, line: 39, text: 'Checks the response.', plain: 'One retry is expected.' }
  const observations = [at,
    { ...at, node: 'sibling', plain: 'Neighbor test' },
    { ...at, line: 42, plain: 'Next range' },
    { ...at, side: 'deleted' as const, plain: 'Earlier version' }]
  const html = panel({ ...testCase, status: 'proves-change', testContrast: { kind: 'revert', symbol: 'report' } }, observations)
  const probe = panel({ ...testCase, status: 'proves-change', testContrast: { kind: 'probe', symbol: 'report' } }, observations)
  assert.match(probe, /forced to throw/)
  assert.doesNotMatch(probe, /revert/i)
  assert.match(html, /One retry is expected/)
  assert.match(html, /passed.*failed.*revert/i)
  assert.doesNotMatch(html, /Neighbor test|Next range|Earlier version/)
  const interrupted = panel({ ...testCase, status: 'not-run', runnerError: true }, observations)
  assert.match(interrupted, /One retry is expected/)
  assert.match(interrupted, /unverified/)
  assert.doesNotMatch(interrupted, /passed.*failed.*revert/i)
})

test('the tag prefers the head anchor, never an earlier deletion or a shifted test with the same file id', () => {
  const file = { ...pull.files[0]!, oldPath: 'test/old.rb', path: 'test/controllers/profiles_controller_test.rb' }
  const title = 'a stored true string hides the profile email from another user'
  const head = `${'other\n'.repeat(176)}test "${title}" do\n  check\nend\n`
  const base = 'test "before" do\nend\n'
  const contents = { fileId: file.id, path: file.path, binary: false, head, base }
  const old = { fileId: file.id, side: 'deleted' as const, startLine: 1, endLine: 2, hash: hashLines(base, 1, 2) }
  const changed = { fileId: file.id, side: 'added' as const, startLine: 177, endLine: 179, hash: hashLines(head, 177, 179) }
  const evidence = testEvidence({ ...testCase, title, anchors: [old, changed] }, file)!
  assert.equal(evidence.location, `${file.path}:177`)
  assert.equal(evidence.tag.side, 'added')
  assert.equal(evidence.tag.line, 177)
  assert.equal(matchesTest(contents, evidence), true)
  assert.equal(matchesTest({ ...contents, head: `shifted\n${head}` }, evidence), false)
  assert.equal(matchesTest({ ...contents, head: null }, evidence), false)
  const removed = testEvidence({ ...testCase, anchors: [old] }, file)!
  assert.equal(removed.location, 'test/old.rb:1 (base)')
  assert.equal(matchesTest(contents, removed), true)
})

test('the first test starts after imports and setup, while validation still covers its whole captured range', () => {
  const file = { ...pull.files[0]!, path: 'test/system/date_test.rb' }
  const head = 'require "test_helper"\nclass DateTest\n  test "refresh" do\n    check\n  end\nend\n'
  const anchor = { fileId: file.id, side: 'added' as const, startLine: 1, endLine: 5, hash: hashLines(head, 1, 5) }
  const subject = { ...testCase, subtitle: file.path, anchors: [anchor], testLine: 3 }
  const cited = testEvidence(subject, file)!
  assert.equal(cited.location, file.path + ':3')
  assert.equal(cited.tag.line, 3)
  assert.equal(matchesTest({ fileId: file.id, path: file.path, binary: false, head: head.replace('test_helper', 'other'), base: null }, cited), false)
  assert.equal(testEvidence({ ...subject, testLine: 6 }, file)!.tag.line, 1)
  assert.equal(testEvidence({ ...subject, anchors: [{ ...anchor, side: 'deleted' }] }, file)!.tag.line, 1)
})

test('the before link selects the deleted rule, not an unrelated addition or a nearby unverified line', () => {
  const file = pull.files[0]!
  const base = 'header\nold check\nend\n'
  const anchor = { fileId: file.id, side: 'deleted' as const, startLine: 1, endLine: 3, hash: hashLines(base, 1, 3) }
  const subject = { ...testCase, kind: 'code' as const, anchors: [anchor] }
  const fact = { node: subject.id, line: 2, side: anchor.side, text: 'Old check.' }
  const point = ruleEvidence(subject, file, fact)!
  assert.equal(point.tag.side, 'deleted')
  assert.equal(point.tag.line, 2)
  const unit = { ...toStepUnit(units[0]!), title: 'Current implementation' }
  const detail = renderToStaticMarkup(createElement(Explanation, { unit, node: subject, previous: point, ask: null }))
  assert.match(detail, /Old check\./)
  assert.match(detail, /:2 \(base\)/)
  assert.doesNotMatch(detail, /Current implementation/)
  assert.equal(matchesTest({ fileId: file.id, path: file.path, head: null, binary: false, base: 'shift\n' + base }, point), false)
  assert.equal(ruleEvidence(subject, file, { ...fact, node: 'other' }), null)
  assert.equal(ruleEvidence(subject, file, { ...fact, line: 4 }), null)
  assert.equal(ruleEvidence(subject, file, { ...fact, side: 'added' }), null)
})

test('a cited current rule selects the verified line on the new side, even when the old line number matches', () => {
  const file = { ...pull.files[0]!, path: 'jobs.js', oldPath: 'old.js' }
  const head = 'start\nguard\nfinish'
  const range = { fileId: file.id, startLine: 1, endLine: 3, hash: hashLines(head, 1, 3) }
  const subject = { ...testCase, kind: 'code' as const, anchors: [{ ...range, side: 'deleted' as const }, { ...range, side: 'added' as const }] }
  const fact = { node: subject.id, line: 2, side: 'added' as const, text: 'Check current marker.' }
  const point = ruleEvidence(subject, file, fact)!
  assert.equal(point.location, 'jobs.js:2')
  assert.deepEqual([point.tag.side, point.tag.text], ['added', 'Now'])
  const contents = { fileId: file.id, path: file.path, head, base: head, binary: false }
  assert.equal(matchesTest(contents, point), true)
  assert.equal(matchesTest({ ...contents, head: 'shift\\n' + head }, point), false)
  const html = renderToStaticMarkup(createElement(Explanation, { node: subject, unit: undefined, previous: point, ask: null }))
  assert.match(html, /Current source/)
  assert.doesNotMatch(html, /Before this change|old.js/)
})

test('the source tag sits once on the exact test line, including split rows with context on both sides', () => {
  const file = { binary: false, path: 'tests.rb', base: 'first\ntest title\nold body', head: 'first\ntest title\nnew body' }
  for (const split of [false, true]) {
    const html = renderToStaticMarkup(createElement(DiffView, { file, natural: true, split,
      emphasis: [{ side: 'added', startLine: 2, endLine: 3 }],
      lineTag: { side: 'added', line: 2, text: 'Suite error · test unverified', tone: 'quiet' },
    }))
    assert.equal(html.match(/Suite error/g)?.length, 1)
    const lines = html.split('<div class="dv-line"')
    const row = lines.find(line => line.includes('Suite error'))!
    assert.match(row, /test title/)
    if (split) assert.equal(row, lines.filter(line => line.includes('test title'))[1])
  }
})
