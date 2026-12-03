import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkMap, curate, markUnverified } from '../src/curate.ts'
import { deployAnswer } from '../src/answer.ts'
import type { Bucket, FileDiff, GraphEdge, Graph, Level, ReviewNode, Triage } from '../src/types.ts'

/** A node that is safe by default; tests say only what differs. */
function node(id: string, over: Partial<ReviewNode> = {}): ReviewNode {
  const level: Level = over.level?.current ?? 'safe'
  return {
    id,
    kind: 'function',
    symbol: id,
    path: `app/${id}.rb`,
    lines: [1, 10],
    change: 'modified',
    changed_lines: [3],
    entries: ['Ctl#a'],
    facts: {
      effect: { value: 'behaviour', evidence: 'one line changed' },
      proof: { value: 'lifecycle-observed', evidence: 'CtlTest runs it' },
      exposure: { value: 'nobody-yet', evidence: 'behind the flag' },
      undo: { value: 'flag', evidence: 'flag off' },
    },
    extras: {},
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: { floor: level, rule: 11, current: level, why: ['It is behind a condition that is off.'], if: [] },
    critical: false,
    findings: [],
    watch: null,
    questions: [],
    ...over,
  }
}

const withLevel = (current: Level, over: Partial<ReviewNode> = {}): Partial<ReviewNode> => ({
  ...over,
  level: { floor: current, rule: 3, current, why: [`No test that runs reaches these lines (${current}).`], if: [{ text: 'Add a test.', level: 'mid' }] },
})

function graph(nodes: ReviewNode[], edges: GraphEdge[] = [], truncated = false): Graph {
  return { schema: 'review-graph/1', range: 'main...x', base: 'a', head: 'b', nodes, edges, coverage: { truncated, notes: [] } }
}

function bucket(id: string, over: Partial<Bucket> = {}): Bucket {
  return { id, folder: 'app', kind: 'code', change: 'modified', paths: [], files: 0, added: 0, deleted: 0, treatment: 'scan', why: 'code', ...over }
}

function triage(buckets: Bucket[]): Triage {
  const files = buckets.reduce((sum, item) => sum + item.paths.length, 0)
  return {
    schema: 'review-triage/1',
    range: 'main...x',
    mode: 'mixed',
    description_source: 'none',
    totals: { files, added: 0, deleted: 0 },
    buckets,
    claims: [],
    plan: { steps: [], estimate_seconds: 0 },
  }
}

/** Triage whose one scan bucket holds the file of every node. */
const triageFor = (nodes: ReviewNode[]) => triage([bucket('b1', { paths: [...new Set(nodes.map((item) => item.path))], files: nodes.length })])

/** A one-hunk diff replacing `old` with `next` at `line`, with a line of context each side. */
function fileDiff(path: string, line: number, old: string, next: string): FileDiff {
  return { path, hunks: [{ oldStart: line - 1, oldLines: 3, newStart: line - 1, newLines: 3, lines: [' # before', `-${old}`, `+${next}`, ' # after'] }] }
}

const diffsFor = (nodes: ReviewNode[]) => nodes.map((item) => fileDiff(item.path, 3, `old ${item.id}`, `new ${item.id}`))

const call = (from: string, to: string, line = 5): GraphEdge => ({ from, to, relationship: 'calls', resolution: 'exact', line })

// ───────────────────────── checkMap and markUnverified ─────────────────────────

test('checkMap finds nothing wrong in a consistent map', () => {
  const nodes = [node('a'), node('b')]
  assert.deepEqual(checkMap(graph(nodes, [call('a', 'b')]), triageFor(nodes), ['app/a.rb', 'app/b.rb']), [])
})

test('checkMap reports each kind of inconsistency, with the node when there is one', () => {
  const nodes = [
    node('edge'),
    node('badfact', { facts: { ...node('x').facts, effect: { value: 'surprise' as never, evidence: 'x' } } }),
    node('safenone', { facts: { ...node('x').facts, proof: { value: 'none', evidence: 'no test' } } }),
    node('crit', { critical: true }),
  ]
  const two = triage([bucket('b1', { paths: ['app/edge.rb', 'app/both.rb'] }), bucket('b2', { paths: ['app/both.rb'] })])
  const problems = checkMap(graph(nodes, [call('edge', 'ghost')], true), two, ['app/edge.rb', 'app/missing.rb'])
  const by = (rule: string) => problems.filter((problem) => problem.rule === rule)
  assert.equal(by('edge-endpoint')[0]?.node, 'edge')
  assert.equal(by('fact-value')[0]?.node, 'badfact')
  assert.equal(by('safe-without-proof')[0]?.node, 'safenone')
  assert.equal(by('critical-not-high')[0]?.node, 'crit')
  assert.match(by('file-in-two-buckets')[0]?.text ?? '', /app\/both\.rb/)
  assert.match(by('scanned-file-without-node')[0]?.text ?? '', /app\/missing\.rb/)
  assert.equal(by('scan-truncated').length, 1)
  assert.equal(by('scan-truncated')[0]?.node, undefined)
})

test('checkMap accepts unknown for any fact and reports a diff file in no bucket', () => {
  const unknown = node('u', withLevel('high', { facts: { effect: { value: 'unknown' as never, evidence: '' }, proof: { value: 'unknown', evidence: '' }, exposure: { value: 'everyone', evidence: '' }, undo: { value: 'unknown' as never, evidence: '' } } }))
  const problems = checkMap(graph([unknown]), triageFor([unknown]), ['app/u.rb'], ['app/u.rb', 'docs/lost.md'])
  assert.deepEqual(problems.map((problem) => problem.rule), ['file-in-no-bucket'])
})

