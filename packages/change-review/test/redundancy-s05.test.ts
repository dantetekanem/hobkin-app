import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { junitCases } from '../src/case-reports.ts'
import type { CiJob } from '../src/ci-receipts.ts'
import { changesCode } from '../src/curate.ts'
import { entriesAbove } from '../src/entries.ts'
import { gitRepo } from '../src/git.ts'
import { applyCiPassed } from '../src/hosted-checks.ts'
import { reviewRequest, type ContextEntry } from '../src/model.ts'
import { nodeTestsOf } from '../src/node-tests.ts'
import { callsFromChanged, indexScanOrigins, packOrigins } from '../src/origins.ts'
import { candidateTests, resolvedRelativeImports } from '../src/proof.ts'
import { applyPropertyEvidenceToStory, summarizePropertyEvidence } from '../src/property-evidence.ts'
import { compatibleInternalCallShape } from '../src/risk.ts'
import { checkBuckets, triage as triageOf } from '../src/triage.ts'
import { changesOnlyUnread } from '../src/unread.ts'
import type { ChangedFile, FileDiff, HostedChecks, PropertyEvidence, RepoReader, ReviewNode, Scan, ScanAnchor, ScanEdge, TestDefinition, TestRun } from '../src/types.ts'

const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)

function makeNode(id: string, overrides: Partial<ReviewNode> = {}): ReviewNode {
  return {
    id,
    kind: 'function',
    symbol: `fn_${id}`,
    path: 'src/app.ts',
    lines: [1, 10],
    change: 'modified',
    changed_lines: [2],
    entries: [],
    facts: {
      effect: { value: 'behaviour', evidence: 'changed line 2' },
      proof: { value: 'unknown', evidence: 'not run' },
      exposure: { value: 'everyone', evidence: 'no flag' },
      undo: { value: 'rollback', evidence: 'revert' },
    },
    extras: {},
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: { floor: 'mid', rule: 5, current: 'mid', why: ['no test ran'], if: [] },
    critical: false,
    findings: [],
    watch: null,
    questions: [],
    ...overrides,
  }
}

