import assert from 'node:assert/strict'
import type { Case, Receipt } from './case.ts'
import type { Analysis, Review, Take } from './run.ts'

const total = (points: number[]) => points.reduce((sum, n) => sum + n, 0)

// Only for triples of decimal digits. Enumerate all subsets, not a simulation of the reader's loop.
// Lexicographic priority is one interpretation of largest-first. Best sum is a separate objective.
function alternatives(room: number, gains: number[]) {
  assert.equal(gains.length, 3)
  const possible: number[][] = []
  for (let mask = 0; mask < 8; mask++) {
    const group = gains.filter((_, i) => mask & (1 << i))
    if (group.some(g => g < 1) || total(group) > room) continue
    possible.push(group.sort((a, b) => b - a))
  }
  const priority = possible.reduce((a, b) => a.join('') > b.join('') ? a : b)
  const fullest = possible.reduce((a, b) => total(a) > total(b) ? a : b)
  return { priority, fullest }
}

function policy({ source }: Case): Receipt {
  const spec = '_specs/088-review-lanes-and-path-to-ten/spec.md'
  const draft = source(`../../${spec}`).split('\n')
  const model = source('src/model.ts').split('\n')
  const rule = draft.slice(33, 41).join('\n')
  assert.match(rule, /at most five items, the largest gain first/)
  assert.match(rule, /whole points it adds, from 1 to what the score lost/)
  assert.match(rule, /at most what it lost\. Items that explain less say so/)
  assert.match(rule, /A score of 10 has none/)
  assert.match(draft[102] ?? '', /A1\..*items that explain less say how many points they explain/)
  const reader = model.slice(970, 996).join('\n')
  const bounds = reader.match(/remaining = (\d+) - .*?raw\.items\.slice\(0, (\d+)\).*?b\.gain - a\.gain.*?item\.gain > remaining.*?remaining -= item\.gain.*?slice\(0, (\d+)\)/s)
  assert.ok(bounds)
  const [, ceiling, inspected, kept] = bounds
  const calls = model.flatMap((line, i) => line.includes('const kept = needScoreOf(') ? [i + 1] : [])
  assert.deepEqual(calls, [1017, 1068])
  return {
    kind: 'static', label: 'Budget rule', ref: `${spec}:34–41,103 · packages/change-review/src/model.ts:977–994,${calls.join(',')}`,
    fact: `The draft allows a partial explanation if it says how much it covers. Both readers share a rule: inspect the first ${inspected} offers, take the largest that fit the gap to ${ceiling}, and keep up to ${kept}.`,
    data: { rule, acceptance: draft[102], calls, ceiling, inspected, kept },
  }
}