test('markUnverified marks the node with the reason, drops nothing and leaves the input alone', () => {
  const nodes = [node('a'), node('b', { critical: true })]
  const source = graph(nodes)
  const marked = markUnverified(source, checkMap(source, triageFor(nodes), []))
  assert.equal(marked.nodes.length, 2)
  assert.match(marked.nodes[1]?.unverified ?? '', /critical/)
  assert.equal(marked.nodes[0]?.unverified, undefined)
  assert.equal(source.nodes[1]?.unverified, undefined)
})

// ───────────────────────── curate: one node, one unit ─────────────────────────

test('a single node becomes a unit with every field, a claim title, and code trimmed to its lines', () => {
  const a = node('round_money', withLevel('high', {
    critical: true,
    sensitive: ['money'],
    facts: { ...node('x').facts, proof: { value: 'none', evidence: 'no test executes line 3' }, exposure: { value: 'everyone', evidence: 'no condition' }, undo: { value: 'rollback', evidence: 'revert' } },
    findings: [{ rule: 'x', text: 'It is on a money path.', by: 'model' }],
    questions: [{ text: 'Is it meant?', why: 'no description' }],
    lines: [2, 4],
  }))
  const diff: FileDiff = { path: a.path, hunks: [{ oldStart: 1, oldLines: 7, newStart: 1, newLines: 7, lines: [' 1', ' def round_money', '-  old', '+  new', ' end', ' 6', ' 7', ' 8'] }] }
  const caller = node('job', { path: 'app/job.rb', lines: [1, 5], entries: ['Job#perform'] })
  const text = ['def perform', '  a = 1', '  round_money(x)', '  b = 2', 'end'].join('\n')
  const result = curate({
    graph: graph([a, caller], [call('job', 'round_money', 3)]),
    triage: triageFor([a, caller]),
    diffs: [diff],
    source: (path, side) => (path === 'app/job.rb' && side === 'head' ? text : null),
  })
  const unit = result.units.find((item) => item.nodes.includes('round_money'))!
  assert.equal(unit.title, '`round_money`: no test shows it')
  assert.equal(unit.level, 'high')
  assert.equal(unit.critical, true)
  assert.equal(unit.grouping, 'single')
  assert.match(unit.where, /Ctl#a/)
  assert.equal(unit.code[0]?.path, 'app/round_money.rb')
  assert.equal(unit.code[0]?.diff, ' def round_money\n-  old\n+  new\n end')
  assert.equal(unit.code[1]?.path, 'app/job.rb')
  assert.match(unit.code[1]?.diff ?? '', /round_money\(x\)/)
  assert.match(unit.code[1]?.why ?? '', /caller/)
  assert.deepEqual(unit.would_change, [{ text: 'Add a test.', level: 'mid' }])
  assert.deepEqual(unit.why_level, ['No test that runs reaches these lines (high).', 'It is on a money path.'])
  assert.equal(unit.reading_minutes, 2)
  assert.deepEqual(unit.questions, [{ text: 'Is it meant?', why: 'no description' }])
})

test('a node the map marked unverified is its own unit with the reason, at least mid and never high for that alone', () => {
  const a = node('a')
  const odd = node('odd', { critical: true })
  const nodes = [a, odd]
  const result = curate({ graph: graph(nodes), triage: triageFor(nodes), diffs: diffsFor(nodes) })
  const unit = result.units.find((item) => item.nodes.includes('odd'))!
  assert.equal(unit.level, 'mid')
  assert.match(unit.unverified ?? '', /critical/)
  assert.match(unit.why_level[0] ?? '', /Unverified/)
  assert.equal(result.units.find((item) => item.nodes.includes('a'))?.level, 'safe')
})

test('safe units say not assessed for watch; mid and high carry a watch', () => {
  const nodes = [node('s'), node('m', withLevel('mid'))]
  const result = curate({ graph: graph(nodes), triage: triageFor(nodes), diffs: diffsFor(nodes) })
  assert.equal(result.units.find((item) => item.level === 'safe')?.watch, 'not assessed')
  const mid = result.units.find((item) => item.level === 'mid')!
  assert.notEqual(mid.watch, 'not assessed')
  assert.equal(mid.reading_minutes, 1)
  assert.equal(result.units.find((item) => item.level === 'safe')?.reading_minutes, 0.5)
})

test('tests are never units', () => {
  const nodes = [node('a'), node('a_test', { kind: 'test', path: 'test/a_test.rb' })]
  const result = curate({ graph: graph(nodes), triage: triageFor(nodes), diffs: diffsFor(nodes) })
  assert.deepEqual(result.units.flatMap((item) => item.nodes), ['a'])
})

// ───────────────────────── grouping ─────────────────────────

test('a definition takes the private helpers changed with it and reached only through it', () => {
  const owner = node('owner', { path: 'app/s.rb', lines: [1, 10], entries: ['Ctl#a'] })
  const helper = node('helper', { path: 'app/s.rb', lines: [12, 20], entries: ['Ctl#a'] })
  const shared = node('shared', { path: 'app/s.rb', lines: [22, 30], entries: ['Ctl#a'] })
  const other = node('other', { path: 'app/o.rb' })
  const nodes = [owner, helper, shared, other]
  const edges = [call('owner', 'helper'), call('owner', 'shared'), call('other', 'shared')]
  const result = curate({ graph: graph(nodes, edges), triage: triageFor(nodes), diffs: [] })
  const unit = result.units.find((item) => item.nodes.includes('owner'))!
  assert.deepEqual(unit.nodes, ['owner', 'helper'])
  assert.equal(unit.grouping, 'definition-with-helpers')
  assert.deepEqual(unit.members?.map((member) => member.node), ['owner', 'helper'])
  assert.ok(result.units.some((item) => item.nodes.length === 1 && item.nodes[0] === 'shared'))
  assert.equal(result.attention.nodes_collapsed, 1)
})

test('a helper that is critical, or at another level, is not folded into its owner', () => {
  const owner = node('owner', { path: 'app/s.rb' })
  const helper = node('helper', withLevel('high', { path: 'app/s.rb' }))
  const nodes = [owner, helper]
  const result = curate({ graph: graph(nodes, [call('owner', 'helper')]), triage: triageFor(nodes), diffs: [] })
  assert.equal(result.units.length, 2)
})

test('identical hunks across many sites make one mechanical unit that shows three sites', () => {
  const sites = ['a', 'b', 'c', 'd', 'e'].map((id) => node(`site_${id}`, { entries: [`Ctl#${id}`] }))
  const diffs = sites.map((item) => fileDiff(item.path, 3, `use_${item.id}(1)`, `use_${item.id}(2)`))
  const result = curate({ graph: graph(sites), triage: triageFor(sites), diffs })
  assert.equal(result.units.length, 1)
  const unit = result.units[0]!
  assert.equal(unit.grouping, 'mechanical')
  assert.equal(unit.code.length, 3)
  assert.equal(unit.members?.length, 5)
  assert.equal(unit.represents?.nodes, 5)
  assert.equal(result.attention.nodes_collapsed, 4)
})

test('a site whose hunk differs leaves the mechanical group', () => {
  const sites = ['a', 'b', 'c', 'd', 'e'].map((id) => node(`site_${id}`))
  const diffs = sites.map((item) => fileDiff(item.path, 3, `use_${item.id}(1)`, item.id === 'site_e' ? 'something_else' : `use_${item.id}(2)`))
  const result = curate({ graph: graph(sites), triage: triageFor(sites), diffs })
  const group = result.units.find((item) => item.grouping === 'mechanical')!
  assert.equal(group.nodes.length, 4)
  assert.equal(result.units.length, 2)
})

test('a group that mixes levels is split by level', () => {
  const sites = ['a', 'b', 'c', 'd', 'e'].map((id) => node(`site_${id}`, id === 'e' ? withLevel('mid') : {}))
  const diffs = sites.map((item) => fileDiff(item.path, 3, `use_${item.id}(1)`, `use_${item.id}(2)`))
  const result = curate({ graph: graph(sites), triage: triageFor(sites), diffs })
  assert.deepEqual(result.units.map((item) => item.level).sort(), ['mid', 'safe'])
})

// ───────────────────────── buckets and file-level ─────────────────────────

test('a translation bucket is one unit with its checks and counts', () => {
  const translation = bucket('b4', { folder: 'config/locales', kind: 'translation', treatment: 'sample', paths: ['config/locales/en.yml', 'config/locales/fr.yml', 'config/locales/de.yml'], files: 3, added: 66, sample: { read: ['config/locales/en.yml'], trusted: 2 }, checks: [{ name: 'every locale has every key', passed: true, detail: 'all 3 locales hold 22 keys' }] })
  const a = node('a')
  const result = curate({ graph: graph([a]), triage: triage([bucket('b1', { paths: ['app/a.rb'] }), translation]), diffs: diffsFor([a]) })
  const unit = result.units.find((item) => item.grouping === 'bucket')!
  assert.equal(unit.level, 'safe')
  assert.equal(unit.critical, false)
  assert.deepEqual(unit.buckets, ['b4'])
  assert.equal(unit.represents?.files, 3)
  assert.match(unit.why_level.join(' '), /every locale has every key/)
  assert.equal(result.attention.files_sampled, 1)
  assert.equal(result.map, 'node-level')
})

test('a failed breaking check makes the bucket high and critical, and a check that could not run is worth a look, not a risk', () => {
  const make = (passed: boolean | null, breaks: boolean) => bucket('b4', { kind: 'translation', treatment: 'sample', paths: ['a.yml'], files: 1, checks: [{ name: 'keys', passed, detail: 'fr lacks 2 keys', breaks }] })
  const a = node('a')
  const run = (item: Bucket) => curate({ graph: graph([a]), triage: triage([bucket('b1', { paths: ['app/a.rb'] }), item]), diffs: [] }).units.find((u) => u.grouping === 'bucket')!
  const failed = run(make(false, true))
  assert.deepEqual([failed.level, failed.critical], ['high', true])
  const unrun = run(make(null, false))
  assert.deepEqual([unrun.level, unrun.critical], ['mid', false])
})

test('a new code file the scan found no definition in is a unit of its own that says nothing in it was checked, at mid: it cannot break what runs today', () => {
  const helper = node('link', { path: 'app/helpers/posts_helper.rb', ...withLevel('mid') })
  const code = bucket('b1', { folder: 'app/helpers', paths: [helper.path], files: 1 })
  const scripts = bucket('b2', { folder: 'bin', change: 'added', paths: ['bin/report'], files: 1, added: 3 })
  const head = '#!/usr/bin/env ruby\n\nputs Report.new.run\n'
  const diff: FileDiff = { path: 'bin/report', hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 3, lines: head.trimEnd().split('\n').map((line) => `+${line}`) }] }
  const result = curate({
    graph: graph([helper]),
    triage: triage([code, scripts]),
    diffs: [diff],
    scannedFiles: [helper.path, 'bin/report'],
    source: (path, side) => (path === 'bin/report' && side === 'head' ? head : null),
  })
  assert.deepEqual(result.units.map((unit) => [unit.level, unit.nodes.length]), [['mid', 1], ['mid', 0]])
  const unit = result.units[1]!
  assert.equal(unit.title, '`bin/report` is new and was not checked: the search tool found no definition in it')
  assert.deepEqual(unit.why_level, [
    'It is a new file, so nothing that runs today changes because of it.',
    'The search tool found no definition in this file, so nothing in it was checked: none of the four facts, and no test was run for it.',
  ])
  assert.equal(unit.what, '3 lines added and 0 removed that this review did not read. Read the file yourself.')
  assert.deepEqual([unit.grouping, unit.buckets, unit.represents], ['bucket', ['b2'], { files: 1, lines: 3 }])
  assert.deepEqual([unit.facts.proof.value, unit.unverified], ['unknown', 'the search tool found no definition in bin/report'])
  assert.equal(unit.code[0]?.path, 'bin/report')
  assert.match(unit.code[0]?.diff ?? '', /puts Report\.new\.run/)
})

