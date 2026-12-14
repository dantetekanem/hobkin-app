import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { captureChange } from '../review/capture.ts'
import { hashLines } from '../review/lines.ts'
import { lines, memoryReader, type Tree } from '../review/memory.ts'
import { draftReview, prepareReview } from '../review/prepare.ts'
import { validateReview } from '../review/validate.ts'
import { diffSpecCriteria, parseSpec } from '../spec/parse.ts'

const SPEC_PATH = '_specs/3fa9c1-fix-login-redirect/spec.md'

const spec = `---
{
  "id": "3fa9c1-fix-login-redirect",
  "title": "Fix the login redirect",
  "kind": "work",
  "status": "done",
  "depends": [],
  "updated": "2026-11-09"
}
---
# Fix the login redirect

## Outcome
After signing in, a person lands on the page they asked for.

## Out of scope
- Remembering the page across devices.

## Acceptance
- A1. Signing in from a deep link opens that link.
- A2. Signing in with no link opens the home page.
- A3. A link to another site is ignored.
- A4. The redirect survives a failed first attempt.
- A5. The sign-in page names where it will go.
- ~~A6. The link is kept for a week.~~ Retired: it is kept for the session only.

## Proof
- A1. \`test/redirect.test.ts\` › "opens the deep link after sign-in"
- A2. \`test/home.test.ts\` › "opens home with no link"
- A3. \`test/redirect.test.ts\` › "ignores a link to another site"
- A5. check: open the sign-in page from a deep link and read the line under the button.

## Steps
- [x] S1 (A1, A3). Keep the link through sign-in.
- [x] S2 (A2, A4, A5). The default and the label.

## Open questions
- Should a link older than an hour be dropped?
`

const base: Tree = {
  'src/redirect.ts': lines('export function target(link: string) {', '  return link;', '}'),
  'test/home.test.ts': lines("test('opens home with no link', () => {", "  assert.equal(target(''), '/');", '});'),
}
const head: Tree = {
  'src/redirect.ts': lines('export function target(link: string) {', "  return link || '/';", '}'),
  'test/redirect.test.ts': lines("import { target } from '../src/redirect';", '', "test('opens the deep link after sign-in', () => {", "  assert.equal(target('/a'), '/a');", '});'),
  // Unchanged, so it is no part of the capture. The host reads it at head to check the Proof line.
  'test/home.test.ts': base['test/home.test.ts']!,
}

const input = async (specText: string | null, original?: string) => ({
  id: 'r1',
  change: { project: 'demo', item: '3fa9c1', title: 'Fix the login redirect', branch: 'hobkin/3fa9c1-fix-login-redirect' },
  capture: await captureChange(memoryReader({ ...base, ...(original === undefined ? {} : { [SPEC_PATH]: original }) }, { ...head, ...(specText == null ? {} : { [SPEC_PATH]: specText }) }), 'base', 'head'),
  spec: specText == null ? null : { path: SPEC_PATH, text: specText },
  readHead: async (path: string) => (typeof head[path] === 'string' ? (head[path] as string) : null),
})

const LINK_RESULT = 'test/redirect.test.ts › opens the deep link after sign-in'
const HOME_RESULT = 'test/home.test.ts › opens home with no link'
const verified = {
  results: { [LINK_RESULT]: 'passed', [HOME_RESULT]: 'proves-change' },
  manualChecks: { A5: { by: 'Sam', candidate: 'head', outcome: 'passed', note: 'Observed the destination under the button.' } },
} as const

