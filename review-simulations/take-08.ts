import assert from 'node:assert/strict'
import type { Case, Receipt } from './case.ts'
import type { Analysis, Review, Take } from './run.ts'

function testSignal({ graph }: Case): Receipt {
  const reader = graph.nodes.find(n => n.symbol === 'readRatings')
  assert.ok(reader)
  const file = 'packages/change-review/test/to-ten.test.ts'
  const runs = graph.runs?.filter(r => r.tests.length === 1 && r.tests.includes(file)) ?? []
  const cases = runs.find(r => r.kind === 'baseline' && !r.node)?.cases ?? []
  const passed = cases.filter(c => c.status === 'passed').map(c => c.name)
  const reverted = runs.find(r => r.kind === 'revert' && r.node === reader.id)
  assert.equal(passed.length, 2)
  assert.equal(cases.length, passed.length)
  assert.equal(reverted?.outcome, 'passed')
  return {
    kind: 'runtime', label: 'New tests', ref: `${file}:7,13 · ${reader.id} revert`,
    fact: `${passed.length} of ${cases.length} new tests passed. The same file ${reverted.outcome} with the follow-up reader alone reverted.`,
    data: { passed, reverted: { node: reader.id, outcome: reverted.outcome, exit: reverted.exit_code } },
  }
}

// Require each hand-off to be present exactly once at the pinned revision.
function trace({ source }: Case): Receipt {
  const site = (file: string, fragment: string) => {
    const lines = source(`src/${file}.ts`).split('\n').flatMap((text, i) =>
      text.includes(fragment) ? [{ ref: `src/${file}.ts:${i + 1}`, text: text.trim() }] : [])
    const [line] = lines
    assert.ok(line && lines.length === 1, fragment)
    return line
  }
  const initial = site('model', 'new Set(known.nodes.flatMap(node => [node.id, ...(node.changed_lines')
  const check = site('model', "place !== 'project' && !locations.has(place)")
  const fallback = site('model', 'locations: ReadonlySet<string> = new Set()')
  const call = site('needs', 'const read = readRatings(answer.text, missing.filter(')
  assert.ok(call.text.endsWith(", missing.includes('kind'))"))
  const forwarding = site('needs', 'if (left.length) {')
  const reason = site('needs', 'reason = read.why.find(')
  const output = site('needs', 'problems.push(`Ratings asked for again')
  const pipeline = [site('pipeline', 'problems.push(...answer.problems.map(said))'), site('pipeline', 'const rating = await rateNeeds('),
    site('pipeline', 'problems: dropped,'), site('pipeline', 'problems.push(...dropped.map(')]
  const limits = [site('model', 'raw.items.slice(0, 100)'), site('model', '}).slice(0, 5)')]
  const places = [initial.text.includes('node.id') && 'reviewed parts', initial.text.includes('changed_lines') && 'edited lines'].filter(Boolean)
  assert.equal(places.length, 2)
  assert.ok(fallback.text.includes('wantKind: boolean, locations:'))
  return {
    kind: 'static', label: 'Two routes', ref: [initial, fallback, call, forwarding, ...pipeline.slice(-1)].map(s => s.ref).join(' · '),
    fact: `The first answer checks ${places.join(' and ')}. The follow-up supplies no list, so only project-wide advice can pass the location check.`,
    data: { initial, check, fallback, call, forwarding, reason, output, pipeline, limits },
  }
}