test('an unread file is mid whatever it is: not having read it is no sign that it breaks, and its words say it was not checked', () => {
  const helper = node('link', { path: 'app/helpers/posts_helper.rb', ...withLevel('safe') })
  const changed = (path: string): FileDiff => ({ path, hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' start', '-run_old', '+run_new'] }] })
  const run = (path: string, runsInRequest: boolean) => {
    const code = bucket('b1', { folder: 'app', paths: [helper.path, path], files: 2 })
    const result = curate({ graph: graph([helper]), triage: triage([code]), diffs: [changed(path)], scannedFiles: code.paths, runsInRequest: () => runsInRequest })
    return result.units.find((unit) => unit.nodes.length === 0)!
  }
  const inRequest = run('app/middleware/throttle', true)
  assert.deepEqual([inRequest.level, inRequest.title], ['mid', '`app/middleware/throttle` changed and was not checked: the search tool found no definition in it'])
  assert.equal(inRequest.why_level[0], 'It changes code that was already there, where a request can run it. Nothing found says it breaks; nothing was checked either.')
  const script = run('bin/deploy-notes', false)
  assert.equal(script.level, 'mid')
  assert.equal(script.why_level[0], 'It does not run in a request, a job or a consumer.')
})

test('a code file with no definition found makes no unit when only comments and blank lines changed in it', () => {
  const helper = node('link', { path: 'app/helpers/posts_helper.rb', ...withLevel('mid') })
  const code = bucket('b1', { folder: 'app', paths: [helper.path, 'app/models/cart.rb'], files: 2 })
  const diff: FileDiff = { path: 'app/models/cart.rb', hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: ['+# frozen_string_literal: true', '-# an old note', ' ', ' class Cart'] }] }
  const texts: Record<string, string> = { head: '# frozen_string_literal: true\n\nclass Cart\nend\n', base: '# an old note\n\nclass Cart\nend\n' }
  const result = curate({ graph: graph([helper]), triage: triage([code]), diffs: [diff], scannedFiles: code.paths, source: (path, side) => (path === 'app/models/cart.rb' ? texts[side]! : null) })
  assert.deepEqual(result.units.map((unit) => unit.nodes), [['link']])
})

