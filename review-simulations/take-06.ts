import assert from 'node:assert/strict'
import { parse } from '@babel/parser'
import type { Case, Receipt } from './case.ts'
import type { Analysis, Review, Take } from './run.ts'

function tests({ graph, source }: Case): Receipt {
  const test = 'test/to-ten.test.ts'
  const baseline = (graph.runs ?? []).filter(r => r.kind === 'baseline' && !r.node && r.tests.includes(`packages/change-review/${test}`))
  assert.ok(baseline.length && baseline.every(r => !r.not_run && r.exit_code === 0))
  const reader = graph.nodes.find(n => n.symbol === 'needScoreOf')
  assert.ok(reader)
  const isolated = (graph.runs ?? []).filter(r => r.node === reader.id && r.tests.length === 1 && r.tests.includes(`packages/change-review/${test}`))
  const replay = isolated.map(r => ({ step: r.kind, outcome: r.outcome }))
  assert.deepEqual(replay, [{ step: 'revert', outcome: 'failed' }, { step: 'baseline', outcome: 'passed' }])
  const text = source(test)
  const sizes = Array.from(text.matchAll(/items: (\[[^\]]+\])/g), ([, list]) => {
    assert.ok(list)
    const [statement] = parse(list, { plugins: ['typescript'] }).program.body
    assert.ok(statement?.type === 'ExpressionStatement' && statement.expression.type === 'ArrayExpression')
    const entries = statement.expression.elements
    assert.ok(entries.every(e => e?.type === 'CallExpression' || e?.type === 'ObjectExpression'))
    return entries.length
  })
  assert.equal(sizes.length, text.match(/^test\(/gm)?.length)
  assert.deepEqual(sizes, [4, 5])
  return { kind: 'runtime', label: 'New tests', ref: `packages/change-review/${test}:7–20`,
    fact: `The new tests offer ${sizes.join(' and ')} suggestions. The file passed locally, ${replay[0]?.outcome} when the score reader was rolled back, then ${replay[1]?.outcome} after restoration.`,
    data: { sizes, exits: baseline.map(r => r.exit_code), replay } }
}

function selection({ source }: Case): Receipt {
  const lines = source('src/model.ts').split('\n')
  // Only scan the score reader. Require the actual chain and the order, not just the two numbers.
  const start = lines.findIndex(line => line.startsWith('function needScoreOf('))
  const end = lines.indexOf('}', start)
  assert.ok(start >= 0 && end > start)
  const steps = [
    /let remaining = 10 - /,
    /raw\.items\.slice\(0, (\d+)\)\.flatMap\(/,
    /!locations\.has\(place\).*return \[\]/,
    /!action \|\| !why.*return \[\]/,
    /invalid effort.*return \[\]/,
    /invalid gain.*return \[\]/,
    /candidates\.sort\(\(a, b\) => b\.gain - a\.gain\)\.filter\(/,
    /if \(item\.gain > remaining\) return false/,
    /remaining -= item\.gain/,
    /}\)\.slice\(0, (\d+)\)/,
  ].map(pattern => {
    const hits = lines.slice(start, end).flatMap((text, index) => {
      const match = text.match(pattern)
      return match ? [{ line: start + index + 1, expression: match[0], limit: match[1] }] : []
    })
    const [hit] = hits
    assert.ok(hit && hits.length === 1)
    return hit
  })
  assert.ok(steps.every(({ line }, i) => line > (steps[i - 1]?.line ?? 0)))
  const limits = steps.flatMap(s => s.limit ? [Number(s.limit)] : [])
  assert.deepEqual(limits, [100, 5])
  return { kind: 'static', label: 'Selection order', ref: `packages/change-review/src/model.ts:${steps.at(0)?.line}–${steps.at(-1)?.line}`,
    fact: `For each score the reader takes the first ${limits[0]} entries, checks them, ranks valid ones by gain, skips any that no longer fit the missing points, then keeps up to ${limits[1]}.`, data: steps }
}

