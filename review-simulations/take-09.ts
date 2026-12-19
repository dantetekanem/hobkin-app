import assert from 'node:assert/strict'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Case, Receipt } from './case.ts'
import type { Take } from './run.ts'

// The only changed production modules are replaced at load time, never on disk.
async function bundle(input: Case, model: string, types: string): Promise<Case['model']> {
  const dir = join(input.here, 'packages/change-review/src')
  const loaded = new Set<string>()
  const build = await Bun.build({
    entrypoints: [join(dir, 'model.ts')], target: 'bun', format: 'esm',
    plugins: [{ name: 'pr34-in-memory', setup(builder) {
      builder.onLoad({ filter: /\/(model|types)\.ts$/ }, ({ path }) => {
        assert.ok(path === join(dir, 'model.ts') || path === join(dir, 'types.ts'))
        loaded.add(path)
        return { loader: 'ts', contents: path.endsWith('/model.ts') ? model : types }
      })
    } }],
  })
  const [js] = build.outputs
  assert.ok(build.success && js && build.outputs.length === 1 && loaded.size === 2)
  const readers: Case['model'] = await import(`data:text/javascript;base64,${Buffer.from(await js.text()).toString('base64')}`)
  assert.equal(typeof readers.readRatings, 'function')
  assert.notEqual(readers.readReviewAnswer, input.model.readReviewAnswer)
  return readers
}

