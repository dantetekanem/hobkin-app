import assert from 'node:assert/strict'
import type { Case, Receipt } from './case.ts'
import type { Take } from './run.ts'

function probe({ source, baseText, graph, model, needs, head }: Case): Receipt[] {
  const test = 'test/to-ten.test.ts'
  const path = `packages/change-review/${test}`
  const runs = (graph.runs ?? []).filter(r => r.tests.includes(path) && !r.not_run)
  const baseline = runs.filter(r => r.kind === 'baseline' && !r.node)
  assert.ok(baseline.length && baseline.every(r => r.exit_code === 0 && r.outcome === 'passed'))
  const reader = graph.nodes.find(n => n.symbol === 'needScoreOf')
  assert.ok(reader)
  assert.ok(runs.some(r => r.kind === 'revert' && r.node === reader.id && r.failed.includes(path)))
  assert.ok(runs.some(r => r.kind === 'baseline' && r.node === reader.id && r.outcome === 'passed'))
  const tests = source(test)
  const names = [...tests.matchAll(/^test\('([^']+)'/gm)].map(m => m[1])
  const capCalls = tests.match(/\b(?:capNeeds|rateNeeds)\(/g)?.length ?? 0
  assert.equal(names.length, 2)
  assert.equal(capCalls, 0)
  const receipts: Receipt[] = [{
    kind: 'runtime', label: 'New tests', ref: `${path}:7,13 · baseline`,
    fact: `The ${names.length} new tests check which suggestions survive and in what order. The file failed when the score reader was reverted and passed on restoration. Direct calls to final scoring: ${capCalls}.`,
    data: { names, capCalls, reader: reader.id, runs: runs.map(({ kind, node, outcome, exit_code }) => ({ kind, node, outcome, exit_code })) },
  }]

  // Fail closed if a snippet moves to an ambiguous site or the handoff changes shape.
  function locate(file: string, fragment: string) {
    const lines = source(`src/${file}.ts`).split('\n')
    const matches = lines.flatMap((line, i) => line.includes(fragment) ? [{ ref: `packages/change-review/src/${file}.ts:${i + 1}`, line: line.trim() }] : [])
    const [site] = matches
    assert.ok(site && matches.length === 1, fragment)
    return site
  }
  const budget = locate('model', 'let remaining = 10 - (raw.score as number)')
  const inspect = locate('model', 'raw.items.slice(0, ')
  const sort = locate('model', 'const items = candidates.sort((a, b) => b.gain - a.gain)')
  const debit = locate('model', 'remaining -= item.gain')
  const limit = locate('model', '}).slice(0, 5)')
  const considered = Number(inspect.line.match(/slice\(0, (\d+)\)/)?.[1])
  const kept = Number(limit.line.match(/slice\(0, (\d+)\)/)?.[1])
  assert.deepEqual([considered, kept], [100, 5])
  receipts.push({
    kind: 'static', label: 'Point budget', ref: budget.ref,
    fact: `The reader checks the first ${considered} suggestions, puts larger gains first and keeps up to ${kept} that fit the distance from the reviewer’s score to 10.`,
    data: { budget, inspect, sort, fit: locate('model', 'if (item.gain > remaining) return false'), debit, limit, considered, kept },
  })
  const trace = [
    locate('pipeline', 'const answer = readReviewAnswer('), locate('model', '...withNeeds(needsOf(found.needs'),
    locate('model', 'const kept = needScoreOf(raw[criterion], `needs.scores.'), locate('pipeline', 'answered = answer.needs'),
    locate('pipeline', 'const rating = await rateNeeds('), locate('pipeline', '...(answered ? { answered } : {})'),
    locate('pipeline', 'facts: measuredNeeds()'), locate('needs', 'const needs = kind ? capNeeds('),
    locate('needs', 'heldTo(kept!, caps['), locate('needs', 'return { ...kept, score: cap.most'),
  ]
  const rule = locate('needs', 'caps.rollback = { most:')
  const ceiling = Number(rule.line.match(/most: (\d+)/)?.[1])
  assert.equal(ceiling, 4)
  const unchanged = baseText('src/needs.ts') === source('src/needs.ts')
  assert.ok(unchanged)
  receipts.push({
    kind: 'static', label: 'Evidence rule', ref: rule.ref,
    fact: `After the answer is read, the existing scoring rule limits rollback to ${ceiling} when a change has no way back. It records the reason alongside the score.`,
    data: { trace, rule, ceiling, unchanged },
  })

  // Synthetic ledger update. Both variants cite the matching measured rollback fact;
  // only the undo finding and its supporting text change. No retry or live review.
  const known = { nodes: [{ id: 'ledger' }], units: [], claims: [] }
  const items = [
    { gain: 1, do: 'Time a recovery drill.', why: 'Estimate downtime.' },
    { gain: 4, do: 'Test a restore with a full ledger.', why: 'Catch lost entries at scale.' },
    { gain: 2, do: 'Compare totals after a restore.', why: 'Detect a wrong balance.' },
  ].map(item => ({ ...item, at: 'ledger', effort: 'small' }))
  const facts = (undo: boolean) => ({
    unproven: [], proven: 1, testsChanged: 1, high: [], undoNone: undo ? [] : ['ledger update'],
    dataOrLoad: ['ledger update'], monitoring: true, onlyModels: false, onlyUnread: false,
    brokenModels: [], uncheckedModels: [], evidence: {
      'ledger:undo': { criteria: ['rollback'], text: undo ? 'Ledger update: rollback available.' : 'Ledger update: no undo.' },
    },
  })
  function trial(score: number, undo: boolean) {
    const rollback = { score, evidence: 'Reviewed recovery for the ledger update.', facts: ['ledger:undo'], items }
    const input = { events: [], needs: { kind: 'bug-fix', scores: { rollback } } }
    const answer = model.readReviewAnswer(JSON.stringify(input), known)
    const parsed = answer.needs?.scores.rollback
    assert.ok(answer.needs && parsed && parsed.score === score)
    const original = structuredClone(parsed)
    const problems: string[] = []
    const final = needs.capNeeds(answer.needs, facts(undo), head, problems).scores.rollback
    assert.ok(final)
    assert.deepEqual(problems, [])
    assert.equal(final.score, undo ? score : Math.min(score, ceiling))
    assert.deepEqual(final.items, original.items)
    const gains = final.items?.map(i => i.gain) ?? []
    if (score > final.score) {
      assert.equal(final.capped?.from, score)
      assert.ok(final.capped?.why.includes('ledger update') && final.evidence.includes(final.capped.why))
    } else assert.deepEqual(final, original)
    const sum = gains.reduce((total, gain) => total + gain, 0)
    const room = 10 - final.score
    const row = { score, undo, gains, sum, final: final.score, held: score - final.score, room, initialGap: 10 - score - sum, gap: room - sum }
    return { row, parsed: original, final, drops: answer.problems }
  }
  const trials = Array.from({ length: 10 }, (_, i) => [trial(i + 1, true), trial(i + 1, false)]).flat()
  const example = (score: number, undo: boolean) => {
    const match = trials.find(t => t.row.score === score && t.row.undo === undo)
    assert.ok(match)
    return match
  }
  const control = example(7, true)
  const capped = example(7, false)
  const perfect = example(10, false)
  assert.deepEqual(control.row.gains, [2, 1])
  assert.deepEqual(control.parsed, capped.parsed)
  assert.deepEqual(control.final.items?.map(item => item.do), ['Compare totals after a restore.', 'Time a recovery drill.'])
  assert.deepEqual(perfect.row.gains, [])
  const a = control.row, b = capped.row, c = perfect.row
  const heldRef = locate('needs', 'const held = given.map(').ref
  receipts.push({
    kind: 'runtime', label: 'Undo available', ref: heldRef, data: { items, facts: facts(true), ...control },
    fact: `With a way back, ${a.score} stays ${a.final}. The reader keeps the balance check and timed drill, worth ${a.gains.join(' and ')} points. That covers ${a.sum} of ${a.room} points.`,
  }, {
    kind: 'runtime', label: 'No undo', ref: rule.ref, data: { facts: facts(false), ...capped },
    fact: `Without a way to undo the ledger update, ${b.score} falls to ${b.final}. The same suggestions account for ${b.sum} of ${b.room} points. The score names the reason; ${b.gap} points have no listed action.`,
  }, {
    kind: 'runtime', label: 'Perfect starting score', ref: budget.ref, data: perfect,
    fact: `Starting at ${c.score}, the reader keeps ${c.gains.length} of ${items.length} suggestions. With no undo, the final score is ${c.final}. The list explains ${c.sum} of ${c.room} points.`,
  })
  const rows = trials.map(t => t.row)
  const count = (test: (row: typeof rows[number]) => boolean) => rows.filter(test).length
  const totals = { cases: rows.length, over: count(r => r.gap < 0), exact: count(r => r.gap === 0), short: count(r => r.gap > 0),
    alreadyShort: count(r => r.initialGap > 0), lowered: count(r => r.held > 0), newlyShort: count(r => r.initialGap === 0 && r.gap > 0) }
  receipts.push({
    kind: 'runtime', label: 'Point balance', ref: heldRef, data: { rows, totals },
    fact: `Across ${totals.cases} rollback ratings, ${totals.over} lists exceed the remaining points, ${totals.exact} match and ${totals.short} fall short. Of those short, ${totals.alreadyShort} started short and ${totals.newlyShort} became short after scoring.`,
  })
  return receipts
}

export default {
  probe,
  review({ run, receipts }) {
    assert.equal(run.head, 'bfcb4068b7c6c3a8bfda742b4d13bc9dfdaa0992')
    assert.deepEqual([run.local.failed, run.ci, run.formal], [0, 'unknown', 0])
    assert.deepEqual(receipts.map(r => r.label), ['New tests', 'Point budget', 'Evidence rule', 'Undo available', 'No undo', 'Perfect starting score', 'Point balance'])
    const data = receipts[6]?.data
    assert.ok(data && typeof data === 'object' && 'totals' in data)
    const t = data.totals
    assert.deepEqual(t, { cases: 20, over: 0, exact: 10, short: 10, alreadyShort: 4, lowered: 6, newlyShort: 6 })
    return {
      title: 'What would it take to reach 10?',
      problem: 'A co-owner chooses work from a rollback score and a list of suggested improvements. How much of the distance to 10 can they account for?',
      plan: [
        { check: 'Run the new tests, undo the reader change and restore it.', judge: 'Decide which promise the tests protect.' },
        { check: 'Follow the points from the reviewer’s answer to the evidence check.', judge: 'Choose which score the list should explain.' },
        { check: 'Pair every starting score with and without a way to undo the change.', judge: 'Separate excess points from missing steps and decide what can ship.' },
      ],
      scale: 'For 4 lines, trace the affected score end to end. For 5,000+ lines, group changes by scoring rule and run the same 20 comparisons per affected rule, adapting the evidence each time.',
      measure: `${t.over}/${t.cases} lists exceeded the final gap. ${t.newlyShort}/${t.lowered} lowered scores went from fully explained to partly or wholly unexplained.`,
      verdict: 'Approve the reader, not a complete path to 10',
      reason: 'The suggestions fit the original score. Lowering it leaves more room, not excess points. Checking balances and timing a drill cannot reverse a ledger update.',
      comment: 'Please add a test carrying a rollback score of 7 and gains of 2 and 1 through the no-undo rule. Expect 4, both gains intact and the reason recorded. Before calling it a path to 10, show “3 of 6 points explained” and ask for a way to reverse the write.',
      nodes: [
        { id: 'tests', label: 'New tests', receipt: 0 },
        { id: 'reader', label: 'Choosing suggestions', receipt: 1 },
        { id: 'rule', label: 'Rollback rule', receipt: 2 },
        { id: 'control', label: 'A way back', receipt: 3 },
        { id: 'missing', label: 'No way back', receipt: 4 },
        { id: 'perfect', label: 'Starting at 10', receipt: 5 },
        { id: 'balance', label: 'All paired scores', receipt: 6 },
      ],
      edges: [
        ['tests', 'reader', 'exercise'], ['reader', 'rule', 'passes the score to'],
        ['rule', 'control', '7 with undo'], ['rule', 'missing', '7 without undo'], ['rule', 'perfect', '10 without undo'],
        ['control', 'balance', 'compare'], ['missing', 'balance', 'compare'], ['perfect', 'balance', 'compare'],
      ],
      story: [
        { focus: 'tests', title: 'What do the new tests protect?',
          body: 'Imagine removing the change, then putting it back. Which part of the explanation would the tests notice?',
          judgment: 'I trust the tests to catch lost suggestions. I still need to follow one score through the evidence check.' },
        { focus: 'reader', title: 'Which points can the reviewer spend?',
          body: 'Three suggestions arrive with different gains. Decide how many points the reader should allow in total.',
          judgment: 'The author limits gains to the points missing from the first score. That stops excess claims without requiring a complete explanation.' },
        { focus: 'control', title: 'What fits a score of 7?',
          body: 'A ledger update can be undone. The reviewer offers a timed drill worth 1, a full restore test worth 4 and a balance check worth 2.',
          judgment: 'The smaller steps fill the three available points. That arithmetic describes the advice, not a guaranteed score on the next review.' },
        { focus: 'missing', title: 'What changes if the write cannot be undone?',
          body: 'Keep the same answer. Change only the evidence about whether the ledger update can be reversed.',
          judgment: 'The three missing points come from the lower score. A reason explains the limit, but neither suggested step removes it.' },
        { focus: 'perfect', title: 'What if the reviewer starts at 10?',
          body: 'Keep the same ledger, missing undo and three suggestions. Change only the starting number.',
          judgment: 'An empty list can accompany a low final score. I would ask how to restore the ledger before asking anyone to time a drill.' },
        { focus: 'balance', title: 'How often do the points add up?',
          body: 'Try every whole score from 1 to 10 twice, once with a way back and once without. Compare the listed gains with the final distance to 10.',
          judgment: 'None of these lists promises too many points. I would label partial lists rather than inflate their gains. The counts describe this experiment, not how often it happens in real reviews.' },
      ],
      defense: [
        ['Why not double the two gains to fill six points?', 'A lower score creates room, not evidence that a drill is worth twice as much. Keep the estimates and identify the missing recovery step.'],
        ['Does doing every listed task earn a 10?', 'No. Until a new review finds a working way back, the same rule can still hold rollback to 4. Even a full point total is an estimate.'],
      ],
      checks: {
        tests: `${run.local.passed} local runs across ${run.local.files.length} focused files passed. The new tests catch reader changes; the paired trial adds the missing final-score comparison for rollback only.`,
        ci: 'No hosted result was supplied. On timeout, rerun the focused tests on this exact revision and keep hosted checks unknown until results match that revision.',
        formal: 'No model checks ran here. The existing TLA+ model covers safety limits, not these gains; no TLAPS proof was checked. Paired examples suit this arithmetic better than a new state model.',
        design: 'Validate suggestions when read. Calculate explained points after scoring, where the evidence is known, rather than guessing the final limit in the reader.',
        release: 'Ship optional suggestions with the review engine at the next quiet restart. They are read per review, not per app interaction, and do not add a merge requirement.',
        escape: 'Revert the reader change and restart the host to stop collecting suggestions. That will not rewrite saved reviews or undo work someone already chose.',
        perf: 'Skip a benchmark for sorting at most 100 candidates per score. Measure large reviews separately if building the list of allowed locations slows them down.',
        scope: 'Keep this change to reading and testing suggestions. Handle evidence-based recovery steps and partial totals separately before presenting a complete path to 10.',
      },
    }
  },
} satisfies Take