function reporting({ source }: Case): Receipt {
  const lines = source('src/model.ts').split('\n')
  const reader = lines.findIndex(s => s.startsWith('export function readReviewAnswer('))
  const promise = lines[reader - 2]?.match(/Everything dropped or cut is listed in `problems`, with why\./)?.[0]
  assert.ok(promise)
  const pipeline = source('src/pipeline.ts').split('\n')
  const call = pipeline.findIndex(s => s.includes('const answer = readReviewAnswer('))
  const report = pipeline.findIndex(s => s.includes('problems.push(...answer.problems.map(said))'))
  assert.ok(call >= 0 && report === call + 2)
  return { kind: 'static', label: 'Reporting rule', ref: `packages/change-review/src/model.ts:${reader - 1}; packages/change-review/src/pipeline.ts:${call + 1}–${report + 1}`,
    fact: `The full review collects the reader’s warnings. Its description says: “${promise.replaceAll('`', '')}”`,
    data: { promise, call: pipeline[call], report: pipeline[report] } }
}

function probe(input: Case): Receipt[] {
  const first = tests(input)
  const order = selection(input)
  const item = (action: string, gain = 1) => ({ at: 'project', do: action, why: 'Cover this case.', effort: 'small', gain })
  const marker = item('Check the full workflow.', 3)
  const ordinary = Array.from({ length: 100 }, (_, i) => item(`Check case ${i + 1}.`))
  const score = 2
  function read(items: typeof ordinary, target: string) {
    const text = JSON.stringify({ events: [], needs: { kind: 'bug-fix', scores: { coverage: { score, evidence: 'Partial tests.', items } } } })
    const full = input.model.readReviewAnswer(text, { nodes: [], units: [], claims: [] })
    const narrow = input.model.readRatings(text, ['coverage'], false)
    const result = full.needs?.scores.coverage
    assert.equal(result?.score, score)
    assert.deepEqual(result, narrow.scores.coverage)
    assert.deepEqual(full.problems.map(s => s.replace(/^needs\.scores\./, '').replace(/; dropped$/, '')), narrow.why)
    const kept = (result.items ?? []).map(i => ({ action: i.do, gain: i.gain }))
    assert.ok(kept.length <= 5 && kept.reduce((sum, i) => sum + i.gain, 0) <= 10 - score)
    return { length: items.length, score, position: items.findIndex(i => i.do === target) + 1,
      rank: kept.findIndex(i => i.action === target) + 1, kept, distinct: new Set(kept.map(i => i.action)).size,
      issues: full.problems.length, lastIssue: full.problems.at(-1) }
  }
  function place(prefix: typeof ordinary, position: number) {
    const list = [...prefix]
    list.splice(position - 1, 0, marker)
    const row = read(list, marker.do)
    assert.equal(row.position, position)
    return row
  }
  const short = [5, 6].map(n => place(ordinary.slice(0, 5), n))
  assert.ok(short.every(r => r.rank === 1 && r.kept.length === 5 && r.issues === 0))
  const tie = item('Check a different case.')
  const control = read([...ordinary.slice(0, 5), tie], tie.do)
  const repeated = read([...Array.from({ length: 5 }, () => item('Check case 1.')), tie], tie.do)
  assert.deepEqual([control.distinct, repeated.distinct, repeated.kept.length, repeated.rank, repeated.issues], [5, 1, 5, 0, 0])
  const long = [99, 100, 101].map(n => place(ordinary, n))
  assert.ok(long.every(r => r.kept.length === 5 && r.issues === 0))
  assert.deepEqual(long.map(r => r.rank), [1, 1, 0])
  const outside = ordinary.map(i => ({ ...i, at: 'missing' }))
  const inside = place(outside, 100)
  const beyond = place(outside, 101)
  assert.deepEqual([inside.rank, inside.kept.length, inside.issues, beyond.kept.length, beyond.issues], [1, 1, 99, 0, 100])
  assert.match(inside.lastIssue ?? '', /items\[98\]: location is not in the review/)
  assert.match(beyond.lastIssue ?? '', /items\[99\]: location is not in the review/)
  const ref = 'packages/change-review/src/model.ts:978–995,1068,1102'
  return [first, order,
    { kind: 'runtime', label: 'Six entries', ref, data: short,
      fact: `All six gains fit the eight missing points. The full review and follow-up readers ranked the three-point suggestion first in ${short.filter(r => r.rank === 1).length} of ${short.length} placements (${short.map(r => r.position).join(' and ')}), keeping ${short[0]?.kept.length} entries each time.` },
    { kind: 'runtime', label: 'Equal gains', ref, data: { control, repeated },
      fact: `With six one-point entries, repeating the first action five times cut distinct actions kept from ${control.distinct} to ${repeated.distinct}. The different sixth action appeared ${repeated.kept.filter(i => i.action === tie.do).length} times.` },
    { kind: 'runtime', label: 'Long list', ref, data: long,
      fact: `In the same ${long[0]?.length}-entry list the three-point suggestion came first from positions ${long.filter(r => r.rank === 1).map(r => r.position).join(' and ')}. Both readers left it out from position ${long.filter(r => !r.rank).map(r => r.position).join(', ')} with ${long.at(-1)?.issues} warnings.` },
    { kind: 'runtime', label: 'Unknown places', ref, data: { inside, beyond },
      fact: `Moving the only valid entry from ${inside.position} to ${beyond.position} left ${beyond.kept.length} suggestions instead of ${inside.kept.length}. Both lists had ${inside.length - 1} unknown places. The reader reported ${inside.issues} then ${beyond.issues} of them.` },
    reporting(input),
  ]
}