describe('s05 redundancy reductions and observational equivalence', () => {
  it('gitRepo.meta (single combined diff) and gitRepo.texts (cat-file --batch) match text() and keep HEAD uncached', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cr-s05-git-'))
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
    const g = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim()
    try {
      g('init')
      mkdirSync(join(dir, 'sub'), { recursive: true })
      writeFileSync(join(dir, 'mod.txt'), 'alpha\nbeta\ngamma\n')
      writeFileSync(join(dir, 'del.txt'), 'gone\n')
      writeFileSync(join(dir, 'old.txt'), 'l1\nl2\nl3\nl4\nl5\n')
      writeFileSync(join(dir, 'sub/utf8.txt'), 'café 🚀 naïve\nline 2\n')
      g('add', '.')
      g('commit', '-m', 'base')
      const base = g('rev-parse', 'HEAD')

      writeFileSync(join(dir, 'mod.txt'), 'alpha\nBETA\ngamma\ndelta\n')
      rmSync(join(dir, 'del.txt'))
      renameSync(join(dir, 'old.txt'), join(dir, 'renamed name.txt'))
      writeFileSync(join(dir, 'add.txt'), 'new file\n')
      writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 1, 2, 3]))
      g('add', '.')
      g('commit', '-m', 'head')
      const head = g('rev-parse', 'HEAD')

      const repo = gitRepo(dir)
      const meta = await repo.meta(base, head)
      assert.equal(meta.base, base)
      assert.equal(meta.head, head)
      const byPath = new Map(meta.files.map((f) => [f.path, f]))
      assert.equal(byPath.get('mod.txt')?.status, 'modified')
      assert.equal(byPath.get('mod.txt')?.added, 2)
      assert.equal(byPath.get('mod.txt')?.deleted, 1)
      assert.equal(byPath.get('add.txt')?.status, 'added')
      assert.equal(byPath.get('del.txt')?.status, 'deleted')
      assert.equal(byPath.get('renamed name.txt')?.status, 'renamed')
      assert.equal(byPath.get('renamed name.txt')?.oldPath, 'old.txt')
      assert.equal(byPath.get('renamed name.txt')?.similarity, 100)
      assert.equal(byPath.get('bin.dat')?.binary, true)

      const specs = [
        { rev: head, path: 'mod.txt' },
        { rev: head, path: 'sub/utf8.txt' },
        { rev: head, path: 'bin.dat' },
        { rev: head, path: 'sub' },
        { rev: head, path: 'missing.txt' },
        { rev: base, path: 'old.txt' },
        { rev: head, path: 'mod.txt' }, // duplicate
      ]
      const batched = await repo.texts!(specs)
      const single = await Promise.all(specs.map((s) => repo.text(s.rev, s.path)))
      assert.deepEqual(batched, single)
      assert.equal(batched[1], 'café 🚀 naïve\nline 2\n')
      assert.equal(batched[2], null)
      assert.equal(batched[3], null)
      assert.equal(batched[4], null)

      await assert.rejects(() => repo.texts!([{ rev: 'not-a-commit', path: 'mod.txt' }]), /is not a commit/)

      // Mutable ref HEAD is never cached across commits.
      assert.equal(await repo.head(), head)
      writeFileSync(join(dir, 'extra.txt'), 'more\n')
      g('add', '.')
      g('commit', '-m', 'third')
      const third = g('rev-parse', 'HEAD')
      assert.notEqual(third, head)
      assert.equal(await repo.head(), third)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('applyCiPassed inspects job files once across 30 nodes (not 30x3 times)', () => {
    let pathReads = 0
    const fileEntries: CiJob['files'] = Array.from({ length: 20 }, (_, i) => {
      const value = `test/suite_${i}.test.ts`
      return {
        get path() {
          pathReads += 1
          return value
        },
        outcome: 'passed' as const,
      }
    })
    const checks: HostedChecks = {
      status: 'available',
      headSha: HEAD,
      truncated: false,
      checks: [{ name: 'Tests', status: 'completed', conclusion: 'success', headSha: HEAD }],
      ci: [{ name: 'Tests', url: 'https://example.test/job/1', conclusion: 'success', files: fileEntries, wholeSuites: [], merge: false, checkedOut: HEAD }],
    }
    const nodes = Array.from({ length: 30 }, (_, i) =>
      makeNode(`n${i}`, {
        tests: [{ path: `test/suite_${i % 20}.test.ts`, relation: 'before', found: 'scan', lifecycle: true, at_head: 'not-run' }],
      }),
    )
    const out = applyCiPassed({ nodes, checks, head: HEAD })
    assert.equal(out.nodes.length, 30)
    assert.equal(out.nodes.every((n) => n.facts.proof.value === 'ci-passed'), true)
    assert.ok(pathReads > 0 && pathReads <= 20, `expected <=20 path reads across 30 nodes, got ${pathReads}`)
  })

  it('entriesAbove caches resolved caller anchors across hops when roots converge at different depths', async () => {
    const scannedPlaces: string[] = []
    const outcome = await entriesAbove({
      starts: [
        { id: 'n1', callers: [{ path: 'src/shared.ts', line: 10 }] },
        { id: 'n2', callers: [{ path: 'src/mid.ts', line: 5 }] },
      ],
      isEntry: (path) => path.includes('controller'),
      scan: async (anchors) => {
        scannedPlaces.push(...anchors)
        const outAnchors: ScanAnchor[] = []
        for (const place of anchors) {
          if (place === 'src/shared.ts:10') {
            outAnchors.push({
              id: 'a-shared',
              symbol: 'sharedHelper',
              kind: 'function',
              path: 'src/shared.ts',
              startLine: 8,
              endLine: 15,
              changedLines: [],
              callSites: [{ id: 'c-ctrl', symbol: 'Ctrl#show', path: 'app/controllers/items_controller.rb', line: 20, guards: [] }],
              tests: [],
            })
          } else if (place === 'src/mid.ts:5') {
            outAnchors.push({
              id: 'a-mid',
              symbol: 'midHelper',
              kind: 'function',
              path: 'src/mid.ts',
              startLine: 1,
              endLine: 10,
              changedLines: [],
              callSites: [{ id: 'c-shared', symbol: 'sharedHelper', path: 'src/shared.ts', line: 10, guards: [] }],
              tests: [],
            })
          } else if (place === 'app/controllers/items_controller.rb:20') {
            outAnchors.push({
              id: 'a-ctrl',
              symbol: 'Ctrl#show',
              kind: 'function',
              path: 'app/controllers/items_controller.rb',
              startLine: 18,
              endLine: 25,
              changedLines: [],
              tests: [],
            })
          }
        }
        return {
          ok: true,
          scan: {
            anchors: outAnchors,
            nodes: {},
            edges: [],
            dangling: [],
            tests: [],
            files: [],
            coverage: { truncated: false, truncatedBy: 'none', skippedAnchors: 0, unresolved: 0, notes: [] },
          },
        }
      },
    })
    assert.equal(outcome.entries.n1?.length, 1)
    assert.equal(outcome.entries.n2?.length, 1)
    assert.equal(outcome.entries.n1?.[0]?.symbol, 'Ctrl#show')
    assert.equal(outcome.entries.n2?.[0]?.symbol, 'Ctrl#show')
    assert.equal(scannedPlaces.filter((p) => p === 'src/shared.ts:10').length, 1)
    assert.equal(scannedPlaces.filter((p) => p === 'app/controllers/items_controller.rb:20').length, 1)
  })

  it('checkBuckets skips reader.text for non-RB/JS deleted files in removal buckets', async () => {
    const files: ChangedFile[] = [
      { path: 'legacy/old.rb', status: 'deleted', added: 0, deleted: 40, binary: false },
      { path: 'legacy/old.ts', status: 'deleted', added: 0, deleted: 30, binary: false },
      { path: 'legacy/view.erb', status: 'deleted', added: 0, deleted: 20, binary: false },
      { path: 'legacy/style.css', status: 'deleted', added: 0, deleted: 20, binary: false },
      { path: 'legacy/data.yml', status: 'deleted', added: 0, deleted: 20, binary: false },
    ]
    const meta = { range: `${BASE}..${HEAD}`, base: BASE, head: HEAD, files, commits: [], description: { source: 'none' as const } }
    const triaged = triageOf(meta)
    const readPaths: string[] = []
    const reader: RepoReader = {
      text: async (_rev, path) => {
        readPaths.push(path)
        if (path === 'legacy/old.rb') return 'class LegacyWidget\nend\n'
        if (path === 'legacy/old.ts') return 'export function legacyHelper() {}\n'
        return 'ignored'
      },
      list: async () => [],
      grep: async () => [],
    }
    const checked = await checkBuckets(triaged, reader, meta)
    assert.deepEqual(readPaths.toSorted(), ['legacy/old.rb', 'legacy/old.ts'])
    assert.equal(checked.buckets.some((b) => b.checks?.length), true)
  })

  it('indexScanOrigins matches unindexed packOrigins/callsFromChanged and visits scan.edges once', () => {
    const anchors: ScanAnchor[] = Array.from({ length: 12 }, (_, i) => ({
      id: `a${i}`,
      symbol: `fn${i}`,
      kind: 'function',
      path: i === 0 ? 'app/controllers/root_controller.rb' : `src/m${i}.ts`,
      startLine: 1,
      endLine: 5,
      changedLines: [2],
      tests: [],
    }))
    const nodes: Scan['nodes'] = Object.fromEntries(anchors.map((a) => [a.id, { id: a.id, symbol: a.symbol, kind: a.kind, path: a.path, startLine: a.startLine, endLine: a.endLine }]))
    const rawEdges: ScanEdge[] = []
    for (let i = 1; i < anchors.length; i += 1) {
      rawEdges.push({ from: `a${i - 1}`, to: `a${i}`, relationship: 'calls', resolution: 'exact', line: 2 })
    }
    let edgeIterations = 0
    const edges = new Proxy(rawEdges, {
      get(target, prop, receiver) {
        if (prop === Symbol.iterator) edgeIterations += 1
        return Reflect.get(target, prop, receiver)
      },
    })
    const scan: Scan = {
      anchors,
      nodes,
      edges,
      dangling: [],
      tests: [],
      files: [],
      coverage: { truncated: false, truncatedBy: 'none', skippedAnchors: 0, unresolved: 0, notes: [] },
    }
    const entryKind = (p: string) => (p.includes('controller') ? 'controller' : undefined)
    const index = indexScanOrigins(scan)
    assert.equal(edgeIterations, 1)
    for (const anchor of anchors) {
      const indexed = packOrigins(scan, anchor, entryKind, 4, index)
      const direct = packOrigins({ ...scan, edges: rawEdges }, anchor, entryKind, 4)
      assert.deepEqual(indexed, direct)
      assert.deepEqual(callsFromChanged(scan, anchor.id, index), callsFromChanged({ ...scan, edges: rawEdges }, anchor.id))
    }
    assert.equal(edgeIterations, 1)
  })

  it('model.ts reviewRequest avoids per-node full JSON.stringify in fit() and skips non-direct context reads', () => {
    const sourceCalls: string[] = []
    const source = (path: string, side: 'base' | 'head') => {
      sourceCalls.push(`${side}:${path}`)
      return 'line1\nreturn 42\nline3\nline4\nline5\n'
    }
    const nodes = Array.from({ length: 40 }, (_, i) =>
      makeNode(`n${i}`, {
        path: 'src/shared.ts',
        lines: [1, 5],
        level: { floor: i < 20 ? 'mid' : 'safe', rule: i < 20 ? 5 : 2, current: i < 20 ? 'mid' : 'safe', why: ['reason'], if: [] },
        tests: [{ path: 'test/shared.test.ts', relation: 'before', found: 'scan', lifecycle: true, at_head: 'passed' }],
      }),
    )
    const code = Object.fromEntries(nodes.map((n) => [n.id, `+const x_${n.id} = ${'v'.repeat(120)}`]))
    const context: ContextEntry[] = [
      { symbol: 'directFn', path: 'src/ctx-direct.ts', lines: [1, 4], direct: true },
      { symbol: 'indirectFn', path: 'src/ctx-indirect.ts', lines: [1, 4] },
    ]
    const triage = {
      range: `${BASE}..${HEAD}`,
      mode: 'unflagged-change' as const,
      description_source: 'none' as const,
      totals: { files: 1, added: 40, deleted: 0 },
      claims: [],
    }
    const origStringify = JSON.stringify
    let fullPayloadStringifies = 0
    JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
      if (value && typeof value === 'object' && !Array.isArray(value) && 'nodes' in value && 'change' in value && 'cut' in value) {
        fullPayloadStringifies += 1
      }
      return (origStringify as (...a: unknown[]) => string)(value, ...rest)
    }) as typeof JSON.stringify
    try {
      // Under limit: exactly 1 full serialization.
      const wide = reviewRequest({ triage, nodes, units: [], code, source, context, limit: 500_000 })
      assert.equal(fullPayloadStringifies, 1)
      assert.equal(sourceCalls.includes('head:src/ctx-indirect.ts'), false)
      assert.equal(sourceCalls.filter((k) => k === 'head:src/shared.ts').length, 1)
      assert.equal(sourceCalls.filter((k) => k === 'base:src/shared.ts').length, 1)
      assert.ok(JSON.parse(wide.prompt.split('\n').slice(1).join('\n')).nodes.length === 40)

      // Tight limit triggering multiple fit() stages: at most 2 full serializations!
      fullPayloadStringifies = 0
      const tightLimit = Math.floor(wide.prompt.length * 0.45)
      const tight = reviewRequest({ triage, nodes, units: [], code, source, context, limit: tightLimit })
      assert.equal(fullPayloadStringifies, 2)
      assert.ok(tight.prompt.length <= tightLimit, `expected trimmed prompt <= ${tightLimit}, got ${tight.prompt.length}`)
      assert.ok(tight.cut.length > 0)
      assert.ok(JSON.parse(tight.prompt.split('\n').slice(1).join('\n')))
    } finally {
      JSON.stringify = origStringify
    }
  })

  it('changesCode reads base lazily and skips it when added lines already change code', () => {
    const calls: string[] = []
    const diff: FileDiff = {
      path: 'src/a.ts',
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['+const a = 1', '-const old = 0'] }],
    }
    const changed = changesCode(
      {
        source: (path, side) => {
          calls.push(`${side}:${path}`)
          return 'const a = 1\n'
        },
      },
      diff,
    )
    assert.equal(changed, true)
    assert.deepEqual(calls, ['head:src/a.ts'])
  })

  it('compatibleInternalCallShape reads each caller file once across many call sites', () => {
    let sourceReads = 0
    const anchor: ScanAnchor = {
      id: 'n1',
      symbol: 'calc',
      kind: 'function',
      path: 'src/calc.ts',
      startLine: 1,
      endLine: 3,
      changedLines: [1],
      callers: { total: 8, shown: 8, complete: true },
      callSites: Array.from({ length: 8 }, (_, i) => ({
        id: `c${i}`,
        symbol: `caller${i}`,
        path: 'src/caller.ts',
        line: i + 1,
        text: `calc(${i})`,
        resolution: 'exact',
        guards: [],
      })),
      tests: [],
    }
    const callerText = Array.from({ length: 8 }, (_, i) => `calc(${i})`).join('\n')
    const verdict = compatibleInternalCallShape(anchor, 'export function calc(x, { flag = false } = {}) {\n  return x\n}\n', (path) => {
      sourceReads += 1
      return path === 'src/caller.ts' ? callerText : null
    })
    assert.ok(verdict?.includes('All 8 exact internal calls'))
    assert.equal(sourceReads, 1)
  })

  it('candidateTests with shared index reads each changed test file once across 10 nodes', async () => {
    const reads: string[] = []
    const existsCalls: string[] = []
    const changedTestPaths = ['test/a.test.ts', 'test/b.test.ts', 'test/c.test.ts']
    const files: Record<string, string> = {
      'test/a.test.ts': "import { f0 } from '../src/mod'\ntest('x', () => f0())\n",
      'test/b.test.ts': "import { f5 } from '../src/mod'\ntest('y', () => f5())\n",
      'test/c.test.ts': 'test("other", () => 1)\n',
    }
    const readCache = new Map<string, string | null>()
    const existsCache = new Map<string, boolean>()
    const relCache = new Map<string, ReadonlySet<string>>()
    const read = (p: string) => {
      if (!readCache.has(p)) {
        reads.push(p)
        readCache.set(p, files[p] ?? null)
      }
      return readCache.get(p)!
    }
    const exists = (p: string) => {
      if (!existsCache.has(p)) {
        existsCalls.push(p)
        existsCache.set(p, p in files)
      }
      return existsCache.get(p)!
    }
    const scan = { anchors: [] as ScanAnchor[] }
    const index = {
      anchorById: new Map<string, ScanAnchor>(),
      anchorByPathSymbol: new Map<string, ScanAnchor>(),
      changedTestSet: new Set(changedTestPaths),
      relativeImportsOf: (testPath: string, text: string | null) => {
        let cached = relCache.get(testPath)
        if (!cached) {
          cached = resolvedRelativeImports(text, testPath)
          relCache.set(testPath, cached)
        }
        return cached
      },
    }
    for (let i = 0; i < 10; i += 1) {
      const found = await candidateTests({
        node: { id: `n${i}`, symbol: `f${i}`, path: 'src/mod.ts' },
        scan,
        changedTestPaths,
        isLifecycleTest: () => false,
        exists,
        read,
        index,
      })
      assert.ok(found.some((c) => c.path === 'test/a.test.ts'))
    }
    assert.deepEqual(reads, changedTestPaths)
    assert.ok(existsCalls.length <= 10)
  })

  it('junitCases memoizes symlinked file paths and nodeTestsOf + property-evidence + unread preserve exact results', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cr-s05-junit-'))
    try {
      const realDir = join(dir, 'real')
      const linkDir = join(dir, 'link')
      mkdirSync(join(realDir, 'test'), { recursive: true })
      writeFileSync(join(realDir, 'test/a.test.ts'), 'test("x", () => {})')
      symlinkSync(realDir, linkDir)
      const casesXml = Array.from({ length: 50 }, (_, i) => `<testcase name="case_${i}" file="${join(realDir, 'test/a.test.ts')}" line="${i + 1}" />`).join('')
      const xml = `<testsuites><testsuite name="suite">${casesXml}</testsuite></testsuites>`
      const receipts = junitCases(xml, 'test/a.test.ts', linkDir)
      assert.equal(receipts.length, 50)
      assert.equal(receipts[0]?.name, 'suite > case_0')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    // nodeTestsOf with multiple edited definitions in one file
    const defs: TestDefinition[] = [
      { id: 't1', symbol: 'case one', path: 'test/a.test.ts', startLine: 1, endLine: 4, anchors: [{ id: 'n1', lines: [2] }], changed: true },
      { id: 't2', symbol: 'case two', path: 'test/a.test.ts', startLine: 6, endLine: 9, anchors: [{ id: 'n1', lines: [7] }], changed: true },
    ]
    const diff: FileDiff = {
      path: 'test/a.test.ts',
      hunks: [{ oldStart: 1, oldLines: 9, newStart: 1, newLines: 7, lines: [' test("case one", () => {', '-  expect(1).toBe(1)', '-  expect(2).toBe(2)', '+  expect(1).toBe(1)', ' })', ' test("case two", () => {', '   expect(3).toBe(3)', ' })'] }],
    }
    const runs: TestRun[] = [{
      command: 'bun test test/a.test.ts',
      kind: 'baseline',
      tests: ['test/a.test.ts'],
      condition_state: 'default',
      exit_code: 0,
      seconds: 0.1,
      failed: [],
      outcome: 'passed',
      cases: [
        { path: 'test/a.test.ts', name: 'case one', status: 'passed', line: 1 },
        { path: 'test/a.test.ts', name: 'case two', status: 'passed', line: 6 },
      ],
    }]
    const nt = nodeTestsOf({
      node: { id: 'n1', symbol: 'fn', path: 'src/a.ts', kind: 'function' },
      candidates: [{ path: 'test/a.test.ts', why: 'scan', lifecycle: false, changed: true, found: 'scan' }],
      definitions: defs,
      testAnchors: [],
      runs,
      findings: [],
      status: () => 'modified',
      diffs: [diff],
      removed: [],
      isLifecycleTest: () => false,
    })
    assert.equal(nt.length, 3)
    assert.equal(nt[1]?.weakened?.assertions_removed, 1)
    assert.equal(nt[1]?.at_head, 'passed')
    assert.equal(nt[2]?.weakened, undefined)

    // property-evidence single-pass summary & story overlay
    const rows: PropertyEvidence[] = [
      { id: 'p1', state: 'passed' },
      { id: 'p2', state: 'violated' },
      { id: 'p3', state: 'running' },
    ]
    const summary = summarizePropertyEvidence(rows)
    assert.equal(summary.passed.length, 1)
    assert.equal(summary.violated.length, 1)
    assert.equal(summary.incomplete.length, 1)
    const updatedStory = applyPropertyEvidenceToStory(
      '## Opening\n\n**Safe to deploy.** ok\n\n**Level: safe.** x\n\n## Conclusion\n\n**Verdict: safe to deploy** (safe).\n\n**Proof:** ok\n',
      rows,
    )
    assert.ok(updatedStory.includes('**No deployment verdict.**'))
    assert.ok(updatedStory.includes('**Verdict: no deployment verdict**'))

    // unread dedup across repeated doc hits
    const unread = await changesOnlyUnread(
      [{ path: 'docs/guide.md', status: 'modified', added: 5, deleted: 0, binary: false }],
      {
        grep: async () => Array.from({ length: 50 }, (_, i) => ({ path: 'docs/readme.md', line: i + 1, text: 'guide.md' })),
      },
      HEAD,
    )
    assert.equal(unread, true)
  })
})