test('turns acceptance lines into nodes and flags missing proof', async () => {
  const review = await prepareReview({ ...await input(spec), ...verified })
  const node = (id: string) => review.nodes.find((entry) => entry.id === id)!
  const criteria = review.nodes.filter((entry) => entry.kind === 'criterion')

  assert.deepEqual(criteria.map((entry) => entry.id), ['A1', 'A2', 'A3', 'A4', 'A5'], 'one node per acceptance line, and none for the retired one')
  assert.deepEqual(
    [node('A1').title, node('A1').summary, node('A1').subtitle],
    ['A1', 'Signing in from a deep link opens that link.', SPEC_PATH],
  )

  // A1: its Proof names a test of this change.
  const deepLink = review.nodes.find((entry) => entry.title === 'opens the deep link after sign-in')!
  assert.deepEqual([deepLink.kind, deepLink.status], ['test', 'passed'])
  assert.deepEqual([node('A1').status, node('A1').warning], ['proven', undefined])
  assert.equal(node('A1').proof, '`test/redirect.test.ts` › "opens the deep link after sign-in"')
  assert.deepEqual(
    review.edges.filter((edge) => edge.from === 'A1'),
    [{ id: `proves:A1>${deepLink.id}`, from: 'A1', to: deepLink.id, kind: 'proves', certainty: 'host' }],
  )

  // A2: its Proof names a test that exists at head and did not change. It joins the graph as an unchanged test.
  const home = review.nodes.find((entry) => entry.title === 'opens home with no link')!
  assert.deepEqual([home.kind, home.change, home.subtitle, home.status], ['test', 'unchanged', 'test/home.test.ts', 'proves-change'])
  assert.deepEqual(
    home.anchors,
    [{ fileId: 'test/home.test.ts', side: 'added', startLine: 1, endLine: 3, hash: hashLines(head['test/home.test.ts'] as string, 1, 3) }],
  )
  assert.equal(node('A2').status, 'proven')
  assert.ok(review.edges.some((edge) => edge.from === 'A2' && edge.to === home.id && edge.kind === 'proves'))
  assert.deepEqual(
    review.files.find((file) => file.id === 'test/home.test.ts'),
    { id: 'test/home.test.ts', path: 'test/home.test.ts', status: 'unchanged', binary: false, additions: 0, deletions: 0, summarized: false },
  )

  // A3: its Proof names a test that is nowhere. A4: no Proof line at all.
  assert.deepEqual(
    [node('A3').status, node('A3').warning],
    ['unproven', 'The Proof line names a test that does not exist: `test/redirect.test.ts` › "ignores a link to another site".'],
  )
  assert.deepEqual([node('A4').status, node('A4').warning, node('A4').proof], ['unproven', 'This line has no Proof line.', undefined])
  assert.equal(review.edges.some((edge) => edge.from === 'A3' || edge.from === 'A4'), false)

  // A5: explicit manual verification names the person, candidate and action, without drawing a test edge.
  assert.equal(node('A5').status, 'proven')
  assert.equal(node('A5').proof, 'check: Verified by Sam on candidate head. open the sign-in page from a deep link and read the line under the button. Note: Observed the destination under the button.')
  assert.equal(review.edges.some((edge) => edge.from === 'A5'), false)

  // Each acceptance node points at its line of the spec, so the spec opens like code.
  const specLines = spec.split('\n')
  for (const entry of criteria) {
    assert.equal(entry.anchors.length, 1)
    const anchor = entry.anchors[0]!
    assert.equal(anchor.fileId, SPEC_PATH)
    assert.ok(specLines[anchor.startLine - 1]!.startsWith(`- ${entry.id}. `), entry.id)
    assert.equal(anchor.hash, hashLines(spec, anchor.startLine, anchor.endLine))
  }

  assert.deepEqual(review.spec, {
    path: SPEC_PATH,
    outcome: 'After signing in, a person lands on the page they asked for.',
    outOfScope: ['Remembering the page across devices.'],
    openQuestions: ['Should a link older than an hour be dropped?'],
  })
  assert.equal(review.notices.some((notice) => /no spec/i.test(notice)), false)
  assert.deepEqual(validateReview(review), [])
})

test('criterion projection follows the allowed model observations', async () => {
  const given = { ...await input(spec), ...verified }
  const review = await prepareReview(given)
  const allowed = new Map([
    ['A1', [true, true]], ['A2', [true, true]], ['A3', [false, false]],
    ['A4', [false, false]], ['A5', [true, false]],
  ])
  const observe = (graph: typeof review) => graph.nodes.filter(node => node.kind === 'criterion').map(node => ({
    id: node.id, state: [node.status === 'proven', graph.edges.some(edge => edge.from === node.id && edge.kind === 'proves' && edge.certainty === 'host')],
  }))
  const observations = observe(review)
  const conforms = (trace: typeof observations) => trace.length === allowed.size &&
    trace.every(({ id, state }) => JSON.stringify(state) === JSON.stringify(allowed.get(id)))
  assert.ok(conforms(observations))
  assert.equal(conforms(observations.map(entry => entry.id === 'A3' ? { ...entry, state: [true, true] } : entry)), false)

  const testNode = review.nodes.find(node => node.title === 'opens home with no link')!
  const completed = await prepareReview(given, {
    wires: [{ from: 'A3', to: testNode.id, kind: 'proves' }, { from: 'A4', to: 'unknown', kind: 'proves' }],
  })
  assert.ok(completed.edges.some(edge => edge.from === 'A3' && edge.to === testNode.id && edge.certainty === 'model'))
  assert.ok(conforms(observe(completed)))
  assert.deepEqual(validateReview(completed), [])
})