async function probe(input: Case): Promise<Receipt[]> {
  const { model, graph, needs, head } = input
  const rows = [testSignal(input), trace(input)]
  const part = graph.nodes.find(n => n.symbol === 'needScoreOf')
  assert.ok(part && part.changed_lines.length)
  const line = `${part.path}:${part.changed_lines[0]}`
  const locations = new Set([part.id, line])
  const item = (at: string, action: string) => ({ at, do: action, why: 'Catch a missing warning.', gain: 1, effort: 'small' })
  const good = [item(part.id, 'Test rejected suggestions.'), item(line, 'Compare line references.'), item('project', 'Audit the review summary.')]
  const bad = [item('unknown-part', 'Check an absent part.'), { ...item('project', 'Check the effort.'), effort: 'tiny' }, { ...item('project', 'Check the gain.'), gain: 0 }]
  const items = good.flatMap((entry, index) => {
    const other = bad[index]
    assert.ok(other)
    return [entry, other]
  })
  assert.ok(!graph.nodes.some(n => n.id === 'unknown-part'))
  const coverage = { score: 6, evidence: 'The tests exercise part of the reader.', facts: [`${part.id}:proof`], items }
  const held = {
    safety: { score: 8, evidence: 'Only review notes change.', facts: [`${part.id}:risk`] },
    rollback: { score: 8, evidence: 'Revert the reader.', facts: [`${part.id}:undo`], items: [item('project', 'Compare old and new reports.')] },
  }
  const proof = { score: 7, evidence: 'The new tests exercise the reader.', facts: coverage.facts }
  const text = (scores: object) => JSON.stringify({ needs: { kind: 'feature', scores } })
  const read = (scores: object) => model.readReviewAnswer(text(scores), { nodes: graph.nodes, units: [], claims: [] })
  const control = read({ coverage: { ...coverage, items: good } })
  assert.deepEqual(control.problems, [])
  assert.deepEqual(control.needs?.scores.coverage?.items, good.map(i => ({ ...i, by: 'reviewer' })))

  type Scores = ReturnType<Case['model']['readRatings']>['scores']
  function report(scores: Scores, problems: string[]) {
    const kept = scores.coverage
    assert.equal(kept?.score, coverage.score)
    assert.equal(kept.evidence, coverage.evidence)
    assert.deepEqual(kept.facts, coverage.facts)
    const places = kept.items?.map(i => i.at) ?? []
    const named = problems.flatMap(message => {
      const match = /coverage\.items\[(\d+)\]: (.+)/.exec(message)
      return match ? [Number(match[1])] : []
    })
    const invalid = items.flatMap((i, index) => bad.includes(i) ? [index] : [])
    return { places, score: kept.score, problems, named, invalid, flagged: invalid.filter(index => named.includes(index)).length,
      retained: good.filter(i => places.includes(i.at)).length, valid: good.length }
  }
  const original = read({ ...held, proof, coverage })
  assert.ok(original.needs)
  const first = report(original.needs.scores, original.problems)
  assert.deepEqual(first.named, first.invalid)
  assert.deepEqual(original.needs.scores.coverage, control.needs?.scores.coverage)
  for (const [index, cause] of ['location', 'effort', 'gain'].entries()) assert.ok(first.problems[index]?.includes(cause))
  rows.push({
    kind: 'runtime', label: 'First answer', ref: 'src/model.ts:982–995,1102',
    fact: `Coverage stayed at ${first.score}/10. All ${first.retained} valid suggestions survived. The problem list identified ${first.flagged} of ${first.invalid.length} bad suggestions by position and reason: unknown place, effort and gain.`,
    data: { items, control: control.needs?.scores.coverage, ...first },
  })

  const reply = text({ coverage })
  const supplied = model.readRatings(reply, ['coverage'], false, locations)
  const omitted = model.readRatings(reply, ['coverage'], false)
  const withList = report(supplied.scores, supplied.why)
  const without = report(omitted.scores, omitted.why)
  assert.deepEqual(supplied.scores.coverage, original.needs.scores.coverage)
  assert.deepEqual(withList.named, first.named)
  assert.deepEqual(omitted.scores.coverage?.items, control.needs?.scores.coverage?.items?.filter(i => i.at === 'project'))
  assert.equal(without.flagged, bad.length)
  assert.equal(without.named.length, items.length - without.retained)
  assert.equal(without.problems.filter(p => p.includes('location is not in the review')).length, locations.size + 1)
  rows.push({
    kind: 'runtime', label: 'Same reply, two lists', ref: 'src/model.ts:1058–1074',
    fact: `With a list the follow-up reader kept ${withList.retained} valid suggestions. Without it, the reader kept ${without.retained} and returned ${without.named.length} reasons, including ${without.named.length - without.flagged} objections to real places.`,
    data: { withList, without },
  })

  // Controlled evidence for the rating checks; no monitoring means the fifth score comes from the project rule.
  const facts = {
    proven: 1, unproven: [], testsChanged: 1, high: [], undoNone: [], monitoring: false, onlyModels: false, onlyUnread: false,
    brokenModels: [], uncheckedModels: [], dataOrLoad: [], evidence: {
      [`${part.id}:proof`]: { criteria: ['proof', 'coverage'], text: part.facts.proof.evidence },
      [`${part.id}:risk`]: { criteria: ['safety'], text: part.facts.effect.evidence },
      [`${part.id}:undo`]: { criteria: ['rollback'], text: part.facts.undo.evidence },
    },
  }
  async function retry(missingProof: boolean) {
    const seed = read(missingProof ? held : { ...held, proof })
    assert.ok(seed.needs)
    assert.deepEqual(seed.problems, [])
    const problems: string[] = []
    const requests: unknown[] = []
    const result = await needs.rateNeeds({ answered: seed.needs, facts, head, review: 'Check the rating reader.', tries: 1, problems,
      ask: async ({ prompt }) => {
        const data: unknown = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
        assert.ok(data && typeof data === 'object' && 'missing' in data)
        requests.push(data.missing)
        return { text: missingProof ? text({ coverage, proof: { ...proof, score: 11 } }) : reply }
      } })
    assert.deepEqual(requests, [missingProof ? ['coverage', 'proof'] : ['coverage']])
    const scores = result.needs?.scores
    assert.ok(scores)
    for (const [key, value] of Object.entries(seed.needs.scores)) assert.deepEqual(scores[key], value)
    assert.deepEqual(scores.coverage, omitted.scores.coverage)
    assert.equal(scores.visibility?.score, 3)
    return { ...report(scores, problems), requests, scores, notRated: result.notRated ?? null }
  }
  const fixed = await retry(false)
  assert.equal(fixed.notRated, null)
  assert.deepEqual(fixed.problems, [])
  rows.push({
    kind: 'runtime', label: 'Completed retry', ref: 'src/needs.ts:275–287',
    fact: `One follow-up filled coverage at ${fixed.score}/10. Only ${fixed.retained} of ${fixed.valid} valid suggestions survived, for the whole project. The review recorded ${fixed.named.length} of the reader’s ${without.named.length} item warnings.`,
    data: fixed,
  })
  const failed = await retry(true)
  assert.deepEqual(failed.notRated?.missing, ['proof'])
  assert.equal(failed.scores.proof, undefined)
  assert.equal(failed.problems.length, 1)
  assert.ok(failed.problems[0]?.includes('proof: not a whole number'))
  assert.match(failed.notRated.why, /proof: not a whole number from 1 to 10/)
  assert.equal(failed.named.length, 0)
  rows.push({
    kind: 'runtime', label: 'Failed retry', ref: 'src/needs.ts:279–293',
    fact: `With proof rated 11/10, the review reported ${failed.problems.length} score error and ${failed.named.length} suggestion errors. It kept coverage at ${failed.score}/10 and ${failed.scores.rollback?.items?.length} earlier rollback suggestion.`,
    data: failed,
  })
  return rows
}

