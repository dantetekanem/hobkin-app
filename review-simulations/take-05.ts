import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Case, Receipt } from './case.ts'
import type { Analysis, Review, Take } from './run.ts'

const pkg = 'packages/change-review'
const file = `${pkg}/test/to-ten.test.ts`
const reader = 'src/model.ts'
const ref = (path: string, line: number) => `${pkg}/${path}:${line}`

// The two pinned versions both use an unindented closing brace for this export.
// Load the PR module with just this function put back. All imports still come from the sandbox.
async function putBack(input: Case): Promise<Case['model']> {
  const definition = (text: string) => {
    const matches = text.match(/^export function readRatings\([\s\S]*?^}/gm)
    assert.ok(matches && matches.length === 1 && matches[0])
    return matches[0]
  }
  const before = definition(input.baseText(reader))
  const text = input.source(reader)
  const after = definition(text)
  assert.ok(!before.includes('locations') && after.includes('problems, locations)'))
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(text.replace(after, () => before))
  const url = pathToFileURL(join(input.here, pkg, reader))
  const linked = js.replace(/from "(\.\/\w+\.ts)"/g, (_, path: string) => `from "${new URL(path, url).href}"`)
  return import(`data:text/javascript;base64,${Buffer.from(linked).toString('base64')}`)
}