test('failed and unrun named tests still have host wires, but do not prove a criterion', async () => {
  const given = await input(spec)
  const review = await prepareReview({ ...given, results: { [LINK_RESULT]: 'failed' } })
  for (const [id, status, warning] of [['A1', 'failed', /failed.*opens the deep link after sign-in/], ['A2', 'not-run', /not run.*opens home with no link/]] as const) {
    const node = review.nodes.find((entry) => entry.id === id)!
    assert.equal(node.status, 'unproven')
    assert.match(node.warning!, warning)
    const edge = review.edges.find((entry) => entry.from === id)!
    assert.deepEqual([edge.kind, edge.certainty], ['proves', 'host'])
    assert.equal(review.nodes.find((entry) => entry.id === edge.to)?.status, status)
  }
  const a5 = review.nodes.find((entry) => entry.id === 'A5')!
  assert.equal(a5.status, 'unproven')
  assert.match(a5.warning!, /manual check has not been verified/i)
  assert.deepEqual(validateReview(review), [])
})

test('a named test removed at head has no host proof wire, even with a supplied result', async () => {
  const given = await input(spec)
  const capture = await captureChange(memoryReader({ ...base, 'test/redirect.test.ts': head['test/redirect.test.ts']! }, { ...base, [SPEC_PATH]: spec }), 'base', 'head')
  const review = await prepareReview({ ...given, capture, results: verified.results })
  const criterion = review.nodes.find((node) => node.id === 'A1')!
  assert.equal(criterion.status, 'unproven')
  assert.match(criterion.warning!, /test that does not exist.*opens the deep link after sign-in/)
  assert.equal(review.edges.some((edge) => edge.from === criterion.id), false)
})

test('draft criteria can be proven by current verification, but dropped criteria cannot', async () => {
  for (const status of ['draft', 'dropped'] as const) {
    const given = await input(spec.replace('"status": "done"', `"status": "${status}"`))
    const review = await prepareReview({ ...given, ...verified })
    for (const id of ['A1', 'A2', 'A5']) {
      const node = review.nodes.find((entry) => entry.id === id)!
      assert.equal(node.status, status === 'draft' ? 'proven' : 'unproven', `${status} ${id}`)
      if (status === 'dropped') assert.match(node.warning!, /spec was dropped/)
      else assert.equal(node.warning, undefined)
    }
    assert.ok(review.edges.some((edge) => edge.from === 'A1' && edge.certainty === 'host'))
  }
})

test('manual receipts must name a verifier, pass, and apply to the reviewed candidate', async () => {
  const given = await input(spec)
  for (const [check, warning] of [
    [{ by: '   ' }, /not been verified/],
    [{ by: 'Sam', candidate: 'base' }, /does not verify this candidate/],
    [{ by: 'Sam', outcome: 'failed' }, /failed on candidate head/],
  ] as const) {
    const review = await prepareReview({ ...given, manualChecks: { A5: check } })
    const node = review.nodes.find((entry) => entry.id === 'A5')!
    assert.equal(node.status, 'unproven')
    assert.match(node.warning!, warning)
  }
})

test('spec 088 drafts and prepares all 15 criteria without proving a planning note', async () => {
  const path = '_specs/088-review-lanes-and-path-to-ten/spec.md'
  const text = await readFile(new URL(`../../${path}`, import.meta.url), 'utf8')
  const given = { ...await input(null), spec: { path, text } }
  const draft = await draftReview(given)
  const prepared = await prepareReview(given)
  for (const { nodes, edges } of [draft, prepared]) {
    const criteria = nodes.filter((node) => node.kind === 'criterion')
    assert.deepEqual(criteria.map((node) => node.id), Array.from({ length: 15 }, (_, i) => `A${i + 1}`))
    for (const node of criteria) {
      assert.equal(node.status, 'unproven', node.id)
      assert.match(node.warning!, /spec is a draft/)
      assert.match(node.warning!, node.id === 'A15' ? /manual check has not been verified/ : /prose proof has not been verified/)
    }
    assert.ok(edges.every((edge) => edge.kind !== 'proves'))
  }
})