function probe(input: Case): Receipt[] {
  const { model, graph } = input
  const test = 'packages/change-review/test/to-ten.test.ts'
  const line = input.source('test/to-ten.test.ts').split('\n')[8]
  assert.match(line ?? '', /map\(\(\{ gain \}\) => gain\), \[3, 1\]/)
  const id = graph.nodes.find(n => n.symbol === 'needScoreOf')?.id
  assert.ok(id)
  const checks = (graph.runs ?? []).filter(r => (!r.node || r.node === id) && r.tests.length === 1 && r.tests[0] === test)
    .map(r => ({ kind: r.kind, node: r.node, result: r.outcome }))
  assert.deepEqual(checks.map(r => r.result), ['passed', 'failed', 'passed'])
  assert.equal(checks[1]?.kind, 'revert')
  const answer = (score: number, gains: number[]) => JSON.stringify({ events: [], needs: { kind: 'bug-fix', scores: {
    safety: { score, evidence: 'Risk reviewed.', facts: ['n1:risk'], items: gains.map((gain, i) => ({
      at: 'n1', do: `Check case ${i + 1}.`, why: 'Detect a regression.', gain, effort: 'small',
    })) },
  } } })
  const known = { nodes: [{ id: 'n1' }], units: [], claims: [] }
  const places = new Set(['n1'])
  const read = (score: number, gains: number[]) => {
    const text = answer(score, gains)
    const full = model.readReviewAnswer(text, known)
    const narrow = model.readRatings(text, ['safety'], false, places)
    const result = full.needs?.scores.safety
    assert.ok(result && result.score === score)
    assert.deepEqual(narrow.scores.safety, result)
    const items = result.items ?? []
    const points = items.map(i => i.gain)
    assert.ok(points.length <= 5 && total(points) <= 10 - score)
    assert.ok(points.every((p, i) => Number.isInteger(p) && p >= 1 && p <= (points[i - 1] ?? 9)))
    return { points, actions: items.map(i => i.do), problems: full.problems }
  }
  const control = read(6, [1, 3, 2])
  assert.deepEqual(control.points, [3, 1])
  const tests: Receipt = {
    kind: 'runtime', label: 'Existing test', ref: `${test}:7–10 · ${id} revert and confirmation`,
    fact: `The new tests ${checks[0]?.result}, ${checks[1]?.result} when we undid the shared reader change, then ${checks[2]?.result} on restoration. At 6/10, both readers kept ${control.points.join(' and ')} from gains of 1, 3 and 2.`,
    data: { line, checks, control },
  }
  const rule = policy(input)
  const counts = { cases: 0, priorityMatches: 0, betterSum: 0, exact: 0, zeroOffered: 0, fullScore: 0, overflow: 0 }
  for (let score = 1; score <= 10; score++) {
    for (let code = 0; code < 1000; code++) {
      const offers = [...String(code).padStart(3, '0')].map(Number)
      const { points } = read(score, offers)
      const room = 10 - score
      const { priority, fullest } = alternatives(room, offers)
      counts.cases++
      if (priority.join() === points.join()) counts.priorityMatches++
      if (total(fullest) > total(points)) counts.betterSum++
      if (room > 0 && total(points) === room) counts.exact++
      if (offers.includes(0)) counts.zeroOffered++
      if (room === 0) counts.fullScore++
      if (total(offers) > room) counts.overflow++
    }
  }
  const allocation = 'packages/change-review/src/model.ts:987–995'
  const sweep: Receipt = {
    kind: 'runtime', label: 'All ordered triples', ref: allocation,
    fact: `Across ${counts.cases.toLocaleString('en-US')} cases, both readers agreed and stayed within budget. ${counts.priorityMatches.toLocaleString('en-US')} matched largest-first selection. A different subset explained more in ${counts.betterSum}.`,
    data: counts,
  }
  const offers = [3, 2, 2]
  const choice = read(6, offers)
  const { fullest } = alternatives(4, offers)
  const changed = read(6, [3, 2, 1])
  const trade: Receipt = {
    kind: 'runtime', label: 'Four points short', ref: allocation,
    fact: `At 6/10, offers of ${offers.join(', ')} yielded ${total(choice.points)} of 4. Choosing ${fullest.join(' plus ')} could cover ${total(fullest)}. Replace one 2 with a 1 and the reader keeps ${changed.points.join(' plus ')}.`,
    data: { offers, choice, fullest, changed },
  }
  const tied = read(1, [1, 1, 1, 1, 1, 1])
  const move = (position: number) => read(1, Array.from({ length: 101 }, (_, i) => i + 1 === position ? 9 : 1))
  const inside = move(100)
  const outside = move(101)
  const notice = input.source('src/model.ts').split('\n')[1082]
  assert.match(notice ?? '', /Everything dropped or cut is listed/)
  const cutoff: Receipt = {
    kind: 'runtime', label: 'Six ties and a long list', ref: 'packages/change-review/src/model.ts:978–994,1083',
    fact: `At 1/10, the first ${tied.actions.length} of six tied suggestions survived. Moving a nine-point fix from place 100 to 101 among one-point fixes cut the total from ${total(inside.points)} to ${total(outside.points)}. The full reader promises to flag cuts but reported ${outside.problems.length} problems.`,
    data: { tied, inside, outside, notice },
  }
  assert.deepEqual(tied.actions, Array.from({ length: 5 }, (_, i) => `Check case ${i + 1}.`))
  assert.equal(outside.problems.length, 0, 'Reassess the cutoff finding if the reader now reports it')
  const initial = model.readReviewAnswer(answer(8, [3, 2]), known).needs
  assert.ok(initial)
  const limit = (high: string[]) => input.needs.capNeeds(initial, {
    high, unproven: [], proven: 1, testsChanged: 1, undoNone: [], dataOrLoad: [], monitoring: true,
    onlyModels: false, onlyUnread: false, brokenModels: [], uncheckedModels: [],
    evidence: { 'n1:risk': { criteria: ['safety'], text: 'Measured risk.', highRisk: high.length > 0 } },
  }, input.head).scores.safety
  const ordinary = limit([])
  const capped = limit(['n1'])
  assert.ok(ordinary && capped && capped.capped?.from === ordinary.score)
  const used = total((capped.items ?? []).map(i => i.gain))
  const caps: Receipt = {
    kind: 'runtime', label: 'Measured safety limit', ref: 'packages/change-review/src/needs.ts:146,164–172,198',
    fact: `With offers of 3 and 2, marking one part high risk lowered safety from ${ordinary.score} to ${capped.score}. The surviving advice explains ${used} of the final ${10 - capped.score} missing points.`,
    data: { ordinary, capped, used },
  }
  return [tests, rule, sweep, trade, caps, cutoff]
}

