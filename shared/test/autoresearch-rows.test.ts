import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ExperimentFacts } from '../protocol/activity.ts'
import type { Line } from '../autoresearch/format.ts'
import { experimentCall, experimentRow, isExperimentTool } from '../autoresearch/rows.ts'

// What pi-autoresearch's renderers print (`renderCall` and `renderResult` in its extensions/pi-autoresearch/index.ts).
const plain = (line: Line) => line.map(({ text }) => text).join('')
const all = (lines: readonly Line[]) => lines.map(plain)
const done = { output: '', running: false, opened: false }

const printed = Array.from({ length: 12 }, (_, n) => `line ${n + 1}`).join('\n')
const kept: ExperimentFacts = {
  run: 4, status: 'keep', description: 'Use insertion sort for short runs', metric: 33.5, metricName: 'total_ms', metricUnit: 'ms', best: 33.5,
  wall: 31.6, checks: { state: 'passed', seconds: 9.7 }, revisits: 3, logged: true, tail: printed,
  timing: { loop: 422, run: 32, checks: 10, longest: { name: 'agent/other', seconds: 380 } },
}

test('each call reads as pi-autoresearch draws it: its name, then what it was given', () => {
  assert.equal(plain(experimentCall('init_experiment', { name: 'Faster sort' })), 'init_experiment Faster sort')
  assert.equal(isExperimentTool('experiment_init'), true)
  assert.equal(isExperimentTool('experiment_run'), true)
  assert.equal(plain(experimentCall('experiment_init', { name: 'Faster sort' })), 'experiment_init Faster sort')
  assert.deepEqual(experimentRow('experiment_run', {}, kept, done).lines, experimentRow('run_experiment', {}, kept, done).lines)
  // 2.3 and 2.4 name them experiment_set and experiment.
  assert.equal(isExperimentTool('experiment_set'), true)
  assert.equal(isExperimentTool('experiment'), true)
  assert.equal(plain(experimentCall('experiment_set', { name: 'Faster sort' })), 'experiment_set Faster sort')
  assert.deepEqual(experimentRow('experiment', {}, kept, done).lines, experimentRow('run_experiment', {}, kept, done).lines)
  const run = experimentCall('run_experiment', { description: 'Use insertion sort', command: './bench.sh', timeout_seconds: 90 })
  assert.equal(plain(run), 'run_experiment Use insertion sort (./bench.sh) [timeout: 90s]')
  assert.deepEqual(run.map(({ tone }) => tone), ['title', 'muted', 'dim', 'dim'])
  assert.equal(run[0]!.bold, true)
  assert.equal(plain(experimentCall('run_experiment', { command: './.auto/measure.sh' })), 'run_experiment ./.auto/measure.sh', "1.9's call, with no description")
  const log = experimentCall('log_experiment', { status: 'crash', description: 'Parallel merge' })
  assert.deepEqual([plain(log), log[1]!.tone], ['log_experiment crash Parallel merge', 'error'])
})

test('a kept run: its icon and number, wall time and metric, what it tried, the best, its checks, its timing and what it revisits', () => {
  const row = experimentRow('run_experiment', {}, kept, done)
  assert.deepEqual(all(row.lines), [
    '✓ #4 (wall: 32s, total_ms: 33.50ms) Use insertion sort for short runs │ ★ best: 33.50ms ✓ checks 10s',
    'Loop 7m 2s · run 32s · checks 10s · longest: agent/other 6m 20s',
    '↻ Revisiting #3',
  ])
  const [first] = row.lines
  assert.deepEqual(first!.slice(0, 2).map(({ tone }) => tone), ['success', 'accent'])
  assert.equal(first!.find(({ text }) => text.startsWith('★'))?.tone, 'warning')
  // Its output shows once the row is opened, as Pi's expanded tool output.
  assert.equal(row.opens, true)
  assert.deepEqual(all(experimentRow('run_experiment', {}, kept, { ...done, opened: true }).lines).slice(3), printed.split('\n'))
})

