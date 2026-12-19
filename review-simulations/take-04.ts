import assert from 'node:assert/strict'
import type { Case, Receipt } from './case.ts'
import type { Take } from './run.ts'

function checkTests({ graph, source }: Case): Receipt {
  const path = 'test/to-ten.test.ts'
  const suite = source(path)
  const tests = Array.from(suite.matchAll(/^test\('([^']+)'/gm), m => m[1])
  const assertions = suite.split('\n').filter(line => line.trimStart().startsWith('assert.'))
  const ownerChecks = assertions.filter(line => /\bby\b|reviewer|lane|rule/.test(line))
  assert.equal(tests.length, 2)
  assert.equal(assertions.length, 4)
  assert.equal(ownerChecks.length, 0)
  for (const word of ['gain', 'effort', 'at', 'problems']) assert.ok(assertions.some(line => line.includes(word)))
  const runs = (graph.runs ?? []).filter(r => r.kind === 'baseline' && !r.node)
    .map(r => ({ files: r.tests, outcome: r.outcome, exit: r.exit_code }))
  assert.ok(runs.some(r => r.files.includes(`packages/change-review/${path}`)))
  const passed = runs.filter(r => r.outcome === 'passed' && r.exit === 0).length
  assert.equal(passed, runs.length)
  return {
    kind: 'runtime', label: 'Submitted tests', ref: `${path}:7–20 · baseline`,
    fact: `${passed} of ${runs.length} focused test runs passed. The ${tests.length} new tests check points, effort, places and warnings. Of ${assertions.length} assertions, ${ownerChecks.length} name the author.`,
    data: { tests, assertions, ownerChecks, runs },
  }
}

// Check the actual construction and both call chains, not just the declared list of authors.
function trace({ source, baseText }: Case): Receipt {
  const types = source('src/types.ts')
  const model = source('src/model.ts')
  const shape = types.match(/export interface ScorePathItem \{\n([^}]+)\}/)?.[1]
  assert.ok(shape && !baseText('src/types.ts').includes('interface ScorePathItem'))
  const fields = Array.from(shape.matchAll(/^  (\w+): (.+)$/gm), m => [m[1], m[2]])
  assert.deepEqual(fields.map(([key]) => key), ['at', 'do', 'why', 'gain', 'effort', 'by'])
  const authors = fields.find(([key]) => key === 'by')?.[1]?.split(' | ')
  assert.deepEqual(authors, ["'reviewer'", "'lane'", "'rule'"])
  const reader = model.slice(model.indexOf('function needScoreOf('), model.indexOf('function needsOf('))
  const construction = reader.match(/return \[\{ at: place, do: action, why, gain: value.gain as number, effort: value.effort, by: '(\w+)' \}\]/)
  assert.ok(construction && !reader.includes('value.by'))
  const inputs = [...new Set(Array.from(reader.matchAll(/value\.(\w+)/g), m => m[1]))]
  assert.deepEqual(inputs.toSorted(), fields.slice(0, -1).map(([key]) => key).sort())
  const lines = (path: string, pattern: RegExp) => source(path).split('\n').flatMap((text, i) => pattern.test(text) ? [{ path, line: i + 1, text: text.trim() }] : [])
  const callers = [
    ...lines('src/pipeline.ts', /const answer = readReviewAnswer\(|answered = answer.needs|const rating = await rateNeeds\(/),
    ...lines('src/needs.ts', /const read = readRatings\(|const needs = kind \? capNeeds\(/),
    ...lines('src/model.ts', /const kept = needScoreOf\(|withNeeds\(needsOf\(/),
  ]
  assert.deepEqual(callers.map(c => c.line), [987, 1046, 1119, 275, 286, 1017, 1068, 1102])
  const paths = callers.filter(c => c.text.includes('needScoreOf(')).length
  const owner = construction[1]
  assert.equal(owner, 'reviewer')
  const limit = Number(reader.match(/raw.items.slice\(0, (\d+)\)/)?.[1])
  assert.equal(limit, 100)
  return {
    kind: 'static', label: 'Who fills the fields', ref: 'src/types.ts:640–652 · src/model.ts:978–988,1017,1068,1102 · src/needs.ts:275,286 · src/pipeline.ts:987,1046,1119',
    fact: `The record allows ${authors.length} sources. Both answers use the same check (${paths} routes): the AI proposes ${inputs.length} details — place, action, reason, points and effort. Hobkin writes “${owner}” as the source.`,
    data: { fields, inputs, owner, construction: construction[0], callers, limit },
  }
}

function probe(input: Case): Receipt[] {
  const receipts = [checkTests(input), trace(input)]
  const { model, graph, needs, head } = input
  const node = graph.nodes.find(n => n.symbol === 'readReviewAnswer')
  assert.ok(node)
  const known = { nodes: [{ id: node.id }], units: [], claims: [] }
  const step = { at: node.id, do: 'Test an empty answer.', why: 'Check that no score is invented.', gain: 1, effort: 'small' }
  const rating = { score: 8, evidence: 'The empty answer needs a test.', facts: [`${node.id}:proof`] }
  const encode = (items: unknown, score = rating.score, forged = false) => JSON.stringify({ events: [], needs: {
    kind: 'bug-fix', scores: { coverage: { ...rating, score, items, ...(forged ? { byRule: true } : {}) } },
  } })
  function read(items: unknown, score = rating.score, forged = false) {
    const answer = model.readReviewAnswer(encode(items, score, forged), known)
    const kept = answer.needs?.scores.coverage
    assert.ok(kept)
    const { items: advice, ...rest } = kept
    assert.deepEqual(rest, { ...rating, score })
    return { items: advice ?? [], warnings: answer.problems, score: kept.score }
  }
  const control = read([step])
  assert.deepEqual(control, { items: [{ ...step, by: 'reviewer' }], warnings: [], score: rating.score })
  // The actual retry caller provides no known places. Use a project suggestion on that route.
  const attempts = ['rule', 'lane', 'human', { rule: true }].flatMap(by => {
    const forged = { ...step, by, byRule: true, approved: true }
    const first = read([forged], rating.score, true)
    const retry = model.readRatings(encode([{ ...forged, at: 'project' }], rating.score, true), ['coverage'], false)
    const second = retry.scores.coverage
    assert.ok(second && !retry.why.length)
    assert.deepEqual(second, { ...rating, items: [{ ...control.items[0], at: 'project' }] })
    assert.deepEqual(first, control)
    return [{ claimed: by, route: 'initial', kept: first.items }, { claimed: by, route: 'follow-up', kept: second.items ?? [] }]
  })
  const kept = attempts.flatMap(a => a.kept)
  const falseLabels = kept.filter(item => item.by !== 'reviewer').length
  receipts.push({
    kind: 'runtime', label: 'Author claims', ref: 'src/model.ts:988,1058–1074,1085–1104',
    fact: `${kept.length} of ${attempts.length} suggestions survived with “${control.items[0]?.by}” as author. ${falseLabels} kept a false label, even when the AI claimed a built-in rule or a specialist wrote it.`,
    data: { control, attempts, falseLabels, retained: kept.length },
  })

  const missing = Object.keys(step).map(field => ({ name: `missing ${field}`, value: { ...step, [field]: undefined } }))
  const wrong = Object.entries({ at: 1, do: false, why: [], gain: '1', effort: {} })
    .map(([field, value]) => ({ name: `wrong type for ${field}`, value: { ...step, [field]: value } }))
  const bad = [...missing, ...wrong, { name: 'unknown effort', value: { ...step, effort: 'easy' } }, { name: 'empty entry', value: null }]
  const mixed = read([...bad.map(b => b.value), step])
  assert.deepEqual(mixed.items, control.items)
  assert.equal(mixed.warnings.length, bad.length)
  mixed.warnings.forEach((warning, i) => assert.ok(warning.includes(`items[${i}]`)))
  const effort = ['small', 'medium', 'large'].map(size => read([{ ...step, effort: size }]).items[0]?.effort)
  assert.deepEqual(effort, ['small', 'medium', 'large'])
  const absent = read(undefined)
  const malformedList = read(step)
  assert.deepEqual(malformedList, absent)
  assert.deepEqual(absent, { score: rating.score, items: [], warnings: [] })
  receipts.push({
    kind: 'runtime', label: 'A mixed reply', ref: 'src/model.ts:978–989,995',
    fact: `The reader flagged ${mixed.warnings.length} of ${bad.length} bad entries, including missing details, wrong types and “easy” effort. It kept ${mixed.items.length} good step and the ${mixed.score}/10. A single step sent instead of a list drew ${malformedList.warnings.length} warnings, just like no list.`,
    data: { bad, mixed, effort, absent, malformedList },
  })

  const edges = [
    ...['do', 'why'].flatMap(field => [200, 201].map(length => ({ name: `${field} ${length}`, value: { ...step, [field]: 'x'.repeat(length) }, score: 8, keep: length === 200 }))),
    { name: 'line break', value: { ...step, do: 'Test\nthis' }, score: 8, keep: false },
    { name: 'blank reason', value: { ...step, why: '  ' }, score: 8, keep: false },
    ...[0, 0.5, 1, 2, 3].map(gain => ({ name: `gain ${gain}`, value: { ...step, gain }, score: 8, keep: gain === 1 || gain === 2 })),
    { name: 'full score', value: step, score: 10, keep: false },
  ].map(({ name, value, score, keep }) => {
    const result = read([value], score)
    assert.deepEqual(result.items, keep ? [{ ...value, by: 'reviewer' }] : [], name)
    assert.equal(result.warnings.length, keep ? 0 : 1, name)
    return { name, value, result }
  })
  const accepted = edges.flatMap(e => e.result.items)
  const gains = edges.filter(e => e.name.startsWith('gain ')).flatMap(e => e.result.items.map(i => i.gain))
  receipts.push({
    kind: 'runtime', label: 'Edges of the promise', ref: 'src/model.ts:964–967,977–988',
    fact: `The reader kept ${accepted.length} of ${edges.length} proposals near the limits. Actions and reasons survived at 200 letters but not 201. At 8/10 only gains of ${gains.join(' or ')} passed; at 10/10 no step survived.`,
    data: { edges, gains },
  })

  // Synthetic coverage gap: the independent cap is genuine, the rule claim in the action is not.
  const claim = 'Required by rule: Test an empty answer.'
  const proposed = { ...step, by: 'rule', do: `  Required by ru\u200ble:  ${step.do} ` }
  const answer = model.readReviewAnswer(encode([proposed]), known)
  assert.ok(answer.needs && !answer.problems.length)
  const facts = { evidence: { [`${node.id}:proof`]: { criteria: ['coverage'], text: 'No test proves the reader.' } },
    unproven: [node.symbol], proven: 0, testsChanged: 1, monitoring: true, onlyModels: false, onlyUnread: false,
    high: [], undoNone: [], dataOrLoad: [], brokenModels: [], uncheckedModels: [] }
  const capped = needs.capNeeds(answer.needs, facts, head).scores.coverage
  assert.ok(capped && capped.capped)
  assert.equal(capped.capped.from, rating.score)
  assert.equal(capped.score, 3)
  assert.deepEqual(capped.items, [{ ...step, do: claim, by: 'reviewer' }])
  const [advice] = capped.items
  assert.ok(advice)
  receipts.push({
    kind: 'runtime', label: 'What reaches the score', ref: 'src/model.ts:113–118,964–967,988 · src/needs.ts:133–137,164–173,186–201',
    fact: `With a simulated test gap, Hobkin lowered coverage from ${capped.capped.from} to ${capped.score}. The author stayed “${advice.by}”, but the cleaned action still read “${advice.do}”`,
    data: { facts, proposed, before: answer.needs.scores.coverage, capped },
  })
  return receipts
}

const review: Take['review'] = ({ run, receipts }) => {
  // This interpretation is specific to the measured head and experiments, not a general approval rule.
  assert.equal(run.head, 'bfcb4068b7c6c3a8bfda742b4d13bc9dfdaa0992')
  assert.equal(run.diff, '6576ee7f54b42f9760448bed68bf5495605b629f6b2a315ef25b3eda9eaeb234')
  assert.deepEqual([run.ci, run.formal, run.local.failed, run.coverage.truncated], ['unknown', 0, 0, false])
  assert.deepEqual(receipts.map(r => r.label), ['Submitted tests', 'Who fills the fields', 'Author claims', 'A mixed reply', 'Edges of the promise', 'What reaches the score'])
  const followUp = run.map.find(n => n.symbol === 'readRatings')
  assert.ok(followUp)
  const reversals = run.local.runs.filter(r => r.kind === 'revert' && r.node === followUp.id)
  assert.ok(reversals.length && reversals.every(r => r.outcome === 'passed'))
  const claims = receipts[2]?.data
  assert.ok(claims && typeof claims === 'object' && 'attempts' in claims && Array.isArray(claims.attempts)
    && 'falseLabels' in claims && 'retained' in claims)
  assert.deepEqual([claims.attempts.length, claims.retained, claims.falseLabels], [8, 8, 0])
  return {
    title: 'Who owns this advice?',
    problem: 'A co-owner is deciding whether to ask for an empty-answer test. How can they tell a reviewer’s suggestion from a requirement set by Hobkin?',
    plan: [
      { check: 'Run the focused tests and undo each reader edit in isolation.', judge: 'Decide which promises the tests actually protect.' },
      { check: 'Trace each detail from the first answer and the follow-up to the score.', judge: 'Decide who should be allowed to name the author.' },
      { check: 'Try false labels, broken entries and a simulated coverage gap.', judge: 'Decide what to trust before adopting the advice as your own.' },
    ],
    scale: 'For 4 lines, trace every writer and reader. For 5,000+ lines, group by who can set the author, replay a false label through every distinct route, and name any route left unchecked.',
    measure: `${claims.falseLabels} of ${claims.attempts.length} false author labels survived. All ${claims.retained} usable suggestions did.`,
    verdict: 'Approve the reader with a test note',
    reason: 'Hobkin assigns the author. The words can still claim authority, so a future scorecard should put the source beside the advice and keep the score’s own reason separate.',
    comment: 'In each new test, mark one step that already survives as coming from a rule. Check that its action stays the same and its author reads “reviewer”. That would catch a future change that trusts the supplied name.',
    nodes: [
      { id: 'tests', label: 'Submitted tests', receipt: 0 },
      { id: 'reader', label: 'Shared advice reader', receipt: 1 },
      { id: 'author', label: 'Source label', receipt: 2 },
      { id: 'details', label: 'Proposed steps', receipt: 3 },
      { id: 'limits', label: 'Words and points', receipt: 4 },
      { id: 'score', label: 'Coverage decision', receipt: 5 },
    ],
    edges: [
      ['tests', 'reader', 'exercise'], ['reader', 'author', 'assigns'], ['reader', 'details', 'checks'],
      ['details', 'limits', 'must fit'], ['author', 'score', 'travels with'], ['limits', 'score', 'bound advice'],
    ],
    story: [
      { focus: 'tests', title: 'What could the tests catch?', body: 'Start with the checks the author added for a score and its suggested next steps.', judgment: 'I would rely on them for sorting and location mistakes, but look elsewhere for a mistaken author.' },
      { focus: 'reader', title: 'Who fills in the name?', body: 'Trace the suggestion from a full review and from a later answer about a missing rating.', judgment: 'I like this division. A reviewer can estimate the work, but Hobkin knows which source supplied it.' },
      { focus: 'author', title: 'What if the AI signs another name?', body: 'Start with a valid step. Try four claims on each route, using a reviewed part first and the whole project on follow-up.', judgment: 'The name is trustworthy in these examples. Keeping the useful action is better than discarding it over a claim the AI never needed to make.' },
      { focus: 'details', title: 'What happens to the good step?', body: 'Put one complete proposal among incomplete ones. Then send it alone instead of in a list.', judgment: 'One mistake need not cost the whole rating. But silence cannot tell a co-owner whether no advice was offered or the list was malformed.' },
      { focus: 'limits', title: 'How much can a step promise?', body: 'Vary the length of the instruction and the points on offer. Compare an eight with a perfect score.', judgment: 'These checks keep the arithmetic plausible. They cannot tell us whether writing this test really earns those points.' },
      { focus: 'score', title: 'Would you ask for the test as a requirement?', body: 'Now combine a suggestion about an empty answer with a simulated finding that no test proves the change.', judgment: 'I’d ask what the empty answer should do. Hobkin explains the lower score; it never chose this particular test. I would call it a suggestion.' },
    ],
    defense: [
      ['Why not accept a specialist’s name if it is on the list?', 'Knowing a role exists does not prove who spoke. Let the part that actually contacted the specialist attach the credit.'],
      ['Could we just remove the words “required by rule”?', 'The same claim can be rephrased. Show who proposed it, show what was measured, and let the co-owner decide whether to repeat it.'],
    ],
    checks: {
      tests: `The new tests check places and total points, not authorship. Undoing just the follow-up reader edit left all ${reversals.length} runs green. I would not assume both routes reject the same places.`,
      ci: 'No hosted results were supplied. If a local run times out, check the same tests on the exact revision under review. Without a completed result, mark them unknown.',
      formal: 'No TLA+ model check or TLAPS proof was supplied for this change. Test input and output pairs here; no new sequence of states needs proof.',
      design: 'Keep one reader for both answers. Copying every detail the AI sends would let it award itself a stronger title.',
      release: 'This runs when a review answer arrives, not on every screen update. Ship the optional advice at the next quiet restart after checking a score without it. Do not use it as a merge condition.',
      escape: 'Revert the reader change and restart to ignore suggestions on new reviews. That cannot rewrite saved reviews or retract advice someone already shared.',
      perf: 'Skip a standalone speed test: the reader considers only the first 100 entries per score. Measure large reviews if gathering all changed lines becomes slow; that work grows with the change.',
      scope: 'The small change reads optional steps. Keep automatic suggestions for measured gaps and the screen for turning advice into comments separate; this review proves neither.',
    },
  }
}

export default { probe, review } satisfies Take