function review({ run, receipts }: Analysis): Review {
  // This interpretation is for this exact head and these outcomes, not a template for future changes.
  assert.equal(run.head, 'bfcb4068b7c6c3a8bfda742b4d13bc9dfdaa0992')
  assert.deepEqual([run.local.failed, run.ci, run.formal], [0, 'unknown', 0])
  const [tests, rule, sweep, choice, caps, cutoff] = receipts
  assert.partialDeepStrictEqual(tests?.data, { control: { points: [3, 1] } })
  assert.partialDeepStrictEqual(rule?.data, { inspected: '100', kept: '5', ceiling: '10' })
  const grid = sweep?.data
  assert.ok(grid && typeof grid === 'object' && 'cases' in grid && 'betterSum' in grid)
  assert.partialDeepStrictEqual(grid, { cases: 10000, priorityMatches: 10000, betterSum: 123, exact: 3289, fullScore: 1000, zeroOffered: 2710, overflow: 9285 })
  assert.partialDeepStrictEqual(choice?.data, { choice: { points: [3] }, fullest: [2, 2], changed: { points: [3, 1] } })
  assert.partialDeepStrictEqual(caps?.data, { ordinary: { score: 8 }, capped: { score: 5 }, used: 2 })
  assert.partialDeepStrictEqual(cutoff?.data, { inside: { points: [9] }, outside: { points: [1, 1, 1, 1, 1], problems: [] } })
  const narrow = run.map.find(n => n.symbol === 'readRatings')
  assert.ok(narrow && run.local.runs.some(r => r.node === narrow.id && r.kind === 'revert' && r.outcome === 'passed' && r.tests.some(t => t.endsWith('/to-ten.test.ts'))))
  return {
    title: 'Where did the points go?',
    problem: 'A review score can come with several suggested fixes. When their estimated gains compete for the same missing points, which fixes should the author see?',
    plan: [
      { check: 'Run the new examples, undo one reader change at a time and rerun.', judge: 'Decide which behavior the tests would catch us losing.' },
      { check: 'Compare the draft with both ways of reading ratings. Try every subset of three suggestions.', judge: 'Decide whether the biggest fix or the biggest total matters.' },
      { check: 'Lower a score after selection and move one fix across the input limit.', judge: 'Decide which gaps need explaining before approval.' },
    ],
    scale: 'For 4 lines, trace every affected caller. At 5,000+ lines, group by scoring rule, run one full sweep per distinct rule and check both sides of every limit.',
    measure: `${grid.betterSum} of ${Number(grid.cases).toLocaleString('en-US')} combinations had a fuller alternative. No overspend. Each combination ran through both readers.`,
    verdict: 'Request one cutoff warning',
    reason: 'The point limit holds. The draft allows partial totals, but the full reader promises to report cuts. An invisible cutoff can hide the strongest fix.',
    comment: 'Please keep the 100-item limit but report once per shortened score how many suggestions were skipped. Add a paired test: no warning for 100, one warning for 101 with the nine-point fix last. That would resolve my concern.',
    nodes: [
      { id: 'test', label: 'Existing example', receipt: 0 }, { id: 'rule', label: 'What the draft asks', receipt: 1 },
      { id: 'grid', label: 'Three competing fixes', receipt: 2 }, { id: 'choice', label: 'A four-point budget', receipt: 3 },
      { id: 'cap', label: 'A later safety limit', receipt: 4 }, { id: 'limit', label: 'The last suggestion', receipt: 5 },
    ],
    edges: [['test', 'rule', 'checks'], ['rule', 'grid', 'try all orders'], ['grid', 'choice', 'zoom in'], ['rule', 'cap', 'lower score'], ['rule', 'limit', 'extend list']],
    story: [
      { focus: 'test', title: 'Which fixes would you keep at six out of ten?',
        body: 'Three fixes offer one, three and two points, in that order. Try picking a list before looking at the test.',
        judgment: 'The test catches loss of the shared rule. Here, leading with the biggest fix and filling the gap give the same answer.' },
      { focus: 'rule', title: 'Does a path to ten have to reach ten?',
        body: 'Compare what the draft asks the product to show with what the author built for full reviews and ratings-only replies.',
        judgment: 'Largest first describes order. It does not require the highest possible total. Taking the biggest fitting fix first is a reasonable choice, not the only one.' },
      { focus: 'grid', title: 'How often would a different choice matter?',
        body: 'Try every score from 1 to 10 and every ordered trio of gains from 0 to 9. Compare all eight possible selections, including none.',
        judgment: 'I trust the budget on this grid, including invalid zeros and perfect scores. The count measures possible inputs, not how often authors see them.' },
      { focus: 'choice', title: 'Would you trade one big fix for two smaller ones?',
        body: 'Four points are missing. One fix is worth three. Two others are worth two each. Which work should lead the review?',
        judgment: 'I would keep the three-point fix visible and label the advice “Explains 3 of 4 points.” Maximizing the total would hide it.' },
      { focus: 'cap', title: 'Which score should the explanation use?',
        body: 'The reviewer gives safety an eight. Two fixes offer three and two points. Now mark one part high risk.',
        judgment: 'The original budget excluded the three. Lowering the score later does not bring it back. Count against the final score and explain what lifts its limit.' },
      { focus: 'limit', title: 'What changes if the best fix comes last?',
        body: 'Start with six equal suggestions. Then try a much longer list and swap the last two places without changing any gains.',
        judgment: 'Keeping the earliest ties is predictable. Silently ignoring a stronger fix is different: the author cannot tell the list was shortened.' },
    ],
    defense: [
      ['Why not ask for the biggest total?', 'It changes which work gets recommended. Two smaller fixes could replace the most valuable one. Agree on that product choice before changing selection.'],
      ['Do five suggestions mean five points?', 'No. Five limits the number of fixes. The score sets a separate limit on their combined gains. A single fix can explain nine points.'],
    ],
    checks: {
      tests: `${run.local.passed} local test runs passed across ${run.local.files.length} files before edits. The new tests still passed without the ratings-only change. We gave both readers the same known location; this does not prove retries supply it.`,
      ci: `No hosted results supplied. On timeout rerun the focused tests at ${run.head.slice(0, 12)} or verify matching hosted results for that exact revision. Otherwise leave it unverified.`,
      formal: 'No TLA+ check or TLAPS proof ran here. The existing safety model covers the score limit, not suggestion choice. For this single calculation, keep the exhaustive small comparison.',
      design: 'Keep selection shared by both readers. A search for the fullest combination belongs in a separate policy change, not in the score display.',
      release: 'This runs when reading review replies, not on every screen update. Ship at a quiet host restart after the warning test. The advice adds no merge requirement.',
      escape: 'Revert the reader change and restart to stop retaining new suggestions. That cannot recover skipped advice from an earlier review; request a fresh review.',
      perf: 'Skip a sorting benchmark while each score examines at most 100 suggestions. If that limit changes, measure time and memory for long replies, including location lookup.',
      scope: 'Keep the reader, optional score details and tests together. This is only the first piece: separate follow-ups should supply measured fixes, retry missing advice and show partial totals.',
    },
  }
}

export default { probe, review } satisfies Take