test('a code change with no nodes is a scan failure', () => {
  const code = bucket('b1', { paths: ['app/a.rb'], files: 1 })
  assert.throws(() => curate({ graph: graph([]), triage: triage([code]), diffs: [] }), /scan failure/)
})

test('a code file whose change is only comments, or only blank lines, has no node and no unit, and is no scan failure', () => {
  const cases: [string, FileDiff, Record<'head' | 'base', string>][] = [
    ['comments', { path: 'app/models/cart.rb', hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-# an old note', '+# a new note'] }] }, { base: '# an old note\nclass Cart\nend\n', head: '# a new note\nclass Cart\nend\n' }],
    ['blank lines', { path: 'app/models/cart.rb', hunks: [{ oldStart: 1, oldLines: 0, newStart: 2, newLines: 1, lines: ['+'] }] }, { base: 'class Cart\nend\n', head: 'class Cart\n\nend\n' }],
  ]
  for (const [what, diff, texts] of cases) {
    const code = bucket('b1', { paths: [diff.path], files: 1 })
    const result = curate({ graph: graph([]), triage: triage([code]), diffs: [diff], scannedFiles: code.paths, source: (path, side) => (path === diff.path ? texts[side] : null) })
    assert.deepEqual(result.units, [], what)
  }
})

test('lines that run changed with no node holding them is still a scan failure, and it names the file and never guesses a wrong root', () => {
  const code = bucket('b1', { paths: ['app/a.rb'], files: 1 })
  const texts: Record<'head' | 'base', string> = { base: 'class A\n  def a\n    1\n  end\nend\n', head: 'class A\n  def a\n    2\n  end\nend\n' }
  const input = { graph: graph([]), triage: triage([code]), diffs: [fileDiff('app/a.rb', 3, '    1', '    2')], scannedFiles: code.paths, source: (_path: string, side: 'head' | 'base') => texts[side] }
  assert.throws(() => curate(input), (error: Error) => /^scan failure: lines that run changed in `app\/a\.rb`/.test(error.message) && !/wrong root/.test(error.message))
  assert.throws(
    () => curate({ ...input, unparsed: ['app/a.rb'] }),
    (error: Error) => error.message === 'scan failure: agentic-search has no parser for `app/a.rb`, so what changed in it could not be mapped',
  )
})

test('a scan that could not run is the failure named, with its own reason and the files it could not map, never a file to blame', () => {
  const code = bucket('b1', { paths: ['app/a.rb', 'app/b.rb'], files: 2 })
  const texts: Record<'head' | 'base', string> = { base: 'class A\n  def a\n    1\n  end\nend\n', head: 'class A\n  def a\n    2\n  end\nend\n' }
  const diffs = ['app/a.rb', 'app/b.rb'].map((path) => fileDiff(path, 3, '    1', '    2'))
  assert.throws(
    () => curate({ graph: graph([]), triage: triage([code]), diffs, scannedFiles: code.paths, source: (_path, side) => texts[side], scanFailed: 'agentic-search is not installed.' }),
    (error: Error) => error.message === 'scan failure: the scan could not run (agentic-search is not installed), so `app/a.rb`, `app/b.rb` could not be mapped',
  )
})

test('a change with no code gets units from buckets with map file-level', () => {
  const docsOnly = triage([
    bucket('b1', { folder: 'config', kind: 'config', paths: ['config/a.yml'], files: 1, added: 2, deleted: 1 }),
    bucket('b2', { folder: 'docs', kind: 'docs', treatment: 'skip', paths: ['docs/a.md'], files: 1 }),
  ])
  const result = curate({ graph: graph([]), triage: docsOnly, diffs: [fileDiff('config/a.yml', 3, 'a: 1', 'a: 2')] })
  assert.equal(result.map, 'file-level')
  assert.equal(result.units.length, 1)
  assert.equal(result.units[0]?.grouping, 'bucket')
  assert.equal(result.units[0]?.code[0]?.path, 'config/a.yml')
  assert.equal(result.attention.files_skipped, 1)
})

// ───────────────────────── order, parts, invariants ─────────────────────────

test('inside a level units go by path order, then sensitive names, then path', () => {
  const caller = node('caller', { entries: ['Ctl#a'] })
  const deep = node('deep', { entries: ['Ctl#a'] })
  const sensitive = node('sens', { entries: ['Ctl#a'], sensitive: ['money'] })
  const plain = node('plain', { entries: ['Ctl#a'] })
  const nodes = [deep, plain, sensitive, caller]
  const edges = [call('caller', 'deep'), call('caller', 'sens'), call('caller', 'plain')]
  const result = curate({ graph: graph(nodes, edges), triage: triageFor(nodes), diffs: [] })
  assert.deepEqual(result.units.map((item) => item.nodes[0]), ['caller', 'sens', 'deep', 'plain'])
  assert.deepEqual(result.units.map((item) => item.id), ['u1', 'u2', 'u3', 'u4'])
  assert.ok(result.units[0]!.story_order < result.units[1]!.story_order)
})

test('every node in one unit, worst level, same shape, parts past nine', () => {
  const levels: Level[] = ['high', 'mid', 'safe']
  const nodes = Array.from({ length: 12 }, (_, index) => {
    const level = levels[index % 3]!
    return node(`n${index}`, withLevel(level, { entries: [`Ctl#e${index % 3}`], critical: level === 'high' && index === 0 }))
  })
  const tests = node('t1', { kind: 'test', path: 'test/t1.rb' })
  const unverified = node('bad', { critical: true, entries: ['Ctl#e0'] })
  const all = [...nodes, tests, unverified]
  const distinct = all.map((item, index) => fileDiff(item.path, 3, `value ${index}`, `value ${index + 100}`))
  const result = curate({ graph: graph(all), triage: triageFor(all), diffs: distinct })

  const placed = result.units.flatMap((unit) => unit.nodes)
  const expected = all.filter((item) => item.kind !== 'test').map((item) => item.id).sort()
  assert.deepEqual([...placed].sort(), expected)
  assert.equal(new Set(placed).size, placed.length)

  const rank = { safe: 0, mid: 1, high: 2 }
  const effective = (id: string) => (id === 'bad' ? 'mid' : all.find((item) => item.id === id)!.level!.current)
  for (const unit of result.units) {
    const worst = unit.nodes.map(effective).reduce((a, b) => (rank[a as Level] >= rank[b as Level] ? a : b))
    assert.equal(unit.level, worst)
    if (unit.critical) assert.equal(unit.level, 'high')
  }

  const required = ['id', 'title', 'level', 'critical', 'nodes', 'grouping', 'story_order', 'where', 'what', 'code', 'facts', 'why_level', 'would_change', 'watch', 'questions', 'reading_minutes']
  for (const unit of result.units) {
    assert.deepEqual(Object.keys(unit).filter((key) => required.includes(key)), required)
    assert.deepEqual(Object.keys(unit.facts), ['effect', 'proof', 'exposure', 'undo'])
    assert.ok(unit.code.every((shown) => shown.diff.split('\n').length <= 40))
  }

  assert.equal(result.units.length, 13)
  assert.equal(result.attention.parts, 2)
  const perPart = new Map<number, number>()
  for (const unit of result.units) perPart.set(unit.part!, (perPart.get(unit.part!) ?? 0) + 1)
  assert.ok([...perPart.values()].every((count) => count <= 9))
  assert.deepEqual([...perPart.keys()].sort(), [1, 2])
  assert.equal(result.attention.units, 13)
  assert.equal(result.attention.reading_minutes, result.units.reduce((sum, unit) => sum + unit.reading_minutes, 0))
})

test('a mechanical bucket from triage takes the worst level of the sites it read, as one unit', () => {
  const read = ['app/a.rb', 'app/f.rb', 'app/j.rb']
  const paths = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((name) => `app/${name}.rb`)
  const mechanical = bucket('b1', { paths, files: paths.length, treatment: 'sample', why: '10 files with the same edit', sample: { read, trusted: 7 } })
  const sites = [node('a', withLevel('mid', { path: 'app/a.rb', bucket: 'b1' })), node('f', { path: 'app/f.rb', bucket: 'b1' }), node('j', withLevel('mid', { path: 'app/j.rb', bucket: 'b1' }))]
  const units = curate({ graph: graph(sites), triage: triage([mechanical]), diffs: diffsFor(sites) })
  assert.equal(units.units.length, 1)
  const [unit] = units.units
  assert.equal(unit!.level, 'mid')
  assert.equal(unit!.grouping, 'bucket')
  assert.deepEqual([...unit!.nodes].sort(), ['a', 'f', 'j'])
  assert.equal(unit!.facts.proof.value, 'lifecycle-observed')
})

test('a unit says where it is reached from and what changed in short, plain sentences', () => {
  // The scan names the action as an entry point, and its path names it again: it is said once, without its kind.
  const show = node('show', { symbol: 'ErrorsController#show', path: 'app/controllers/errors_controller.rb', lines: [2, 13], changed_lines: [9, 10, 11, 12], entries: ['ErrorsController#show (controller)', 'ErrorsController#show'], ...withLevel('high') })
  const added = node('count', { symbol: 'Cart#count', change: 'added', changed_lines: [4, 5], entries: [] })
  const result = curate({ graph: graph([show, added]), triage: triageFor([show, added]), diffs: [] })
  const unitOf = (id: string) => result.units.find((unit) => unit.nodes.includes(id))!
  assert.deepEqual([unitOf('show').where, unitOf('show').what], ['Reached from ErrorsController#show.', 'Changes 4 lines in `show`.'])
  assert.deepEqual([unitOf('count').where, unitOf('count').what], ['No route, job or command was found that leads to it.', 'Adds `count`, 2 lines.'])
})

test('where a unit is reached from says what was looked at: the origin and its way, only tests, none within so many calls, or not looked for', () => {
  const step = (symbol: string) => ({ symbol, path: `app/${symbol}.rb`, line: 1 })
  const origin = { kind: 'controller', label: 'GET /topics/:id', exact: true, by: 'scan' as const, symbol: 'TopicsController#show', hops: 3, chain: [step('TopicsController#show'), step('render_post'), step('escape')] }
  const cases: [ReviewNode['runs_from'], string][] = [
    [{ found: 'origins', origins: [origin], more: 2 }, 'Reached from GET /topics/:id (TopicsController#show), through render_post and escape, and 2 more ways in.'],
    [{ found: 'origins', origins: [{ ...origin, label: 'showTopic', symbol: 'showTopic', hops: 2, chain: [step('showTopic'), step('renderPost')] }] }, 'Reached from showTopic, through renderPost.'],
    // A way in the scan is not sure of says so, never reads as a fact.
    [{ found: 'origins', origins: [{ ...origin, kind: 'handler', label: 'review.prepare', symbol: 'reviewHandlers', exact: false, by: 'scan', hops: 1, chain: [step('reviewHandlers')] }] }, 'Reached from review.prepare (reviewHandlers, likely).'],
    [{ found: 'origins', origins: [origin, { ...origin, label: 'showTopic', symbol: 'showTopic', exact: false, by: 'path' }] }, 'Reached from GET /topics/:id (TopicsController#show), through render_post and escape, and from showTopic (likely), through render_post and escape.'],
    // Each way in has its own way through, the nearest first.
    [
      {
        found: 'origins',
        origins: [
          { ...origin, kind: 'handler', label: 'review.prepare', symbol: 'handlers', hops: 2, chain: [step('handlers'), step('prepareReview')] },
          { ...origin, label: 'GET /reviews/:id', symbol: 'showReview', hops: 2, chain: [step('showReview'), step('findReview')] },
          { ...origin, kind: 'mailer', label: 'ReviewMailer#scored', symbol: 'ReviewMailer#scored', hops: 1, chain: [step('ReviewMailer#scored')] },
        ],
      },
      'Reached from review.prepare (handlers), through prepareReview, from GET /reviews/:id (showReview), through findReview, and from ReviewMailer#scored.',
    ],
    // The route line a request comes in by is no definition the way passes through.
    [{ found: 'origins', origins: [{ ...origin, kind: 'route', hops: 2, chain: [{ ...step('GET /topics/:id'), door: true }, step('TopicsController#show')] }] }, 'Reached from GET /topics/:id (TopicsController#show).'],
    // A listener is said by its event, and a call expression is no name to give beside a label.
    [{ found: 'origins', origins: [{ ...origin, kind: 'listener', label: 'sync', symbol: "bus.on('sync', (id) => syncReviews(id))", exact: false, hops: 1, chain: [step('bus.on')] }] }, 'Reached from the sync event (likely).'],
    [{ found: 'origins', origins: [{ ...origin, kind: 'route', label: 'GET /reviews/:id/sync', symbol: "app.get('/reviews/:id/sync', (req, res) => res.json(sync(req.params.id)))", hops: 1, chain: [step('app.get')] }] }, 'Reached from GET /reviews/:id/sync.'],
    [{ found: 'only-tests', tests: 3 }, 'Only tests call it.'],
    [{ found: 'none', hops: 0, why: 'The scan found nothing that calls it.' }, 'The scan found nothing that calls it.'],
    [{ found: 'none', hops: 4, top: 'Helper#x', why: '' }, 'The scan found no route, job or command within 4 calls of it: the way out stops at Helper#x.'],
    [{ found: 'none', hops: 6, stopped: 'limit', why: '' }, 'The scan found no route, job or command within 6 calls of it, and the search stopped there.'],
    [{ found: 'not-looked', why: 'It is removed, so nothing is left to call.' }, 'It is removed, so nothing is left to call.'],
  ]
  for (const [runsFrom, where] of cases) {
    const part = node('part', { entries: [], runs_from: runsFrom, ...withLevel('mid') })
    assert.equal(curate({ graph: graph([part]), triage: triageFor([part]), diffs: [] }).units[0]!.where, where)
  }
})

test('tests that passed only in CI, and callers not all listed, are fact values of their own: the title says CI ran the tests, and safe still needs a test hobkin ran', () => {
  const facts = { ...node('x').facts, proof: { value: 'ci-passed' as const, evidence: 'CI passed at this commit' }, exposure: { value: 'not-established' as const, evidence: 'the caller list is incomplete' }, undo: { value: 'rollback' as const, evidence: 'revert' } }
  const ci = node('total', withLevel('mid', { facts }))
  assert.deepEqual(checkMap(graph([ci]), triageFor([ci]), ['app/total.rb']), [])
  assert.equal(curate({ graph: graph([ci]), triage: triageFor([ci]), diffs: [] }).units[0]!.title, '`total`: its tests passed in CI at this commit, and hobkin did not run them')
  const safe = node('safe', { facts })
  assert.deepEqual(checkMap(graph([safe]), triageFor([safe]), ['app/safe.rb']).map((problem) => problem.rule), ['safe-without-proof'])
})

test('a part the scan found no caller for, that other changed code calls, says so and that no route, job or command leads to it', () => {
  const none = { found: 'none' as const, hops: 0, why: 'The scan found nothing that calls it.' }
  const part = node('part', { entries: [], runs_from: none, ...withLevel('mid') })
  const caller = node('caller', { entries: [], runs_from: none, ...withLevel('mid') })
  const result = curate({ graph: graph([part, caller], [call('caller', 'part')]), triage: triageFor([part, caller]), diffs: [] })
  const whereOf = (id: string) => result.units.find((unit) => unit.nodes.includes(id))!.where
  assert.equal(whereOf('part'), 'Other changed code calls it. No route, job or command was found that leads to it.')
  assert.equal(whereOf('caller'), 'The scan found nothing that calls it.', 'calling other changed code is no caller of its own')
})

test('runs_from, tests and zone change a unit only in where it is reached from: a graph without them reads as it did', () => {
  const plain = [node('a', { entries: [], ...withLevel('mid') }), node('b', { ...withLevel('high') })]
  const told = plain.map((part) => ({ ...part, runs_from: { found: 'none' as const, hops: 2, why: '' }, tests: [{ path: 'test/a_test.rb', relation: 'before' as const, found: 'scan' as const, lifecycle: false }], zone: '-/model/a' }))
  const before = curate({ graph: graph(plain), triage: triageFor(plain), diffs: [] })
  const after = curate({ graph: { ...graph(told), zones: [{ id: '-/model/a', layer: 'model', subject: 'a', label: 'Models · A' }] }, triage: triageFor(told), diffs: [] })
  const without = (units: typeof before.units) => units.map(({ where: _where, ...rest }) => rest)
  assert.deepEqual(without(after.units), without(before.units))
  assert.deepEqual(before.units.map((unit) => unit.where), ['Reached from Ctl#a.', 'No route, job or command was found that leads to it.'])
})

test('a title says what is known about whether the change works, and never that code changes behaviour: that is what a change is', () => {
  const titled = (proof: 'isolated' | 'lifecycle' | 'lifecycle-observed', exposure: 'everyone' | 'nobody-yet' = 'everyone') => {
    const a = node('link_user_tags', withLevel('mid', { facts: { ...node('x').facts, proof: { value: proof, evidence: '' }, exposure: { value: exposure, evidence: '' } } }))
    return curate({ graph: graph([a]), triage: triageFor([a]), diffs: [] }).units[0]!.title
  }
  assert.equal(titled('isolated'), '`link_user_tags`: tests that call it directly fail without the change')
  assert.equal(titled('lifecycle'), '`link_user_tags`: a test goes through a request to it')
  assert.equal(titled('lifecycle-observed', 'nobody-yet'), '`link_user_tags` runs for nobody yet, and a test added with it goes through a request to it')
})

test('the lines of a new file that run as it loads are one unit, and its definitions stay their own', () => {
  const loads = (id: string, line: number): ReviewNode => node(id, {
    kind: 'general', symbol: id, path: 'bin/report', lines: [line, line], change: 'added', changed_lines: [line], entries: [],
    facts: { ...node('x').facts, effect: { value: 'load', evidence: 'declaration changed' }, proof: { value: 'not-applicable', evidence: '' }, exposure: { value: 'at-load', evidence: '' }, undo: { value: 'rollback', evidence: '' } },
    level: { floor: 'mid', rule: 9, current: 'mid', why: ['It takes effect at load, or adds to the schema.'], if: [] },
  })
  const run = node('run', { path: 'bin/report', lines: [6, 9], change: 'added', changed_lines: [6, 7, 8, 9], entries: [], ...withLevel('mid') })
  const nodes = [loads('require json', 2), loads('require time', 3), loads('MAX_BYTES', 4), run]
  const scripts = bucket('b1', { folder: 'bin', change: 'added', paths: ['bin/report'], files: 1, added: 9 })
  const text = ['#!/usr/bin/env ruby', 'require "json"', 'require "time"', 'MAX_BYTES = 2', '', 'def run(args)', '  a = 1', '  puts a', 'end']
  const diff: FileDiff = { path: 'bin/report', hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 9, lines: text.map((line) => `+${line}`) }] }
  const result = curate({ graph: graph(nodes), triage: triage([scripts]), diffs: [diff], scannedFiles: ['bin/report'] })

  assert.deepEqual(result.units.map((unit) => unit.nodes.join(',')).sort(), ['require json,require time,MAX_BYTES', 'run'])
  const setup = result.units.find((unit) => unit.nodes.length === 3)!
  assert.deepEqual([setup.level, setup.grouping, setup.represents], ['mid', 'new-file-setup', { nodes: 3 }])
  assert.equal(setup.title, '`bin/report` is new: 3 lines run as it loads')
  assert.equal(setup.what, 'New file. These run once, when it loads: `require json`, `require time` and `MAX_BYTES`.')
  assert.deepEqual(setup.members?.map((member) => member.what), ['runs as the file loads', 'runs as the file loads', 'runs as the file loads'])
  assert.match(setup.code[0]?.diff ?? '', /require "json"/)

  // In a file that was already there, each such line is a change to what loads today, and stays a unit of its own.
  const changed: FileDiff = { path: 'bin/report', hunks: [{ oldStart: 2, oldLines: 2, newStart: 2, newLines: 3, lines: ['-require "yaml"', '+require "json"', '+require "time"', ' MAX_BYTES = 2'] }] }
  const existing = [loads('require json', 2), loads('require time', 3)].map((item) => ({ ...item, change: 'modified' as const }))
  assert.equal(curate({ graph: graph(existing), triage: triage([{ ...scripts, change: 'modified' }]), diffs: [changed], scannedFiles: ['bin/report'] }).units.length, 2)
})

