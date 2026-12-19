import assert from 'node:assert/strict'
import type { Case, Receipt } from './case.ts'
import type { Analysis, Review, Take } from './run.ts'

// Follow named calls in this revision only. Require the enclosing function and a unique
// source line for every edge, including the return path for diagnostics.
function trace({ source }: Case) {
  function site(file: string, caller: string, match: RegExp) {
    const lines = source(`src/${file}.ts`).split('\n')
    const start = lines.findIndex(line => line.includes(`function ${caller}(`))
    assert.ok(start >= 0, caller)
    const end = lines.findIndex((line, i) => i > start && line === '}')
    const hits = lines.slice(start, end).flatMap((line, i) => match.test(line) ? [start + i] : [])
    assert.equal(hits.length, 1, `${caller}: ${match}`)
    const [index] = hits
    assert.ok(index !== undefined)
    return { caller, ref: `packages/change-review/src/${file}.ts:${index + 1}`, text: lines[index]?.trim() }
  }
  const pipeline = (match: RegExp) => site('pipeline', 'reviewChange', match)
  const rating = (match: RegExp) => site('needs', 'rateNeeds', match)
  const first = [
    pipeline(/const answer = readReviewAnswer\(text, \{ nodes: applied.nodes,/),
    site('model', 'readReviewAnswer', /needsOf\(found.needs, problems, new Set\(known.nodes.flatMap.*node.id.*node.changed_lines.*node.path/),
    site('model', 'needsOf', /needScoreOf\(raw\[criterion\].*problems, locations\)/),
  ] as const
  const policy = [
    site('model', 'needScoreOf', /place !== 'project' && !locations.has\(place\).*problems.drop/),
    site('model', 'needScoreOf', /remaining = 10 - /),
    site('model', 'needScoreOf', /raw.items.slice\(0, \d+\)/),
    site('model', 'needScoreOf', /candidates.sort\(\(a, b\) => b.gain - a.gain\)/),
    site('model', 'needScoreOf', /remaining -= item.gain/),
    site('model', 'needScoreOf', /\}\).slice\(0, \d+\)/),
  ] as const
  const retry = [
    pipeline(/const rating = await rateNeeds\(\{/),
    rating(/const read = readRatings\(answer.text, missing.filter\(.*\), missing.includes\('kind'\)\)$/),
    site('model', 'readRatings', /locations: ReadonlySet<string> = new Set\(\)/),
    site('model', 'readRatings', /needScoreOf\(raw\[criterion\], criterion, problems, locations\)/),
  ] as const
  const messages = [
    pipeline(/problems.push\(\.\.\.answer.problems.map\(said\)/),
    pipeline(/answered = answer.needs/),
    pipeline(/problems: dropped,/),
    rating(/if \(left.length\) \{/),
    rating(/reason = read.why.find/),
    rating(/problems.push\(`Ratings asked for again/),
    pipeline(/problems.push\(\.\.\.dropped.map/),
  ] as const
  const guard = messages.slice(3, 6).map(m => m.text).join('\n')
  assert.ok(source('src/needs.ts').split('\n').map(line => line.trim()).join('\n').includes(guard))
  return { first, policy, retry, messages }
}

function sensitivity({ graph, source }: Case): Receipt {
  const files = graph.runs?.filter(r => !r.node && r.kind === 'baseline' && r.tests.length === 1) ?? []
  assert.equal(new Set(files.flatMap(r => r.tests)).size, 4)
  function revert(symbol: string) {
    const node = graph.nodes.find(n => n.symbol === symbol)
    assert.ok(node)
    const run = graph.runs?.find(r => r.node === node.id && r.kind === 'revert' && r.tests.length === 1 && r.tests[0]?.endsWith('/to-ten.test.ts'))
    assert.ok(run && !run.not_run)
    return { symbol, id: node.id, file: run.tests[0], outcome: run.outcome, exit: run.exit_code }
  }
  const first = revert('readReviewAnswer'), retry = revert('readRatings')
  const baseline = files.map(r => ({ file: r.tests[0], outcome: r.outcome, exit: r.exit_code }))
  const passed = baseline.filter(r => r.outcome === 'passed' && r.exit === 0).length
  assert.equal(passed, 4)
  assert.deepEqual([first.outcome, retry.outcome], ['failed', 'passed'])
  const direct = source('test/to-ten.test.ts').split('\n').filter(line => line.includes('readRatings('))
  assert.equal(direct.length, 1)
  assert.match(direct[0] ?? '', /new Set\(\['n1'\]\)/)
  return { kind: 'runtime', label: 'Test sensitivity', data: { baseline, first, retry, direct },
    fact: `${passed} of ${files.length} focused test files passed. The new tests ${first.outcome} with only the first reader rolled back, but ${retry.outcome} with only the follow-up reader rolled back. The test itself supplies that reader with a list of places.`,
    ref: `${first.file}:7–20 · baseline; revert ${first.id}, ${retry.id}` }
}

async function probe(input: Case): Promise<Receipt[]> {
  const tests = sensitivity(input)
  const { first, policy, retry, messages } = trace(input)
  const limit = (text?: string) => Number(text?.match(/slice\(0, (\d+)\)/)?.[1])
  const examined = limit(policy[2].text), maximum = limit(policy[5].text)
  assert.deepEqual([examined, maximum], [100, 5])
  const { graph, model, needs, head } = input
  const nodes = graph.nodes
  const part = nodes.find(n => n.symbol === 'readRatings')
  assert.ok(part)
  const line = part.changed_lines[0]
  assert.ok(line && line > 1)
  const changed = `${part.path}:${line}`, neighbor = `${part.path}:${line - 1}`
  const places = new Set(nodes.flatMap(n => [n.id, ...n.changed_lines.map(nr => `${n.path}:${nr}`)]))
  assert.ok(places.has(changed) && !places.has(neighbor))
  const valid = [part.id, changed, 'project']
  const advice = [...valid, neighbor].map(at => ({ at, do: 'Test the missing rating.', why: 'Verify the advice survives.', gain: 1, effort: 'small' }))
  const coverage = { score: 6, evidence: 'One route tested.', facts: ['tests'], items: advice }
  const other = Object.fromEntries(['proof', 'safety', 'visibility', 'rollback'].map(name => [name, { score: 7, evidence: `Fixture: ${name}.`, facts: [name] }]))
  const facts = { unproven: [], proven: 1, testsChanged: 1, high: [], undoNone: [], dataOrLoad: [], monitoring: true,
    onlyModels: false, onlyUnread: false, brokenModels: [], uncheckedModels: [], evidence: Object.fromEntries(
      ['coverage', ...Object.keys(other)].map(name => [name === 'coverage' ? 'tests' : name, { criteria: [name], text: `Fixture: ${name}.` }])) }
  const followUp = JSON.stringify({ scores: { coverage } })
  async function finish(late: boolean) {
    const scores = late ? other : { ...other, coverage }
    const read = model.readReviewAnswer(JSON.stringify({ events: [], needs: { kind: 'bug-fix', scores } }), { nodes, units: [], claims: [] })
    assert.ok(read.needs)
    const requests: number[] = [], dropped: string[] = []
    const result = await needs.rateNeeds({ answered: read.needs, facts, head, review: 'Test the rating routes.', tries: 2, problems: dropped,
      ask: async ({ prompt, attempt }) => {
        assert.match(prompt, /"missing":\["coverage"\]/)
        requests.push(attempt)
        return { text: followUp }
      } })
    assert.deepEqual(requests, late ? [1] : [])
    assert.equal(result.notRated, undefined)
    assert.ok(result.needs)
    assert.equal(Object.keys(result.needs.scores).length, 5)
    const held = result.needs.scores.coverage
    assert.equal(held?.score, coverage.score)
    const kept = held?.items?.map(item => item.at) ?? []
    assert.ok(kept.includes('project') && !kept.includes(neighbor))
    return { requests, held, kept, problems: [...read.problems, ...dropped], ratings: Object.keys(result.needs.scores) }
  }
  const complete = await finish(false), late = await finish(true)
  assert.deepEqual(complete.ratings, late.ratings)
  const supplied = model.readRatings(followUp, ['coverage'], false, places)
  const omitted = model.readRatings(followUp, ['coverage'], false)
  assert.deepEqual(complete.kept, valid)
  assert.deepEqual(late.kept, ['project'])
  assert.deepEqual(supplied.scores.coverage, complete.held)
  assert.deepEqual(omitted.scores.coverage, late.held)
  assert.deepEqual(complete.problems, supplied.why.map(line => `needs.scores.${line}; dropped`))
  assert.equal(supplied.why.length, 1)
  assert.match(supplied.why[0] ?? '', /items\[3\]: location is not in the review/)
  assert.deepEqual(omitted.why.map(reason => reason.match(/items\[(\d+)\]/)?.[1]), ['0', '1', '3'])
  assert.deepEqual(late.problems, [])
  const describe = (places: string[]) => places.map(at => at === part.id ? 'reviewed part' : at === changed ? 'changed line' : 'whole project').join(', ')
  const restored = supplied.scores.coverage?.items?.map(item => item.at) ?? []
  return [tests,
    { kind: 'static', label: 'Location rule', ref: `${first[1].ref} · ${policy[0].ref}`, data: { first, policy, examined, maximum },
      fact: `The author checks the reviewed parts and changed lines, with a separate allowance for project advice. Of the first ${examined} suggestions, at most ${maximum} fit, largest gains first, within the points lost.` },
    { kind: 'runtime', label: 'Complete answer', ref: `${first[0].ref} · ${messages[0].ref}`, data: { advice, valid, ...complete },
      fact: `With ${complete.requests.length} follow-ups the review kept ${complete.kept.length} suggestions: ${describe(complete.kept)}. It reported ${complete.problems.length} rejection, for the adjacent line outside the review.` },
    { kind: 'runtime', label: 'Missing rating', ref: `${retry[1].ref} · ${messages[4].ref}`, data: late,
      fact: `After ${late.requests.length} follow-up the review had all ${late.ratings.length} ratings, including the same ${late.held?.score}/10. It kept ${late.kept.length} suggestion (${describe(late.kept)}) and reported ${late.problems.length} rejections.` },
    { kind: 'static', label: 'Retry handoff', ref: `${retry[1].ref} · ${retry[2].ref} · ${messages[3].ref}`, data: { retry, messages },
      fact: `The ${[first, retry].filter(route => route.at(-1)?.text?.includes('needScoreOf(')).length} routes share one location check. The follow-up uses its empty list by default and forwards a rejection reason only if a rating is still missing.` },
    { kind: 'runtime', label: 'Controlled replay', ref: `${retry[2].ref} · ${retry[3].ref}`, data: { supplied, omitted, restored },
      fact: `The follow-up reader alone recorded ${omitted.why.length} rejections without the list. Supplying only the list restored the original ${restored.length} places (${describe(restored)}) and left ${supplied.why.length} rejection for the adjacent line.` },
  ]
}

function review({ run, receipts }: Analysis): Review {
  assert.equal(run.head, 'bfcb4068b7c6c3a8bfda742b4d13bc9dfdaa0992')
  assert.equal(run.ci, 'unknown')
  assert.equal(run.formal, 0)
  assert.equal(run.local.failed, 0)
  assert.deepEqual(receipts.map(r => r.label), ['Test sensitivity', 'Location rule', 'Complete answer', 'Missing rating', 'Retry handoff', 'Controlled replay'])
  const full = receipts[2]?.data, late = receipts[3]?.data, control = receipts[5]?.data
  assert.ok(full && typeof full === 'object' && 'valid' in full && Array.isArray(full.valid) && 'kept' in full && Array.isArray(full.kept))
  assert.ok(late && typeof late === 'object' && 'kept' in late && Array.isArray(late.kept) && 'problems' in late && Array.isArray(late.problems))
  assert.ok(control && typeof control === 'object' && 'restored' in control && Array.isArray(control.restored))
  assert.deepEqual(full.kept, full.valid)
  assert.deepEqual(control.restored, full.valid)
  assert.deepEqual([full.valid.length, late.kept, late.problems], [3, ['project'], []])
  const total = full.valid.length
  return {
    title: 'One score, two ways to answer',
    problem: 'A reviewer can suggest how to earn back points. What advice and warnings should a co-owner receive when a score arrives with the review or in a follow-up?',
    plan: [
      { check: 'Run focused tests, then undo each reader separately.', judge: 'Decide which behavior the tests actually protect.' },
      { check: 'Trace the location rule and send the same four suggestions both ways.', judge: 'Predict which suggestions and warnings should match.' },
      { check: 'Replay the follow-up with and without the reviewed places.', judge: 'Choose the smallest repair that keeps unrelated advice out.' },
    ],
    scale: 'For 4 changed lines, follow every caller. For 5,000+ lines, group callers by how they obtain reviewed places and report rejections. Replay one pair per distinct combination and name any untested groups.',
    measure: `Valid suggestions kept: ${full.kept.length}/${total} up front, ${late.kept.length}/${total} on retry, ${control.restored.length}/${total} in the control.`,
    verdict: 'Request a focused fix',
    reason: 'All five scores can look complete while the co-owner loses both specific suggestions and gets no notice, even for the unrelated line.',
    comment: 'Please pass the same reviewed places to the follow-up and report rejected suggestions even when the score succeeds. Add a test through the real retry: both routes should keep the part, changed line and project, flag only the adjacent line, and finish without another request. That resolves my concern.',
    nodes: [
      { id: 'tests', label: 'What the tests catch', receipt: 0 },
      { id: 'rule', label: 'The author’s rule', receipt: 1 },
      { id: 'first', label: 'All ratings up front', receipt: 2 },
      { id: 'later', label: 'One rating later', receipt: 3 },
      { id: 'handoff', label: 'Places and warnings', receipt: 4 },
      { id: 'control', label: 'One input varied', receipt: 5 },
    ],
    edges: [['tests', 'rule', 'inspect'], ['rule', 'first', 'all five'], ['rule', 'later', 'four then one'], ['first', 'handoff', 'compare'], ['later', 'handoff', 'trace'], ['handoff', 'control', 'isolate']],
    story: [
      { focus: 'tests', title: 'Would the tests notice if either reader went back to its old behavior?',
        body: 'The new tests exercise both a complete review and a separate rating. Predict which reversals turn a passing test red.',
        judgment: 'I trust the first check more. Calling the second reader directly does not prove what the review sends it.' },
      { focus: 'rule', title: 'Which places should advice be allowed to name?',
        body: 'The reviewer can propose work on a particular part, a line in the file or the whole project. Decide how tightly to tie it to the change.',
        judgment: 'I’d keep the author’s boundary. A useful next step points to real work and cannot claim more points than were lost.' },
      { focus: 'first', title: 'What should come back with all five scores?',
        body: 'A six out of ten comes with four one-point suggestions: a reviewed part, a changed line, the project and the untouched line just above. Predict what stays and what gets reported.',
        judgment: 'That is my reference result. All four fit the point budget, so the neighboring line tests the boundary, not the score.' },
      { focus: 'later', title: 'Would you still expect three suggestions and one warning?',
        body: 'This time only the coverage score is missing. The real follow-up asks for it. We supply a scripted reply with the identical score and advice. Predict what stays and what gets reported.',
        judgment: 'No. The co-owner gets the number but neither specific next step. Nothing in the returned problems says advice was dropped.' },
      { focus: 'handoff', title: 'Where would you look first for the difference?',
        body: 'Consider the rule for accepting advice, the places available to check it against and how the review reports problems.',
        judgment: 'I would fix two handoffs: supply the places, then report rejected advice independently of whether a score is still missing.' },
      { focus: 'control', title: 'Would supplying the places alone be enough?',
        body: 'Replay the same follow-up directly, once with the reviewed places and once without. Consider both the saved advice and the warning a co-owner should receive.',
        judgment: 'Enough for the reader, not the whole review. This isolates the location problem; a real retry test must still prove the warning reaches the co-owner.' },
    ],
    defense: [
      ['Could the limit have crowded out the two specific steps?', 'Four one-point suggestions fit both the five-item limit and the four lost points. Changing only the list recovered both steps.'],
      ['Why worry if the follow-up only asks for a number and evidence?', 'Advice is optional. This tests what happens if it arrives, not how often it will. A valid suggestion deserves the same treatment either way.'],
    ],
    checks: {
      tests: `${run.local.files.length} local files cover first-answer filtering and rating recovery, not their combination. Add the paired retry test and check the returned problems as well as the score.`,
      ci: 'No hosted results supplied. If local tests time out, check the same jobs on this exact revision in CI. Without that result mark them unverified, not passed.',
      formal: 'No TLA+ checks or TLAPS proof shown for this change. The retry rules are unchanged; a paired input and output test is a better fit than a new model.',
      design: 'Share one list from the review and keep one location rule. Accepting every place when the list is missing would also let the untouched line through.',
      release: 'Runs while preparing a review, not on each app request. The score guides judgment rather than deciding a merge. I’d fix the retry before promising consistent advice.',
      escape: 'Revert this reader change to return to scores without advice. That removes good suggestions too and cannot restore discarded ones without replaying the answers.',
      perf: 'Skip a benchmark for the bounded sort of at most 100 suggestions per score. Build the location list once; measure a large review if rebuilding it on retries becomes necessary.',
      scope: 'Keep the score format, checks and retry repair together to meet the promise. Split out asking for more suggestions or changing how they are displayed.',
    },
  }
}

export default { probe, review } satisfies Take