async function probe(input: Case): Promise<Receipt[]> {
  const { graph, source, baseText, model, needs } = input
  const tests = (graph.runs ?? []).filter(r => !r.not_run && r.kind === 'baseline' && !r.node)
  const files = [...new Set(tests.flatMap(r => r.tests))]
  assert.ok(files.some(path => path.endsWith('/to-ten.test.ts')))
  const passed = tests.filter(r => r.exit_code === 0).length
  const revert = (symbol: string) => {
    const node = graph.nodes.find(n => n.symbol === symbol)
    assert.ok(node)
    const runs = (graph.runs ?? []).filter(r => r.node === node.id && !r.not_run && r.tests.length === 1 && r.tests[0]?.endsWith('/to-ten.test.ts'))
    assert.ok(runs.some(r => r.kind === 'revert'))
    return { symbol, proof: node.facts.proof.value, runs: runs.map(r => ({ kind: r.kind, exit: r.exit_code })) }
  }
  const shared = revert('needScoreOf'), narrow = revert('readRatings')
  assert.ok(shared.runs.some(r => r.kind === 'revert' && r.exit === 1) && shared.runs.some(r => r.kind === 'baseline' && r.exit === 0))
  assert.ok(narrow.runs.some(r => r.kind === 'revert' && r.exit === 0))
  const oldModel = baseText('src/model.ts'), oldTypes = baseText('src/types.ts')
  const changed = Array.from(input.diff.matchAll(/^\+\+\+ b\/(.*)$/gm), m => m[1])
  assert.deepEqual(changed, ['packages/change-review/src/model.ts', 'packages/change-review/src/types.ts', 'packages/change-review/test/to-ten.test.ts'])
  const emit = new Bun.Transpiler({ loader: 'ts' })
  const modules = ['types', 'model'].map((name, i) => {
    const before = i === 0 ? oldTypes : oldModel, after = source(`src/${name}.ts`)
    assert.notEqual(before, after)
    return { name, sameJavascript: emit.transformSync(before) === emit.transformSync(after) }
  })
  assert.deepEqual(modules.map(m => m.sameJavascript), [true, false])
  const reader = source('src/model.ts'), retry = source('src/needs.ts')
  const calls = reader.split('\n').filter(line => line.includes('const kept = needScoreOf('))
  assert.ok(calls.length === 2 && calls.every(line => line.endsWith(', problems, locations)')))
  const previous = await bundle(input, oldModel, oldTypes)
  const known = { nodes: [{ id: 'n1', path: 'cart.ts', changed_lines: [7] }], units: [], claims: [] }
  const places = new Set(['n1', 'cart.ts:7'])
  const score = { score: 6, evidence: 'Tested cart.', facts: ['cart'] }
  const text = (coverage: unknown) => JSON.stringify({ needs: { kind: 'bug-fix', scores: { coverage } } })
  const item = (at: string, gain = 1) => ({ at, gain, do: 'Test rounding.', why: 'Check totals.', effort: 'small' })
  const suggestion = { ...score, items: [item('n1'), item('cart.ts:7', 2), item('project')] }
  const read = (api: Case['model'], route: 'first' | 'followUp', payload: string) => {
    if (route === 'first') {
      const { needs, problems } = api.readReviewAnswer(payload, known)
      return { score: needs?.scores.coverage, issues: problems }
    }
    const { scores, why } = api.readRatings(payload, ['coverage'], false, places)
    return { score: scores.coverage, issues: why }
  }
  // Erase only the newly optional field. Compare rejection, normalized evidence and cited facts too.
  const compare = (examples: Record<string, unknown>) => Object.entries(examples).flatMap(([name, value]) =>
    (['first', 'followUp'] as const).map(route => {
      const before = read(previous, route, text(value)), after = read(model, route, text(value))
      const core = after.score && { ...after.score }
      if (core) delete core.items
      return { name, route, before, after, unchanged: isDeepStrictEqual(before, after), sameCore: isDeepStrictEqual(before.score, core) }
    }))
  const valid = compare({
    ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`score ${i + 1}`, { ...score, score: i + 1 }])),
    longest: { ...score, evidence: 'x'.repeat(400) }, mixedFacts: { ...score, facts: [' cart ', null, 'a\nb', ''] },
  })
  const invalid = compare({ null: null, low: { ...score, score: 0 }, high: { ...score, score: 11 }, fraction: { ...score, score: 6.5 },
    string: { ...score, score: '6' }, empty: { ...score, evidence: '' }, multiline: { ...score, evidence: 'a\nb' }, long: { ...score, evidence: 'x'.repeat(401) } })
  assert.ok(valid.every(r => r.before.score && !r.before.issues.length))
  assert.ok(invalid.every(r => !r.before.score && r.before.issues.length))
  const legacy = [...valid, ...invalid]
  const enriched = compare({ good: suggestion, badPlace: { ...score, items: [item('cart.ts:8')] },
    mixed: { ...score, items: [null, item('project'), item('n1', 5)] }, wrongShape: { ...score, items: 'none' },
    perfect: { ...score, score: 10, items: [item('project')] }, invalidParent: { ...suggestion, score: -1 } })
  const kept = enriched.filter(r => r.after.score?.items?.length)
  const cautions = enriched.filter(r => r.after.issues.length > r.before.issues.length)
  assert.ok(legacy.every(r => r.unchanged) && enriched.every(r => r.sameCore))
  assert.deepEqual([valid.length, invalid.length, enriched.length, kept.length, cautions.length], [24, 16, 12, 4, 6])
  assert.ok(kept.some(r => cautions.includes(r)))
  assert.ok(enriched.every(r => !r.before.score?.items))
  assert.ok(enriched.filter(r => r.name === 'good').every(r => r.after.score?.items?.length === 3))
  const line = (body: string, fragment: string) => {
    const found = body.split('\n').filter(l => l.includes(fragment))
    assert.ok(found.length === 1 && found[0])
    return found[0].trim()
  }
  const wiring = {
    initial: line(source('src/pipeline.ts'), 'const answer = readReviewAnswer('),
    locations: line(reader, 'withNeeds(needsOf('), fallback: line(reader, 'export function readRatings('),
    test: line(source('test/to-ten.test.ts'), 'const answer = readRatings('),
    live: line(retry, 'const read = readRatings('), notice: line(retry, 'reason = read.why.find('),
  }
  assert.ok(wiring.initial?.includes('nodes: applied.nodes') && wiring.locations?.includes('known.nodes.flatMap'))
  assert.ok(wiring.fallback?.includes('locations: ReadonlySet<string> = new Set()') && wiring.test?.includes("new Set(['n1'])"))
  const supplied = wiring.test.match(/new Set\(\[(.*?)\]\)/)?.[1]?.split(',')
  assert.deepEqual(supplied, ["'n1'"])
  assert.ok(wiring.live?.endsWith("missing.includes('kind'))") && /if \(left.length\) \{\s+reason = read\.why/.test(retry))

  // Try the tempting smaller patch: keep the shared score change but omit the readRatings edit.
  const extract = (body: string) => {
    const matches = body.match(/^export function readRatings\([\s\S]*?^\}/gm)
    assert.ok(matches?.length === 1 && matches[0]?.includes('const kept = needScoreOf('))
    return matches[0]
  }
  const slim = await bundle(input, reader.replace(extract(reader), () => extract(oldModel)), source('src/types.ts'))
  const invented = 'cart.ts:8'
  const payload = text({ ...score, items: [item('n1'), item(invented), item('project')] })
  const compareLocations = (api: Case['model']) => read(api, 'followUp', payload)
  const variants = { parent: compareLocations(previous), smaller: compareLocations(slim), proposed: compareLocations(model) }
  const count = (r: ReturnType<typeof read>) => r.score?.items?.filter(i => i.at === invented).length ?? 0
  assert.ok(!places.has(invented) && !variants.parent.score?.items)
  assert.deepEqual(variants.proposed.score?.items?.map(i => i.at), ['n1', 'project'])
  assert.ok(variants.smaller.score?.items?.some(i => i.at === 'n1'))
  assert.equal(count(variants.smaller), 1)

  const four = { safety: score, proof: score, visibility: score, rollback: score }
  const facts = { unproven: [], proven: 1, testsChanged: 1, high: [], undoNone: [], dataOrLoad: [], monitoring: true,
    onlyModels: false, onlyUnread: false, brokenModels: [], uncheckedModels: [], evidence: { cart: { criteria: ['coverage', ...Object.keys(four)] } } }
  async function complete(late: boolean) {
    const first = model.readReviewAnswer(JSON.stringify({ needs: { kind: 'bug-fix', scores: late ? four : { ...four, coverage: suggestion } } }), known)
    const problems = [...first.problems]
    let calls = 0
    const result = await needs.rateNeeds({ answered: first.needs, problems, facts, head: input.head, tries: 1, review: 'Cart rounding.',
      ask: async () => { calls++; return { text: text(suggestion) } } })
    assert.equal(calls, Number(late))
    assert.equal(result.notRated, undefined)
    assert.equal(result.needs?.scores.coverage?.score, score.score)
    return { calls, places: result.needs?.scores.coverage?.items?.map(i => i.at) ?? [], problems }
  }
  const first = await complete(false), later = await complete(true)
  const direct = model.readRatings(text(suggestion), ['coverage'], false)
  assert.deepEqual(first.places, ['cart.ts:7', 'n1', 'project'])
  assert.deepEqual(later.places, direct.scores.coverage?.items?.map(i => i.at))
  assert.deepEqual(later.places, ['project'])
  assert.ok(direct.why.length === 2 && direct.why.every(s => s.includes('location is not in the review')))
  assert.deepEqual([first.problems, later.problems], [[], []])
  return [
    { kind: 'runtime', label: 'Focused tests', ref: 'test/to-ten.test.ts:7–20 · local baseline',
      fact: `${passed} of ${tests.length} local runs passed across ${files.length} files before any rollbacks. The new tests failed when the shared score check was rolled back and passed when restored. Rolling back just the follow-up reader left them passing.`,
      data: { baseline: tests.map(t => ({ tests: t.tests, exit: t.exit_code })), shared, narrow } },
    { kind: 'static', label: 'Runtime footprint', ref: 'src/types.ts:640–652 · src/model.ts:971–995,1017,1068',
      fact: `Of ${modules.length} production files, ${modules.filter(m => !m.sameJavascript).length} changes executable output. Both readers send suggestions to the same score check.`,
      data: { changed, modules, calls } },
    { kind: 'runtime', label: 'Old answers', ref: 'src/model.ts:971–977 (base and head) · 1058,1085 (head)',
      fact: `${legacy.filter(r => r.unchanged).length} of ${legacy.length} reads without suggestions matched the previous version, including warnings. It accepted ${valid.length} valid reads and rejected ${invalid.length} malformed ones.`, data: legacy },
    { kind: 'runtime', label: 'Optional suggestions', ref: 'src/model.ts:977–995,1017,1068',
      fact: `${enriched.filter(r => r.sameCore).length} of ${enriched.length} reads with extra data kept the old score decision and evidence. ${kept.length} retained suggestions; ${cautions.length} produced extra warnings.`, data: enriched },
    { kind: 'static', label: 'Location handoff', ref: 'test/to-ten.test.ts:8 · src/pipeline.ts:987 · src/model.ts:1058,1102 · src/needs.ts:275–283',
      fact: `The first answer uses review locations. The follow-up test supplies ${supplied.length} known part; the actual follow-up uses an empty list. It checks warnings only if a rating is still missing.`, data: wiring },
    { kind: 'runtime', label: 'Same advice, later', ref: 'src/needs.ts:261–287 · src/model.ts:1058–1074',
      fact: `The first answer kept ${first.places.length} suggestions. After one follow-up, ${later.places.length} survived. The reader reported ${direct.why.length} location problems; the completed review reported ${later.problems.length}.`,
      data: { first, later, direct } },
    { kind: 'runtime', label: 'One edit removed', ref: 'src/model.ts:982,1058–1075 · base src/model.ts:1040–1057',
      fact: `With the old follow-up reader and new shared check, ${count(variants.smaller)} invented location got through. The proposal accepted ${count(variants.proposed)} and kept both valid suggestions.`,
      data: { places: [...places], invented, variants } },
  ]
}