test('a node is in one unit only: a helper folds into its only caller, and a call the scan wrote twice does not turn the caller into the helper', () => {
  const load = node('loadOlderMessages', { path: 'app/javascript/controllers/irc_controller.js', lines: [236, 266], ...withLevel('mid') })
  const prepend = node('prependOlderMessages', { path: load.path, lines: [268, 288], ...withLevel('mid') })
  // The scan's two edges for one call, as stored for a real review: both run from the caller to the callee.
  const edges: GraphEdge[] = [
    { from: load.id, to: prepend.id, relationship: 'calls', resolution: 'exact', line: 256 },
    { from: load.id, to: prepend.id, relationship: 'called_by', resolution: 'exact', line: 256 },
  ]
  const { units } = curate({ graph: graph([load, prepend], edges), triage: triageFor([load, prepend]), diffs: [] })
  assert.deepEqual(units.map((unit) => [unit.grouping, unit.nodes]), [['definition-with-helpers', [load.id, prepend.id]]])
  assert.deepEqual(units[0]!.members?.map((member) => member.what), ['the definition', 'a helper changed with it'])
})

test('two definitions that call each other are not each the helper of the other', () => {
  const a = node('ping', { path: 'app/a.rb', lines: [1, 5], ...withLevel('mid') })
  const b = node('pong', { path: 'app/a.rb', lines: [7, 11], ...withLevel('mid') })
  const edges: GraphEdge[] = [
    { from: a.id, to: b.id, relationship: 'calls', resolution: 'exact', line: 3 },
    { from: b.id, to: a.id, relationship: 'calls', resolution: 'exact', line: 9 },
  ]
  const { units } = curate({ graph: graph([a, b], edges), triage: triageFor([a, b]), diffs: [] })
  const seen = units.flatMap((unit) => unit.nodes)
  assert.deepEqual([...seen].sort(), [a.id, b.id].sort(), 'each node once')
})