function review({ run, receipts }: Analysis): Review {
  assert.equal(run.head, 'bfcb4068b7c6c3a8bfda742b4d13bc9dfdaa0992')
  assert.equal(run.ci, 'unknown')
  assert.equal(run.formal, 0)
  assert.equal(run.local.failed, 0)
  assert.equal(run.local.files.length, 4)
  assert.deepEqual(receipts.map(r => r.label), ['New tests', 'Two routes', 'First answer', 'Same reply, two lists', 'Completed retry', 'Failed retry'])
  const counts = (index: number) => {
    const data = receipts[index]?.data
    assert.ok(data && typeof data === 'object' && 'flagged' in data && 'invalid' in data && Array.isArray(data.invalid)
      && 'retained' in data && 'valid' in data && 'score' in data)
    return [data.flagged, data.invalid.length, data.retained, data.valid, data.score]
  }
  const first = counts(2), completed = counts(4), failed = counts(5)
  assert.deepEqual(first, [3, 3, 3, 3, 6])
  assert.deepEqual(completed, [0, 3, 1, 3, 6])
  assert.deepEqual(failed, completed)
  return {
    title: 'Which warning reaches the author?',
    problem: 'A reviewer can suggest ways to earn back points. What should the author learn when a missing score and its suggestions arrive in a follow-up?',
    plan: [
      { check: 'Run the new tests, then undo just the follow-up reader change.', judge: 'Decide whether a passing suite protects both routes.' },
      { check: 'Trace how each answer checks places. Mix three good suggestions with three bad ones.', judge: 'Decide which advice belongs and which errors need explaining.' },
      { check: 'Replay one follow-up that fills every gap and one that leaves a score missing.', judge: 'Compare the final problem lists and decide what needs fixing before release.' },
    ],
    scale: 'For 4 lines, replay every caller. For 5,000+ lines, group callers by how they supply places and report errors. Replay each distinct pair and list any untested routes.',
    measure: `Bad suggestions named: ${first[0]}/${first[1]} initially, ${completed[0]}/${completed[1]} on either retry. Good suggestions kept: ${first[2]}/${first[3]} initially, ${failed[2]}/${failed[3]} on either retry.`,
    verdict: 'Request changes',
    reason: 'A follow-up can restore the score but lose both location-specific suggestions without explanation. The problem list cannot tell the author why the advice is missing.',
    comment: 'Please pass the same reviewed places into follow-ups and record each rejected suggestion separately from missing scores. Add a retry test: keep all three good suggestions at 6/10, name all three bad ones, and still report an invalid proof score when present.',
    nodes: [
      { id: 'tests', label: 'New tests', receipt: 0 },
      { id: 'routes', label: 'Where advice applies', receipt: 1 },
      { id: 'first', label: 'First answer', receipt: 2 },
      { id: 'reader', label: 'Follow-up reader', receipt: 3 },
      { id: 'complete', label: 'All scores supplied', receipt: 4 },
      { id: 'failed', label: 'One score out of range', receipt: 5 },
    ],
    edges: [
      ['tests', 'routes', 'trace both routes'], ['routes', 'first', 'initial reply'], ['routes', 'reader', 'later reply'],
      ['reader', 'complete', 'coverage only'], ['reader', 'failed', 'coverage and proof'],
    ],
    story: [
      { focus: 'tests', title: 'Would the tests catch a step backwards?', body: 'Run the new tests twice. On the second run, restore just the previous way of reading a follow-up.', judgment: 'Not here. The follow-up test checks a bad effort estimate, but never challenges an unknown place.' },
      { focus: 'routes', title: 'How does the review know where advice belongs?', body: 'Advice can target a reviewed part, a changed line or the whole project. Compare the information available to each answer.', judgment: 'Checking places is sound. Both answers need the same list to tell a real edit from an invented one.' },
      { focus: 'first', title: 'What belongs in the first report?', body: 'Start with three valid suggestions for coverage. Interleave an invented place, an unsupported effort estimate and a zero-point improvement.', judgment: 'This is the right separation. Reject individual suggestions and explain why without disturbing a supported score.' },
      { focus: 'reader', title: 'What difference does the list make?', body: 'Give the same six suggestions to the follow-up reader twice. Change only whether it receives the reviewed places.', judgment: 'The missing list accounts for both losses. The reader still explains its decisions, so check what the review passes on.' },
      { focus: 'complete', title: 'What if coverage was the last missing score?', body: 'Let the real retry process request coverage once. Supply the mixed reply and inspect the returned problems.', judgment: 'Completing the scores ends error reporting too soon. A complete scorecard is not evidence that all advice was usable.' },
      { focus: 'failed', title: 'What can the author correct after a failed retry?', body: 'Now leave two scores open. Return the same coverage answer alongside a proof score of eleven out of ten.', judgment: 'The proof error is actionable, but it is the only one reported. Keep that explanation and list rejected advice separately.' },
    ],
    defense: [
      ['Could the suggestions simply exceed the points available?', 'No. The three good suggestions would earn one point each, and four points are available. Supplying the list alone restores them.'],
      ['Did we see an author miss a warning?', 'No. These were scripted answers to the real rating process. We traced its problem list into the review result, not a live screen or the frequency of such replies.'],
    ],
    checks: {
      tests: `${run.local.passed} local baseline runs across ${run.local.files.length} files passed. They check filtering, not whether a retry preserves the explanations. Add the paired replay.`,
      ci: 'No hosted result supplied. If CI times out, rerun the four focused files on this exact revision and request the matching hosted result; keep CI unknown meanwhile.',
      formal: 'No TLA+ check or TLAPS proof supplied. This changes answer filtering, not the retry sequence. Use paired examples rather than a new state model.',
      design: 'Share the list of reviewed places and return item errors independently of score completion. Accepting every place instead would admit invented ones.',
      release: 'Before enabling suggestions, compare the three named errors on the first reply with both retries. This runs during review, not on customer requests; the score does not decide deployment.',
      escape: 'Revert the reader and type change with its new tests to restore score-only reviews. This removes valid advice too and cannot recover discarded suggestions.',
      perf: 'Skip a benchmark for now. The reader considers at most 100 suggestions per score and keeps five. Reuse the place list rather than rebuild it per suggestion.',
      scope: 'Keep this first step about reading advice. Include retry consistency to meet the promise of named errors; split requests for new suggestions and their display into later work.',
    },
  }
}

export default { probe, review } satisfies Take