async function probe(input: Case): Promise<Receipt[]> {
  const { graph, source, model, needs, head } = input
  // Count single-file cases once, never a parallel batch or a deliberate throw.
  const singles = (graph.runs ?? []).filter(r => !r.not_run && r.tests.length === 1)
  const baseline = singles.filter(r => r.kind === 'baseline' && !r.node)
  const cases = baseline.flatMap(r => r.cases ?? [])
  assert.equal(baseline.length, 4)
  assert.ok(baseline.every(r => r.outcome === 'passed' && r.cases?.length))
  assert.ok(cases.length === 30 && cases.every(c => c.status === 'passed'))
  const added = cases.filter(c => c.path === file)
  assert.deepEqual(added.map(c => c.line), [7, 13])
  const functions = graph.nodes.filter(n => n.kind === 'function' && n.path === `${pkg}/${reader}`)
  const links = functions.flatMap(n => (n.tests ?? [])
    .filter(t => t.path === file && t.found === 'scan' && t.symbol)
    .map(t => ({ symbol: n.symbol, name: t.symbol, line: t.line })))
  assert.deepEqual(links.map(l => [l.symbol, l.line]).sort(), [['readRatings', 7], ['readReviewAnswer', 13]])
  for (const link of links) assert.ok(added.some(c => c.name === link.name && c.line === link.line))

  const trials = functions.map(({ id, symbol }) => {
    const reverts = singles.filter(r => r.kind === 'revert' && r.node === id)
    const reruns = singles.filter(r => r.kind === 'baseline' && r.node === id).flatMap(r => r.cases ?? [])
    assert.ok(reverts.some(r => r.tests.includes(file)))
    const results = reverts.flatMap(r => {
      assert.ok(r.cases?.length && (r.outcome === 'passed' || r.outcome === 'failed'))
      return r.cases
    })
    assert.ok(results.every(c => c.status === 'passed' || c.status === 'failed'))
    const failures = results.filter(c => c.status === 'failed')
    for (const c of failures) assert.ok(reruns.some(t => t.path === c.path && t.name === c.name && t.status === 'passed'))
    return { id, symbol, files: reverts.flatMap(r => r.tests), count: results.length, failures, reruns,
      named: results.filter(c => c.path === file && links.some(l => l.symbol === symbol && l.name === c.name)) }
  })
  const detected = trials.filter(t => t.failures.length > 0)
  const retry = trials.find(t => t.symbol === 'readRatings')
  assert.ok(retry && retry.named[0]?.status === 'passed' && retry.failures.length === 0)
  assert.equal(retry.count, 24)
  assert.equal(detected.length, trials.length - 1)
  assert.ok(detected.every(t => t.failures.some(c => c.path === file)))

  // Verify the exact call shapes, including what the production caller does with rejections.
  const line = (path: string, match: string) => {
    const hits = source(path).split('\n').flatMap((text, i) => text.includes(match) ? [{ line: i + 1, text: text.trim() }] : [])
    assert.ok(hits.length === 1 && hits[0], match)
    return hits[0]
  }
  const sample = line('test/to-ten.test.ts', 'const answer = readRatings(')
  const sampleItem = line('test/to-ten.test.ts', 'const item = ')
  const initial = line(reader, 'needsOf(found.needs, problems, new Set(known.nodes.flatMap(')
  const budget = line(reader, 'let remaining = 10 - ')
  const limit = line(reader, 'raw.items.slice(0, 100)')
  const ranking = line(reader, 'candidates.sort((a, b) => b.gain - a.gain)')
  const retryPrompt = line('src/needs.ts', 'Never give a rating that is not in')
  assert.ok(!retryPrompt.text.includes('items'))
  const call = line('src/needs.ts', 'const read = readRatings(')
  const fallback = line(reader, 'locations: ReadonlySet<string> = new Set()')
  const diagnostics = line('src/needs.ts', 'reason = read.why.find(')
  assert.ok(sample.text.endsWith("new Set(['n1']))") && sampleItem.text.includes("at: 'n1'"))
  assert.ok(initial.text.includes('node.id') && initial.text.includes('node.changed_lines'))
  const usesDefault = call.text === "const read = readRatings(answer.text, missing.filter((name): name is NeedCriterion => name !== 'kind'), missing.includes('kind'))"
  assert.ok(usesDefault && diagnostics.line > call.line)
  assert.ok(source('src/needs.ts').includes('if (left.length) {\n      reason = read.why.find('))

  // Use one actual changed line and its unchanged neighbor. All four gains fit the budget.
  const node = functions.find(n => n.id === retry.id)
  const changed = line(reader, 'needScoreOf(raw[criterion], criterion, problems, locations)')
  assert.ok(node && node.changed_lines.includes(changed.line) && !node.changed_lines.includes(changed.line + 1))
  const kept = [node.id, `${node.path}:${changed.line}`, 'project']
  const outside = `${node.path}:${changed.line + 1}`
  const targets = [...kept, outside]
  const items = targets.map(at => ({ at, do: 'Check the location.', why: 'Point to the right change.', effort: 'small', gain: 1 }))
  const score = { score: 6, evidence: 'Location check.', facts: ['sample'] }
  const coverage = { ...score, items }
  const rest = { proof: score, safety: score, rollback: score, visibility: score }
  const answer = (scores: object) => JSON.stringify({ needs: { kind: 'feature', scores } })
  const text = answer({ ...rest, coverage })
  const inspect = (api: Case['model'], places?: string[]) => {
    const read = api.readRatings(text, ['coverage'], false, places && new Set(places))
    assert.equal(read.scores.coverage?.score, score.score)
    return { kept: read.scores.coverage.items?.map(i => i.at), why: read.why }
  }
  const old = await putBack(input)
  const allow = kept.slice(0, 2)
  const control = [model, old].map(api => inspect(api, [...allow, outside]))
  for (const result of control) assert.deepEqual(result, { kept: targets, why: [] })
  const current = inspect(model, allow)
  const reverted = inspect(old, allow)
  const defaulted = inspect(model)
  assert.deepEqual(current.kept, kept)
  assert.match(current.why.join(), /items\[3\]: location is not in the review/)
  assert.deepEqual(reverted, control[1])
  assert.ok(reverted.kept && reverted.kept.length > current.kept.length)
  assert.deepEqual(defaulted.kept, ['project'])

  // Only the reviewer response is supplied; run the real validation, retry and score caps.
  const known = { nodes: [node], units: [], claims: [] }
  const facts = { evidence: { sample: { criteria: Object.keys({ ...rest, coverage }), text: score.evidence } },
    unproven: [], proven: 1, testsChanged: 1, changedProof: 1, high: [], undoNone: [], dataOrLoad: [],
    monitoring: true, onlyModels: false, onlyUnread: false, brokenModels: [], uncheckedModels: [] }
  const rate = async (first: string) => {
    const { needs: answered, problems } = model.readReviewAnswer(first, known)
    assert.ok(answered)
    const asked: number[] = []
    const result = await needs.rateNeeds({ answered, facts, head, review: 'Check locations.', problems, tries: 1,
      ask: async request => {
        assert.ok(request.prompt.includes('"missing":["coverage"]'))
        asked.push(request.attempt)
        return { text }
      } })
    assert.equal(result.notRated, undefined)
    const value = result.needs?.scores.coverage
    assert.equal(value?.score, score.score)
    return { asked, score: value.score, kept: value.items?.map(i => i.at), problems }
  }
  const first = await rate(text)
  const second = await rate(answer(rest))
  assert.deepEqual(first.asked, [])
  assert.deepEqual(second.asked, [1])
  assert.deepEqual(first.kept, kept)
  assert.deepEqual(first.problems, [`needs.scores.${current.why[0]}; dropped`])
  assert.deepEqual(second.kept, defaulted.kept)
  assert.equal(second.problems.length, 0)
  assert.ok(second.kept && defaulted.why.length === 3)

  return [
    { kind: 'runtime', label: 'Focused tests', ref: `${file}:7`, data: cases,
      fact: `All ${cases.length} cases in ${baseline.length} focused files passed on the proposed change, including ${added.length} new cases.` },
    { kind: 'static', label: 'What the tests name', ref: `${file}:${sample.line}`, data: { links, sample, sampleItem, initial, budget, limit, ranking },
      fact: `The ${links.length} new tests call different readers. Both rank suggestions by points within the gap to ten. The first answer uses reviewed parts and lines. The follow-up test targets just one allowed part.` },
    { kind: 'runtime', label: 'One change undone at a time', ref: `${file}:7`, data: trials,
      fact: `Undoing ${detected.length} of ${trials.length} changes broke a new test that then passed on restoration. With only the follow-up reader put back, all ${retry.count} cases run across ${retry.files.length} files still passed.` },
    { kind: 'runtime', label: 'One line outside', ref: ref(reader, changed.line), data: { targets, allow, control, current, reverted },
      fact: `Both versions kept all ${targets.length} suggestions when allowed. Exclude the neighbor and the new reader keeps ${current.kept.length}, reporting the rejection. Restoring only the old follow-up reader leaves ${reverted.kept.length} and no warning.` },
    { kind: 'static', label: 'The actual handoff', ref: ref('src/needs.ts', call.line), data: { sample, call, fallback, diagnostics, retryPrompt },
      fact: `The test supplies a location list. The actual retry ${usesDefault ? 'uses the empty default' : 'supplies a list'}. It checks rejection reasons only if ratings are still missing. Its request asks for scores, not suggestions.` },
    { kind: 'runtime', label: 'One missing score', ref: ref('src/needs.ts', diagnostics.line), data: { first, second, defaulted },
      fact: `The first answer kept ${first.kept.length} suggestions and flagged the neighbor. After ${second.asked.length} retry the score was still ${second.score}, but only the project suggestion survived. The reader gave ${defaulted.why.length} reasons in isolation; ${second.problems.length} reached the retry’s problem list.` },
  ]
}