test('a change to CI or to a bot is worth a look and never a risk: it does not run in production', () => {
  const ci = bucket('b1', { folder: '.github', kind: 'config', paths: ['.github/dependabot.yml'], files: 1, added: 14, why: 'configuration' })
  const [unit] = curate({ graph: graph([]), triage: triage([ci]), diffs: [] }).units
  assert.deepEqual([unit!.level, unit!.critical], ['mid', false])
  assert.equal(unit!.title, '`.github`: 1 file that sets up CI or a bot changed, and it does not run in production')
  assert.deepEqual(unit!.why_level, [
    'It changes how the repository is checked or kept up to date on GitHub, not what runs in production: it cannot break what is deployed.',
    'Nothing here could run it. Its first run on GitHub shows whether it works.',
  ])
  assert.deepEqual(deployAnswer([unit!]), { deploy: 'safe', why: 'Nothing found that breaks. Worth a look: `.github`: 1 file that sets up CI or a bot changed, and it does not run in production.' })

  // A workflow beside it is the same kind of file. A file that runs in production in the same folder is not.
  const mixed = bucket('b2', { folder: '.github', kind: 'config', paths: ['.github/workflows/ci.yml', 'config/puma.rb'], files: 2, why: 'configuration' })
  assert.doesNotMatch(curate({ graph: graph([]), triage: triage([mixed]), diffs: [] }).units[0]!.title, /CI or a bot/)
})

test('files nothing checked are worth a look, and a check that could not run is no risk either: only a check that found a break is', () => {
  const config = bucket('b1', { folder: 'config', kind: 'config', paths: ['config/puma.rb'], files: 1, why: 'configuration' })
  const unchecked = curate({ graph: graph([]), triage: triage([config]), diffs: [] }).units[0]!
  assert.equal(unchecked.level, 'mid')
  assert.equal(unchecked.why_level[0], 'Nothing checked these files, and nothing found says they break anything.')

  const notRun = curate({ graph: graph([]), triage: triage([{ ...config, treatment: 'sample', checks: [{ name: 'locale pt-BR', passed: null, detail: 'the file could not be read' }] }]), diffs: [] }).units[0]!
  assert.equal(notRun.level, 'mid')
  const broken = curate({ graph: graph([]), triage: triage([{ ...config, treatment: 'sample', checks: [{ name: 'locale pt-BR', passed: false, breaks: true, detail: '2 keys are missing' }] }]), diffs: [] }).units[0]!
  assert.deepEqual([broken.level, broken.critical], ['high', true])
})