function review({ run, receipts }: Analysis): Review {
  assert.equal(run.head, 'bfcb4068b7c6c3a8bfda742b4d13bc9dfdaa0992')
  assert.deepEqual([run.local.failed, run.ci, run.formal], [0, 'unknown', 0])
  assert.deepEqual(receipts.map(r => r.label), ['New tests', 'Selection order', 'Six entries', 'Equal gains', 'Long list', 'Unknown places', 'Reporting rule'])
  const placements = receipts[4]?.data
  assert.ok(Array.isArray(placements))
  const ranks = placements.map((p: unknown) => {
    assert.ok(p && typeof p === 'object' && 'rank' in p)
    return p.rank
  })
  assert.deepEqual(ranks, [1, 1, 0])
  return {
    title: 'Does the sixth suggestion matter?',
    problem: 'A review can keep five ways to improve a score. When more arrive, how much of the answer should count toward that shortlist?',
    plan: [
      { check: 'Run the new examples, undo the score change and restore it.', judge: 'Decide which promises the tests protect.' },
      { check: 'Trace how an answer becomes a shortlist and where warnings go.', judge: 'Decide what a reader can infer from an omission.' },
      { check: 'Move one valuable suggestion and vary the entries around it.', judge: 'Choose whether to change the limit, the explanation or neither.' },
    ],
    scale: 'For four changed lines, follow both readers and test either side of each limit. For 5,000+ lines, group readers by shared selection rule, run those pairs per rule and flag any untested entry points.',
    measure: `The highest gain ranked first in ${ranks.filter(r => r === 1).length} of ${ranks.length} long-list placements. Both readers agreed.`,
    verdict: 'Request one small change',
    reason: 'The first 100 entries are a defensible limit. Leaving the rest unmentioned conflicts with the full review’s promise to explain cuts.',
    comment: 'Please keep the limit and tell the full review how many entries went unchecked per score. I’d approve this part with a test showing no such notice at 100 entries and one skipped entry at 101, with the same shortlist.',
    nodes: [
      { id: 'tests', label: 'New examples', receipt: 0 },
      { id: 'order', label: 'How selection works', receipt: 1 },
      { id: 'short', label: 'Fifth or sixth', receipt: 2 },
      { id: 'ties', label: 'Repeated actions', receipt: 3 },
      { id: 'long', label: 'Positions 99 to 101', receipt: 4 },
      { id: 'places', label: 'One usable entry', receipt: 5 },
      { id: 'report', label: 'What gets reported', receipt: 6 },
    ],
    edges: [
      ['tests', 'order', 'exercise'], ['order', 'short', 'short answers'], ['short', 'ties', 'tie the gains'],
      ['order', 'long', 'long answers'], ['long', 'places', 'vary the places'],
      ['order', 'report', 'check warnings'], ['report', 'places', 'compare omissions'],
    ],
    story: [
      { focus: 'tests', title: 'How far do the new tests go?',
        body: 'The author added examples for ranking and for places named in a review. Consider what it would take to test the five-item limit.',
        judgment: 'The tests notice the reader change, but neither can catch a broken five-item limit.' },
      { focus: 'order', title: 'When does a suggestion compete for a place?',
        body: 'Picture a long answer with a mix of useful steps and mistakes. Decide when to check each step and when to count it.',
        judgment: 'There are two different limits. A bad entry takes up a place in the first hundred, not in the final five.' },
      { focus: 'short', title: 'Can the sixth idea lead the list?',
        body: 'A score of two has room to gain eight points. Move a three-point idea past five one-point ideas.',
        judgment: 'Yes. Moving it past fifth place costs nothing here. The list length, not the points available, excludes a smaller step.' },
      { focus: 'ties', title: 'How many different actions would you get?',
        body: 'Give six actions equal gains. Try six different ones, then make the first five identical.',
        judgment: 'Five slots can buy just one idea. That is a usefulness concern, not a promise that every action must be unique.' },
      { focus: 'long', title: 'What changes at the end of a long answer?',
        body: 'Move the same three-point action through the last three places in a list of 101. Every other action offers one point.',
        judgment: 'The best gain wins only among entries considered. The last version gives no sign that the search stopped early.' },
      { focus: 'places', title: 'What would an empty list tell you?',
        body: 'Only one suggestion names a known place. Swap the last two entries and predict both the list and the warnings.',
        judgment: 'An empty list need not mean there was no usable idea. Report the unchecked count so the author knows when to send a shorter answer.' },
    ],
    defense: [
      ['Why not just take the first five?', 'That loses the three-point sixth idea even though it fits. Choosing after ranking preserves it.'],
      ['Why not keep looking until five valid ideas turn up?', 'A list of mistakes could require checking every entry. A notice makes the trade-off visible without changing how much gets checked.'],
    ],
    checks: {
      tests: `${run.local.passed} local baseline runs passed across ${run.local.files.length} files. The new tests cover ranking and locations, not overflow. Keep a 100 versus 101 example.`,
      ci: 'No hosted results were supplied. On timeout, rerun the focused tests on this exact revision and check hosted results for that same revision before claiming a pass.',
      formal: 'No TLA+ or TLAPS result was recorded. This rule selects from one answer without coordinating tasks over time. Prefer boundary tests.',
      design: 'Keep one rule for full and follow-up answers. Checking every entry could recover later gains but removes the fixed limit on validation work.',
      release: 'This runs when reading review answers, not on each app interaction. Check a long answer before release; the shortlist is advice, not a merge gate.',
      escape: 'Revert the reader change to ignore suggestions on new reviews. That loses good suggestions too and cannot repair saved answers.',
      perf: 'No speed claim or benchmark needed for the notice. The limit bounds checks and sorting, not reading the whole answer. Measure long answers before raising it.',
      scope: 'Keep the optional suggestions, reader and tests together. Decide separately whether to combine repeats or change how suggestions appear.',
    },
  }
}

export default { probe, review } satisfies Take