test('a discard, a crash with the end of what it printed, a failed check with what the check printed, and a missing METRIC line', () => {
  const discard = experimentRow('run_experiment', {}, { ...kept, status: 'discard', metric: 41.2, revisits: undefined, timing: undefined, checks: undefined }, done)
  assert.deepEqual([plain(discard.lines[0]!), discard.lines[0]![0]!.tone], ['– #4 (wall: 32s, total_ms: 41.20ms) Use insertion sort for short runs │ ★ best: 33.50ms', 'warning'])

  const crash = experimentRow('run_experiment', {}, { run: 2, status: 'crash', description: 'Parallel merge', metricName: 'total_ms', metricUnit: 'ms', best: 40.7, wall: 3, logged: true, tail: printed }, done)
  assert.deepEqual(all(crash.lines), ['✗ #2 (wall: 3s) Parallel merge │ ★ best: 40.70ms', '… 7 more lines', 'line 8', 'line 9', 'line 10', 'line 11', 'line 12'])
  assert.deepEqual([crash.lines[0]![0]!.tone, crash.opens], ['error', true])

  const checks = experimentRow('run_experiment', {}, { run: 2, status: 'checks_failed', description: 'Skip the stable pass', metric: 30.1, metricName: 'total_ms', metricUnit: 'ms', wall: 31.6, checks: { state: 'failed', seconds: 9.7 }, logged: true, tail: 'FAIL sort.test.ts\n1 failed' }, done)
  assert.deepEqual(all(checks.lines), ['⚠ #2 (wall: 32s, total_ms: 30.10ms) Skip the stable pass 💥 checks failed 10s', 'FAIL sort.test.ts', '1 failed'])

  const incompatible = experimentRow('run_experiment', {}, { metricName: 'total_ms', metricUnit: 'ms', wall: 2, logged: false, incompatible: true, tail: 'done in 33ms' }, done)
  assert.deepEqual(all(incompatible.lines), ['❌ Incompatible output (missing METRIC total_ms=…) — not logged', 'done in 33ms'])
  assert.equal(incompatible.lines[0]![0]!.tone, 'error')
})

test('a running experiment says how long so far and shows the last lines it printed, more of them once opened', () => {
  const running = experimentRow('run_experiment', { description: 'x' }, { elapsed: '12s' }, { output: printed, running: true, opened: false })
  assert.deepEqual(all(running.lines), ['⏳ Running 12s…', 'line 8', 'line 9', 'line 10', 'line 11', 'line 12'])
  assert.deepEqual([running.lines[0]![0]!.tone, running.opens], ['warning', true])
  assert.equal(experimentRow('run_experiment', {}, undefined, { output: printed, running: true, opened: true }).lines.length, 13)
  assert.deepEqual(all(experimentRow('run_experiment', {}, undefined, { output: '', running: true, opened: false }).lines), ['⏳ Running…'])
})

test("1.9's run_experiment and log_experiment read as 1.9 draws them, and init_experiment as its words", () => {
  const facts: ExperimentFacts = { metricName: 'total_ms', metricUnit: 'ms', wall: 31.6, checks: { state: 'passed', seconds: 9.7 }, crashed: false, timedOut: false, exitCode: 0, parsed: 33.5, tail: 'METRIC total_ms=33.5' }
  assert.deepEqual(all(experimentRow('run_experiment', {}, facts, done).lines), ['✅ wall: 31.6s, total_ms: 33.50ms ✓ checks 9.7s', 'METRIC total_ms=33.5'])
  assert.equal(plain(experimentRow('run_experiment', {}, { ...facts, crashed: true, exitCode: 2, parsed: undefined, checks: undefined }, done).lines[0]!), '💥 FAIL exit=2 31.6s')
  assert.equal(plain(experimentRow('run_experiment', {}, { ...facts, timedOut: true }, done).lines[0]!), '⏰ TIMEOUT 31.6s')
  assert.equal(plain(experimentRow('run_experiment', {}, { ...facts, checks: { state: 'failed', seconds: 2 } }, done).lines[0]!), '✅ wall: 31.6s, total_ms: 33.50ms 💥 checks failed 2.0s')

  const log: ExperimentFacts = { run: 2, status: 'keep', description: 'Use insertion sort', metric: 33.5, metricName: 'total_ms', metricUnit: 'ms', best: 33.5, wall: 31.6, secondary: [{ name: 'heap_mb', value: 12.5, unit: 'mb' }] }
  assert.deepEqual(all(experimentRow('log_experiment', {}, log, done).lines), ['✓ #2 (wall: 31.6s, total_ms: 33.50ms) Use insertion sort │ ★ best: 33.50ms  heap_mb=12.50mb'])

  assert.deepEqual(all(experimentRow('init_experiment', { name: 'Faster sort' }, undefined, { ...done, output: '✅ Experiment initialized: "Faster sort"\nMetric: total_ms (ms, lower is better)' }).lines), [
    '✅ Experiment initialized: "Faster sort"',
    'Metric: total_ms (ms, lower is better)',
  ])
})
