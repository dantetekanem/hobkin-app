// A local replay of one change. The engine comes from this checkout; the code under review never does.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { reviewChange, type ReviewChangeResult } from '../packages/change-review/src/pipeline.ts'
import { runProof } from '../packages/change-review/src/proof.ts'

export const base = '0248bc46e094e3c477a5a5e94e791f1c65cd31b1'
export const head = 'bfcb4068b7c6c3a8bfda742b4d13bc9dfdaa0992'
export const root = resolve(import.meta.dir, '..')
const pkg = 'packages/change-review'
const tests = ['to-ten', 'model', 'needs', 'needs-retry'].map(name => `${pkg}/test/${name}.test.ts`)
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', ...args], {
    cwd, encoding: 'utf8', timeout: 30000, env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file' },
  })
}

// Small structural types for the historical interface, which differs from the engine running the review.
type Item = { at: string; do: string; why: string; gain: number; effort: string; by?: string }
type Score = { score: number; evidence: string; items?: Item[]; facts?: string[]; capped?: { from: number; why: string } }
type Answer = { kind: string; scores: Partial<Record<string, Score>> }
type Model = {
  readReviewAnswer(text: string, known: { nodes: readonly { id: string; path?: string; changed_lines?: readonly number[] }[]; units: readonly { id: string }[]; claims: readonly unknown[] }): { needs?: Answer; problems: string[] }
  readRatings(text: string, asked: readonly string[], wantKind: boolean, places?: ReadonlySet<string>): { scores: Answer['scores']; why: string[]; kind?: string }
}
type Needs = {
  rateNeeds(input: { answered?: Answer; facts: object; head: string; review: string; tries: number; problems?: string[]; ask?: (req: {prompt: string; system: string; attempt: number; of: number}) => Promise<{text: string | null} | {failed: string}> }): Promise<{needs?: Answer; notRated?: {missing: string[]; why: string; tries: number}}>
  capNeeds(answer: Answer, facts: object, head: string, problems?: string[]): Answer
}
export type Case = {
  here: string; root: string; head: string; base: string; graph: ReviewChangeResult['graph']; native: ReviewChangeResult
  model: Model; needs: Needs; source: (path: string) => string; baseText: (path: string) => string; diff: string
}
export type Receipt = { kind: 'static' | 'runtime'; label: string; fact: string; ref: string; data: unknown }
export type Probe = (input: Case) => Promise<Receipt[]> | Receipt[]

export async function runCase(probe: Probe) {
  const start = performance.now()
  const engine = git(root, 'rev-parse', `HEAD:${pkg}`).trim()
  assert.equal(git(root, 'status', '--porcelain', '--', pkg).trim(), '', 'The engine must match the recorded tree')
  const tmp = mkdtempSync(join(import.meta.dir, '.pr34-'))
  const here = join(tmp, 'case')
  try {
    // Disposable local object-sharing sandbox: no linked worktree or write to the developer's index.
    git(root, 'clone', '-q', '--local', '--no-checkout', '--shared', '--single-branch', '--no-tags', '--template=', root, here)
    git(here, 'checkout', '-q', '--detach', head)
    const check = () => {
      assert.equal(git(here, 'rev-parse', 'HEAD').trim(), head)
      assert.equal(git(here, 'status', '--porcelain').trim(), '', 'Sandbox no longer matches the PR head')
    }
    check()
    const diff = git(here, 'diff', '--no-ext-diff', '--no-textconv', base, head)
    const skipped = new Set<string>()
    const included = (path: string) => {
      if (tests.includes(path)) return true
      skipped.add(path)
      return false
    }
    const native = await reviewChange({
      cwd: here, head, base, out: join(tmp, 'evidence'), model: null, checks: 'again',
      // Keep the native proof runner and its revert/recheck steps, limited to this change's test files.
      proof: req => runProof({ ...req, timeoutMs: 30000,
        candidates: Object.fromEntries(Object.entries(req.candidates).map(([key, list]) => [key, list.filter(c => included(c.path))])),
        referenceTests: req.referenceTests?.filter(included) ?? [],
      }),
    })
    check()
    const { graph } = native
    const runs = (graph.runs ?? []).map(r => ({ kind: r.kind, node: r.node, command: r.command.replace(/^\S*\/bun /, 'bun '), tests: r.tests, exit: r.exit_code, outcome: r.outcome, failed: r.failed, notRun: r.not_run, seconds: r.seconds }))
    const baseline = runs.filter(r => r.kind === 'baseline' && !r.node)
    // Avoid counting the parallel batch again, or a confirmation after a deliberate reversal.
    const cases = (graph.runs ?? []).filter(r => r.kind === 'baseline' && !r.node && !r.not_run && r.tests.length === 1).flatMap(r => r.cases ?? [])
    const source = (path: string) => readFileSync(join(here, pkg, path), 'utf8')
    const baseText = (path: string) => git(here, 'show', `${base}:${pkg}/${path}`)
    const fromCase = (name: string) => import(pathToFileURL(join(here, pkg, 'src', `${name}.ts`)).href)
    const model: Model = await fromCase('model')
    const needs: Needs = await fromCase('needs')
    const before = performance.now()
    const receipts = await probe({ here, root, head, base, native, graph, model, needs, source, baseText, diff })
    const probeMs = +(performance.now() - before).toFixed(2)
    check()
    assert.ok(graph.nodes.some(n => n.symbol === 'readReviewAnswer'), 'The native scanner did not map the changed reader')
    assert.ok(baseline.some(r => !r.notRun && r.tests.includes(tests[0]!)), 'The new tests did not run')
    assert.ok(runs.some(r => r.kind === 'revert'), 'No sensitivity check ran')
    for (const kind of ['static', 'runtime']) assert.ok(receipts.some(row => row.kind === kind), `Missing ${kind} evidence`)
    for (const r of receipts) {
      assert.ok(r.fact && r.label && r.ref && r.data != null, 'Empty observation')
      assert.ok(!JSON.stringify(r).includes(tmp), 'Do not leak the disposable path')
    }
    const run = {
      base, head, engine, diff: hash(diff), bun: Bun.version, ms: Math.round(performance.now() - start), probeMs,
      local: { passed: baseline.filter(r => r.exit === 0 && !r.notRun).length, failed: baseline.filter(r => r.exit !== 0 && !r.notRun).length,
        files: [...new Set(baseline.flatMap(r => r.tests))], cases, skipped: [...skipped].sort(), runs },
      coverage: { truncated: graph.coverage.truncated, notes: graph.coverage.notes.map(line => line.replaceAll(here, '.').replaceAll(root, '.')) }, ci: graph.hostedChecks?.status ?? 'unknown', formal: graph.model_checks?.length ?? 0,
      map: graph.nodes.map(n => ({ id: n.id, symbol: n.symbol, kind: n.kind, ref: `${n.path}:${n.lines[0]}`, proof: n.facts.proof.value })),
      links: graph.edges.map(e => [e.from, e.relationship, e.to]),
    }
    return { run, receipts }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