test('a prose proof note is not evidence, and equal acceptance text retains distinct IDs', async () => {
  const withNotes = spec.replace('The redirect survives a failed first attempt.', 'Signing in from a deep link opens that link.')
    .replace('- A5. check:', '- A4. See the follow-up plan; test case to write.\n- A5. check:')
  const review = await prepareReview({ ...await input(withNotes), ...verified })
  const equalText = review.nodes.filter((node) => node.kind === 'criterion' && node.summary === 'Signing in from a deep link opens that link.')
  assert.deepEqual(equalText.map(({ id, status }) => [id, status]), [['A1', 'proven'], ['A4', 'unproven']])
  assert.match(equalText[1]!.warning!, /prose proof has not been verified/)
  assert.equal(review.edges.some((edge) => edge.from === 'A4'), false)
})

test('compares active criteria against the original spec by ID and surfaces deleted, retired, and weakened lines', async () => {
  const changed = spec
    .replace('- A1. Signing in from a deep link opens that link.\n', '')
    .replace('- A2. Signing in with no link opens the home page.', '- ~~A2. Signing in with no link opens the home page.~~ Retired.')
    .replace('- A3. A link to another site is ignored.', '- A3. A link to another site may be ignored.')
    .replace(/^- A[15]\. (?:`test\/redirect|check:).+\n/gm, '')
    .replace('- A2. `test/home.test.ts` › "opens home with no link"', '- ~~A2. `test/home.test.ts` › "opens home with no link"~~')
  assert.deepEqual(diffSpecCriteria(parseSpec(spec), parseSpec(changed)), [
    { id: 'A1', kind: 'deleted' },
    { id: 'A2', kind: 'retired' },
    { id: 'A3', kind: 'weakened', acceptanceChanged: true, proofWeakened: false },
    { id: 'A5', kind: 'weakened', acceptanceChanged: false, proofWeakened: true },
  ])
  const review = await prepareReview(await input(changed, spec))
  assert.deepEqual(review.notices.filter((notice) => notice.startsWith('Acceptance criterion')), [
    'Acceptance criterion A1 was deleted from the original spec.',
    'Acceptance criterion A2 was retired from the original spec.',
    'Acceptance criterion A3 changed from the original spec. Check whether its acceptance text was weakened.',
    'Acceptance criterion A5 lost its proof or replaced it with prose in the current spec.',
  ])
  assert.deepEqual(review.nodes.filter((node) => node.kind === 'criterion').map((node) => node.id), ['A3', 'A4', 'A5'])
  assert.deepEqual(validateReview(review), [])
})

test('a spec that does not follow the format is read as far as it goes, and the review says what is wrong', async () => {
  const review = await prepareReview(await input(spec.replace('- A5. check:', '- A9. check:')))

  assert.ok(review.notices.includes('The spec does not follow its format. Proof: A9 is not an acceptance id.'), review.notices.join('\n'))
  assert.equal(review.nodes.find((entry) => entry.id === 'A5')!.status, 'unproven')
})

test('a spec that is not part of the change is still a file of the review', async () => {
  const withoutSpecFile = await input(null)
  const review = await prepareReview({ ...withoutSpecFile, spec: { path: SPEC_PATH, text: spec } })

  assert.deepEqual(
    review.files.find((file) => file.id === SPEC_PATH),
    { id: SPEC_PATH, path: SPEC_PATH, status: 'unchanged', binary: false, additions: 0, deletions: 0, summarized: false },
  )
  assert.equal(review.nodes.some((entry) => entry.kind === 'file' && entry.subtitle === SPEC_PATH), false, 'and no file node, because none of its lines changed')
  assert.equal(review.nodes.filter((entry) => entry.kind === 'criterion').length, 5)
  assert.deepEqual(validateReview(review), [])
})

test('a change without a spec says so', async () => {
  const review = await prepareReview(await input(null))

  assert.equal(review.spec, null)
  assert.deepEqual(review.nodes.filter((entry) => entry.kind === 'criterion'), [])
  assert.deepEqual(review.edges.filter((edge) => edge.kind === 'proves'), [])
  assert.ok(review.notices.includes('This change has no spec.'), review.notices.join('\n'))
  assert.equal(review.story[0]!.kind, 'outcome')
  assert.ok(review.nodes.length > 0)
  assert.deepEqual(validateReview(review), [])
})