function review({ run, receipts }: Analysis): Review {
  // This interpretation belongs to the pinned change and the observations asserted above.
  assert.equal(run.diff, '6576ee7f54b42f9760448bed68bf5495605b629f6b2a315ef25b3eda9eaeb234')
  assert.deepEqual([run.ci, run.formal, run.local.failed], ['unknown', 0, 0])
  assert.deepEqual(receipts.map(r => r.ref), [`${file}:7`, `${file}:8`, `${file}:7`, ref(reader, 1068), ref('src/needs.ts', 275), ref('src/needs.ts', 281)])
  const changed = run.map.filter(n => n.kind === 'function')
  const caught = changed.filter(n => n.proof === 'isolated')
  assert.equal(caught.length, 3)
  assert.deepEqual(changed.filter(n => n.proof !== 'isolated').map(n => n.symbol), ['readRatings'])
  return {
    title: 'What does a green check buy us?',
    problem: 'A reviewer can suggest ways to raise a score. Which suggestions should a co-owner trust when a missing score arrives in a follow-up?',
    plan: [
      { check: 'Run the focused cases and trace the new examples.', judge: 'Decide what a pass actually promises.' },
      { check: 'Undo each changed function separately, then restore it.', judge: 'Decide which behavior needs a sharper test.' },
      { check: 'Move one line outside the review and replay a missing score.', judge: 'Decide whether to approve both ways of receiving advice.' },
    ],
    scale: 'For 4 lines, undo each affected function. At 5,000+ lines, group by public entry point, test the highest-impact change in each group first and list every untried function.',
    measure: `Focused tests detected ${caught.length} of ${changed.length} function reversals. One extra boundary check detected the remaining reversal in memory.`,
    verdict: 'Request a focused fix',
    reason: 'A successful retry can silently lose useful advice. The score survives, but the author cannot tell why two valid next steps vanished.',
    comment: 'Please pass the same reviewed locations into retries and report rejected suggestions even when the score is accepted. Add a retry test that keeps the part, changed line and project, flags only the neighboring line and preserves the score of six. I’d approve that behavior.',
    nodes: [
      { id: 'green', label: 'Focused cases', receipt: 0 },
      { id: 'examples', label: 'Two ways to get a score', receipt: 1 },
      { id: 'undo', label: 'One change at a time', receipt: 2 },
      { id: 'neighbor', label: 'Adjacent line', receipt: 3 },
      { id: 'list', label: 'Who supplies the list?', receipt: 4 },
      { id: 'retry', label: 'Follow-up result', receipt: 5 },
    ],
    edges: [['green', 'examples', 'inspect'], ['examples', 'undo', 'undo'], ['undo', 'neighbor', 'challenge'],
      ['examples', 'list', 'trace'], ['list', 'retry', 'run'], ['neighbor', 'retry', 'compare']],
    story: [
      { focus: 'green', title: 'What passed on this change?', body: 'Start with the scoring and review tests. Count each case once, even if its file ran twice.',
        judgment: 'A clean starting point. We still need to know whether these cases notice a broken rule.' },
      { focus: 'examples', title: 'How does advice earn a place?', body: 'A score may arrive with the first review or after a follow-up. Compare the examples for each route.',
        judgment: 'The follow-up example checks point order and effort. A list of allowed places matters only if something can fall outside it.' },
      { focus: 'undo', title: 'Which changes do the tests notice?', body: 'Put one function back at a time. Count a failure only if the same case passes again on the proposed version.',
        judgment: 'Naming the follow-up reader in a passing test would reassure me for the wrong reason. The test can pass without its new location check.' },
      { focus: 'neighbor', title: 'What if the review ends one line earlier?', body: 'Give both versions four one-point suggestions at a score of six: a part, a changed line, its neighbor and the project. Change only the list of allowed places.',
        judgment: 'Add this comparison to the follow-up test. The points always fit, so the rejected line and its explanation isolate the location rule.' },
      { focus: 'list', title: 'Who tells the reader which places count?', body: 'Compare the inputs supplied by the test and by the feature that asks for a missing score.',
        judgment: 'Rejecting unknown places is sensible. The caller should supply what it knows rather than asking the reader to guess.' },
      { focus: 'retry', title: 'Does timing change the advice?', body: 'Use the same four suggestions on the first answer and on a real retry with a supplied reply. Compare the score, advice and explanations.',
        judgment: 'I’d fix this before promising both routes. We observed loss when suggestions are supplied, not how often a reviewer would volunteer them.' },
    ],
    defense: [
      ['Why not just count tests that call the reader?', 'A test can use only allowed places. It will still pass if the reader stops checking them. One excluded neighbor makes that difference visible.'],
      ['Why keep the project suggestion in the experiment?', 'It needs no line lookup. Its survival helps distinguish a missing location list from rejection of the entire score.'],
    ],
    checks: {
      tests: 'The focused cases catch three reversals, not the follow-up location rule. Keep the neighboring-line check and test the actual retry too.',
      ci: 'No hosted result was supplied. On timeout, check the same job for this exact commit; otherwise rerun it and leave status unknown. A pass cannot replace the reversal test.',
      formal: 'No TLA+ check or TLAPS proof was supplied. This changes input validation, not retry sequencing; paired examples fit better than a new model.',
      design: 'Share the review’s location list and keep one validator. Accepting all locations when the list is absent would admit invented targets.',
      release: 'This runs when reading review answers, not on every app interaction. No separate switch here. Try both answer routes before release; the score is advice, not a merge requirement.',
      escape: 'Revert the reader change and rerun affected reviews. That removes new suggestions too and cannot recover discarded advice from saved scores.',
      perf: 'Skip a benchmark for the sort: each score considers at most 100 suggestions. Measure location-list construction on large reviews if rebuilt on every retry.',
      scope: 'Keep the small reader and type changes with the retry fix. If split, promise first-answer support only; defer asking for suggestions and displaying them.',
    },
  }
}

export default { probe, review } satisfies Take