export default {
  probe,
  review({ run, receipts }) {
    assert.equal(run.diff, '6576ee7f54b42f9760448bed68bf5495605b629f6b2a315ef25b3eda9eaeb234')
    assert.deepEqual([run.local.passed, run.local.failed, run.local.files.length, run.ci, run.formal], [5, 0, 4, 'unknown', 0])
    assert.deepEqual(receipts.map(r => r.label), ['Focused tests', 'Runtime footprint', 'Old answers', 'Optional suggestions',
      'Location handoff', 'Same advice, later', 'One edit removed'])
    return {
      title: 'How small can this change be?',
      problem: 'A reviewer can suggest ways to raise a score. Which changes are needed to keep the advice tied to this review without changing how scores are judged?',
      plan: [
        { check: 'Run the focused tests and undo one edit at a time.', judge: 'Decide which passing results need a stronger test.' },
        { check: 'Separate declarations from running code. Give both versions the same answers.', judge: 'Decide whether existing scores or just the attached advice changed.' },
        { check: 'Try a smaller patch, then move the same advice to a follow-up.', judge: 'Choose the smallest change that keeps valid advice and explains rejections.' },
      ],
      scale: 'At 4 lines, undo each edit and replay both routes. At 5,000+ lines, group edits by the promises they affect, test one valid and one invalid answer per route, then isolate each mismatch. List untested routes.',
      measure: '52 of 52 score decisions matched the prior version. A successful follow-up kept 1 of 3 valid suggestions.',
      verdict: 'Request a focused fix',
      reason: 'The score stayed intact. A follow-up silently lost the two suggestions tied to specific work. Removing its reader change instead let an invented location through.',
      comment: 'Please pass the same reviewed locations into follow-ups and include rejected suggestions in the review’s problems even when the score succeeds. I’d approve with a test that fills one missing score, keeps the part, line and project advice, and reports one invented line.',
      nodes: [
        { id: 'tests', label: 'What the tests detect', receipt: 0 },
        { id: 'design', label: 'What runs', receipt: 1 },
        { id: 'old', label: 'Existing scores', receipt: 2 },
        { id: 'extra', label: 'Scores with advice', receipt: 3 },
        { id: 'locations', label: 'Who supplies locations?', receipt: 4 },
        { id: 'smaller', label: 'One less change', receipt: 6 },
        { id: 'late', label: 'Advice on a follow-up', receipt: 5 },
      ],
      edges: [
        ['tests', 'design', 'exercise'], ['design', 'old', 'without advice'], ['design', 'extra', 'with advice'],
        ['extra', 'smaller', 'undo one edit'], ['extra', 'locations', 'trace callers'], ['locations', 'late', 'replay'],
      ],
      story: [
        { focus: 'tests', title: 'Which changes would the tests miss?',
          body: 'Try the local tests with the proposal, then put back one old piece at a time.',
          judgment: 'The tests depend on the shared check. They don’t settle whether the follow-up edit earns its place.' },
        { focus: 'design', title: 'Where does the author change how advice is read?',
          body: 'Compare the two production files after removing descriptions used only to check data shapes.',
          judgment: 'Keep the optional description with the reader. It documents the advice; it does not add another running check.' },
        { focus: 'old', title: 'Would older answers still get the same treatment?',
          body: 'Give both versions 20 answers through each of two routes. Include every whole score, overly long evidence and invalid numbers.',
          judgment: 'I see no reason to migrate these answers. We compared scores for test coverage and their warnings, not every review field.' },
        { focus: 'extra', title: 'Can a bad suggestion cost someone a valid score?',
          body: 'Compare six more answers through both routes. Include an unknown place, an excessive gain and advice on a perfect score.',
          judgment: 'Not in this sample. The readers can reject advice separately from the rating. Some answers kept advice and also raised warnings.' },
        { focus: 'smaller', title: 'Could we leave the follow-up reader alone?',
          body: 'In memory, restore only that reader. Offer a known part, project advice and a line outside the change.',
          judgment: 'No. Keeping the new shared check without passing locations skips the location check. The proposal blocks the invented line.' },
        { focus: 'late', title: 'Does it matter when the same advice arrives?',
          body: 'Give the proposed version advice on a part, a changed line and the project. Deliver the score immediately or in one successful follow-up.',
          judgment: 'Only project advice survived the follow-up. Unlike the direct test, the real caller supplied no reviewed locations and didn’t surface the warnings. Fix that handoff.' },
      ],
      defense: [
        ['Why not trust a passing test after removing an edit?', 'It may never challenge that edit. The follow-up test offered a known part, not an invented one. Both the proposal and the smaller patch kept the known part.'],
        ['Why care if the score is the same?', 'A number answers how well. A specific suggestion tells someone where to act. Losing it silently makes a complete rating look like all the available advice.'],
      ],
      checks: {
        tests: 'The four files cover sorting, limits on gains and first-answer locations. Add a successful follow-up with valid and invented places; the current test passes even without its reader edit.',
        ci: 'No hosted result supplied. If checks time out, rerun the four files on the exact proposed commit and obtain or rerun its required hosted checks. Leave those pending until confirmed.',
        formal: 'No TLA+ check or TLAPS proof supplied. This changes how one answer is read, not retry scheduling. Paired examples fit better than a new state model.',
        design: 'Keep one score check. Require a location list internally, even if empty, instead of copying rules into two readers or silently skipping validation.',
        release: 'This runs while reading review answers, not on each app request. Scores guide review; they are not themselves a mandatory merge gate. Check both routes before advertising complete advice.',
        escape: 'Roll back the reader changes together and rerun the old-answer cases. That stops retaining new advice; it cannot recover earlier omissions without the original answers.',
        perf: 'Skip a release benchmark for sorting at most 100 candidates per score. If large reviews slow down, measure building the changed-line list even on answers without advice.',
        scope: 'Approve reading and validating advice with the follow-up fix. The promise includes naming rejected places. Split asking for suggestions and displaying them into later changes.',
      },
    }
  },
} satisfies Take
