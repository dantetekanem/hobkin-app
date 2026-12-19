import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import type { Case, Receipt } from './case.ts'
import type { Analysis, Review, Take } from './run.ts'

function probe({ model, source, graph }: Case): Receipt[] {
  const testPath = 'packages/change-review/test/to-ten.test.ts'
  const tests = source('test/to-ten.test.ts')
  const baseline = (graph.runs ?? []).filter(r => r.kind === 'baseline' && !r.node && r.tests.includes(testPath))
    .map(r => ({ files: r.tests, exit: r.exit_code, skipped: Boolean(r.not_run) }))
  assert.ok(baseline.length && baseline.every(r => r.exit === 0 && !r.skipped))
  const categories = source('src/types.ts').match(/export const NEED_CRITERIA = \[(.*?)\] as const/)?.[1]?.match(/\w+/g) ?? []
  assert.deepEqual(categories, ['coverage', 'proof', 'safety', 'visibility', 'rollback'])
  const tested = categories.filter(key => tests.includes(`${key}: { score:`))
  const examples = [...tests.matchAll(/^test\('([^']+)'/gm)].map(m => m[1])
  const reader = source('src/model.ts').split('\n')
  function line(fragment: string) {
    const hits = reader.flatMap((text, i) => text.includes(fragment) ? [i + 1] : [])
    const [n] = hits
    assert.ok(n && hits.length === 1, fragment)
    return n
  }
  const start = line('function needScoreOf(')
  const budget = line('let remaining = 10 - (raw.score')
  const prefix = line('raw.items.slice(0,')
  const check = line("place !== 'project' && !locations.has(place)")
  const sort = line('candidates.sort((a, b) => b.gain - a.gain)')
  const end = line('return { score: raw.score as number, evidence,')
  assert.ok(start < budget && budget < prefix && prefix < check && check < sort && sort < end)
  const limit = Number(reader[prefix - 1]?.match(/raw\.items\.slice\(0, (\d+)\)/)?.[1])
  const cap = Number(reader.slice(sort - 1, end).join('\n').match(/\.slice\(0, (\d+)\)/)?.[1])
  assert.deepEqual([limit, cap], [100, 5])
  const loop = line('for (const criterion of NEED_CRITERIA)')
  const perScore = line('needScoreOf(raw[criterion], `needs.scores.')
  assert.equal(perScore, loop + 2)
  const ref = (n: number) => `packages/change-review/src/model.ts:${n}`

  const known = { nodes: [{ id: 'n1', path: 'src/total.ts', changed_lines: [12] }], units: [], claims: [] }
  const places = [
    { at: 'n1', inside: true }, { at: 'src/total.ts:12', inside: true }, { at: 'project', inside: true },
    { at: 'src/total.ts:13', inside: false }, { at: 'n9', inside: false },
  ]
  const point = { at: 'project', do: 'Add a test.', why: 'Catch a regression.', gain: 1, effort: 'small' }
  const variants = [
    { item: point, valid: true }, { item: { ...point, gain: 2 }, valid: true },
    { item: { ...point, why: '' }, valid: false }, { item: { ...point, gain: 1.5 }, valid: false },
  ]
  const scores = Array.from({ length: 10 }, (_, i) => i + 1)
  const steady = Object.fromEntries(categories.map((key, i) => [key, {
    score: 4 + i, evidence: `Check ${key}.`, facts: ['n1'], items: [{ ...point, do: `Check ${key}.` }],
  }]))
  const read = (ratings: object) => model.readReviewAnswer(JSON.stringify({ events: [], needs: { kind: 'feature', scores: ratings } }), known)
  const control = read(steady)
  assert.deepEqual(control.problems, [])
  assert.ok(control.needs)
  const held = control.needs.scores
  for (const key of categories) assert.equal(held[key]?.items?.[0]?.do, `Check ${key}.`)
  let comparisons = 0, changed = 0, calls = 0
  function trial(key: string, score: number, items: (typeof point)[]) {
    const evidence = `Measured ${key}.`
    const result = read({ ...steady, [key]: { score, evidence, items } })
    const target = result.needs?.scores[key]
    assert.ok(target && target.score === score && target.evidence === evidence)
    calls++
    for (const other of categories) {
      if (key === other) continue
      comparisons++
      if (!isDeepStrictEqual(result.needs?.scores[other], held[other])) changed++
    }
    const kept = target.items ?? []
    assert.ok(kept.length <= cap && kept.reduce((total, item) => total + item.gain, score) <= 10)
    return { kept, problems: result.problems }
  }

  // Use one suggestion first: no competition for a place or for points.
  const singles = { total: 0, accepted: 0, rejected: 0, mismatches: 0 }
  for (const key of categories) for (const score of scores) for (const { at, inside } of places) for (const { item, valid } of variants) {
    const sent = { ...item, at }
    const { kept, problems } = trial(key, score, [sent])
    const eligible = inside && valid && item.gain + score <= 10
    singles.total++
    if (kept.length) singles.accepted++
    else singles.rejected++
    if (eligible ? !isDeepStrictEqual(kept, [{ ...sent, by: 'reviewer' }]) || problems.length !== 0
      : kept.length !== 0 || !problems.some(p => p.includes(`${key}.items[0]`))) singles.mismatches++
  }
  assert.ok(singles.accepted && singles.rejected)

  // Same bag of suggestions. Swap the only two-point change with the last one-point change.
  const fillers = Array.from({ length: limit }, (_, i) => ({ ...point, do: `Check case ${i + 1}.` }))
  const best = { pairs: 0, wonBefore: 0, silentLoss: 0 }
  const outside = { pairs: 0, namedBefore: 0, silentAfter: 0 }
  type Sample = { key: string; score: number; sent: typeof point; before: ReturnType<typeof trial>; after: ReturnType<typeof trial> }
  let bestExample: Sample | undefined, outsideExample: Sample | undefined
  for (const key of categories) for (const score of scores) for (const { at, inside } of places) {
    const sent = { ...point, at, gain: 2, do: 'Test the upper bound.' }
    if (score + sent.gain > 10) continue
    const before = trial(key, score, fillers.toSpliced(limit - 1, 0, sent))
    const after = trial(key, score, [...fillers, sent])
    const sample = { key, score, sent, before, after }
    const first = before.kept[0]
    const silent = after.problems.length === 0 && !after.kept.some(i => i.do === sent.do)
    if (inside) {
      best.pairs++
      assert.ok(first?.do === sent.do && first.gain === sent.gain && !before.problems.length)
      best.wonBefore++
      if (silent) { best.silentLoss++; bestExample = sample }
    } else {
      outside.pairs++
      assert.ok(before.problems.some(p => p.includes(`${key}.items[${limit - 1}]: location`)))
      outside.namedBefore++
      if (silent) { outside.silentAfter++; outsideExample = sample }
    }
  }
  assert.equal(calls, singles.total + 2 * (best.pairs + outside.pairs))
  assert.equal(comparisons, calls * (categories.length - 1))
  return [
    { kind: 'runtime', label: 'Author’s tests', ref: `${testPath}:7`, data: { baseline, examples, tested },
      fact: `The new tests passed in ${baseline.length} local runs. The ${examples.length} examples use ${tested.join(', ')}: ${tested.length} of ${categories.length} ratings.` },
    { kind: 'static', label: 'Selection rules', ref: `${ref(budget)}–${perScore}`, data: { categories, budget, prefix, check, sort, loop, perScore, limit, cap },
      fact: `Each rating can earn back only its own missing points. The reader takes the first ${limit} suggestions, checks their locations, ranks by gain and keeps up to ${cap} that fit.` },
    { kind: 'runtime', label: 'One suggestion', ref: ref(check), data: { ...singles, categories, scores, variants, places },
      fact: `Across ${categories.length} ratings, ${scores.length} scores, ${variants.length} kinds of suggestion and ${places.length} locations, the reader kept ${singles.accepted} and rejected ${singles.rejected}. Decisions and warnings matched expectations in ${singles.total - singles.mismatches} of ${singles.total} cases.` },
    { kind: 'runtime', label: 'Other ratings', ref: ref(perScore), data: { calls, comparisons, changed, held },
      fact: `Across ${calls} generated answers, ${changed} of ${comparisons} comparisons found a change in another rating’s number, evidence or suggestions.` },
    { kind: 'runtime', label: 'Highest gain', ref: ref(sort), data: { ...best, sample: bestExample },
      fact: `At position ${limit}, the only two-point suggestion ranked first in ${best.wonBefore} of ${best.pairs} pairs. At ${limit + 1} it disappeared with no warning in ${best.silentLoss} of ${best.pairs}.` },
    { kind: 'runtime', label: 'Unknown location', ref: ref(prefix), data: { ...outside, sample: outsideExample },
      fact: `For an unchanged line or an unknown part, the reader warned in ${outside.namedBefore} of ${outside.pairs} reviews at position ${limit}. At ${limit + 1} it skipped the suggestion without warning in ${outside.silentAfter} of ${outside.pairs}.` },
  ]
}

function review({ run, receipts }: Analysis): Review {
  // Replay this judgment only for the observed reader, outcomes and local evidence.
  assert.equal(run.diff, '6576ee7f54b42f9760448bed68bf5495605b629f6b2a315ef25b3eda9eaeb234')
  assert.deepEqual([run.local.files.length, run.local.failed, run.ci, run.formal], [4, 0, 'unknown', 0])
  const observed = [
    { tested: ['coverage'] }, { limit: 100, cap: 5 },
    { total: 1000, accepted: 255, rejected: 745, mismatches: 0 },
    { calls: 1400, comparisons: 5600, changed: 0 },
    { pairs: 120, wonBefore: 120, silentLoss: 120 }, { pairs: 80, namedBefore: 80, silentAfter: 80 },
  ]
  assert.equal(receipts.length, observed.length)
  observed.forEach((expected, i) => {
    const data = receipts[i]?.data
    assert.ok(data && typeof data === 'object')
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(Reflect.get(data, key), value)
  })
  return {
    title: 'Which advice belongs on a scorecard?',
    problem: 'A reviewer sends scores and suggested fixes. Can we trust each shortlist to reflect the strongest eligible advice for that rating?',
    plan: [
      { check: 'Run the new examples and trace how each shortlist is made.', judge: 'Decide what the passing examples actually cover.' },
      { check: 'Change one rating at a time and compare the other four with a fixed answer.', judge: 'Decide whether to trust the ratings independently.' },
      { check: 'Swap the last two suggestions in a long list and compare both advice and warnings.', judge: 'Choose what a review must disclose about the suggestions it considered.' },
    ],
    scale: 'For 4 changed lines, test the affected rule on both sides of its limit. For 5,000+, group changes by independent reader, run the same matrix once per changed rule and list untested readers.',
    measure: '0 changes in 5,600 comparisons of other ratings. Moving one suggestion back one place silently removed 120 of 120 winners and 80 of 80 location warnings.',
    verdict: 'Request a visible limit',
    reason: 'The numbers held up. The advice can look complete even when the reader never considered the strongest fix. The experiment tests possibility, not frequency.',
    comment: 'Please keep the work bounded but report, per rating, how many suggestions went unchecked. Define “largest first” over the checked set. I’d approve that scope with tests moving a two-point fix and an unknown location from slot 100 to 101, plus no cutoff notice at exactly 100.',
    nodes: receipts.map(({ label }, receipt) => ({ id: `n${receipt}`, label, receipt })),
    edges: [
      ['n0', 'n1', 'trace'], ['n1', 'n2', 'one at a time'], ['n2', 'n3', 'compare neighbors'],
      ['n2', 'n4', 'known place'], ['n2', 'n5', 'unknown place'],
    ],
    story: [
      { focus: 'n0', title: 'How far would you trust the new tests?', body: 'The review rates test coverage, proof, safety, monitoring and rollback. Predict how many get their own example of a suggested fix.', judgment: 'I trust the examples for ordering and location checks on coverage. I would still try several ratings together.' },
      { focus: 'n1', title: 'What earns a place on the shortlist?', body: 'A score of eight has two points to recover. Imagine several fixes competing to explain those points.', judgment: 'A separate allowance for each score makes sense. The order of selection matters: some advice may never reach the comparison.' },
      { focus: 'n2', title: 'What should happen to a single suggestion?', body: 'Try one or two points, a missing reason or a half point. Vary the score and use a known part, a changed line, the project, an unchanged line or an unknown part.', judgment: 'I trust these individual decisions. A lone suggestion cannot test competition for space.' },
      { focus: 'n3', title: 'Could changing safety affect rollback?', body: 'Keep four complete ratings fixed. Give the fifth either one suggestion or a long list, and rotate which rating changes.', judgment: 'I found no spillover in the first answer. This says nothing about a later request for missing ratings.' },
      { focus: 'n4', title: 'Which fix would you work on first?', body: 'One fix earns two points and 100 others earn one each. There is room for two points or more. Swap the two-point fix between the last two places.', judgment: 'The best fix can lose on position alone. That rules out a promise to rank the entire list.' },
      { focus: 'n5', title: 'What explanation would you owe the author?', body: 'Repeat the swap with a suggestion outside the change. The author expects the review to name advice it rejects for that reason.', judgment: 'Keep the limit, but distinguish unchecked advice from checked rejections. Otherwise silence can be mistaken for a clean review.' },
    ],
    defense: [
      ['Would keeping six suggestions instead of five solve this?', 'No. The reader sets aside the tail before ranking. A longer shortlist still draws from the same first hundred.'],
      ['Would you defend a limit if the best fix might be last?', 'Yes, if we promise to rank the first hundred and disclose the unchecked count. If every invalid place must be named, reject oversized answers explicitly or check the whole list.'],
    ],
    checks: {
      tests: `All ${run.local.files.length} focused files passed locally. The new tests catch ordering and bad locations on short lists. Add the paired long lists; our generated answers do not test the screen or a second request.`,
      ci: 'Hosted checks are unknown. On timeout, rerun the four files locally on this exact revision, record the result separately and wait for required hosted checks on that same revision.',
      formal: 'No TLA+ check or TLAPS proof is recorded here. This is a single selection rule, not a sequence of competing actions. Keep the paired examples as regression tests.',
      design: 'Keep one selection rule per score and one notice for any unchecked tail. Ranking the entire list would offer stronger guarantees at a cost that grows with the answer.',
      release: 'This runs when reading a review, not on every app interaction. Check the notice in a local review before release. The advice is not a required merge check.',
      escape: 'Revert the optional advice reader and keep numeric scores. That stops new shortlists but cannot restore omitted fixes without the original answers.',
      perf: 'Skip a benchmark for a notice based on list length. Before removing the limit, compare processing time and memory for 100 versus 10,000 suggestions.',
      scope: 'Keep this first change to reading advice, the notice and tests. Leave requesting more suggestions and displaying them for separate changes. A shortlist need not explain every lost point.',
    },
  }
}

export default { probe, review } satisfies Take
