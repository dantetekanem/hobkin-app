import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Line } from '../autoresearch/format.ts'
import { dashboardOf, NARROW_ROWS, WIDGET_ROWS } from '../autoresearch/dashboard.ts'
import { MOST_RUNS, parseLog } from '../autoresearch/log.ts'

// A session's `.auto/log.jsonl` as pi-autoresearch writes it: a config header, then a line a run. A second header
// re-initialized the baseline on the same metric, so the first segment is "old".
const timing = { loopSeconds: 422, runSeconds: 32, checksSeconds: 10, spans: [], longest: { name: 'agent/other', seconds: 380 } }
const entries = [
  { type: 'config', name: 'Faster sort', metricName: 'total_ms', metricUnit: 'ms', bestDirection: 'lower' },
  { run: 1, commit: 'aaaa111', metric: 50, metrics: { heap_mb: 20 }, status: 'keep', description: 'first baseline', confidence: null },
  { run: 2, commit: '', metric: 55, metrics: {}, status: 'discard', description: 'old idea', confidence: null },
  { type: 'config', name: 'Faster sort', metricName: 'total_ms', metricUnit: 'ms', bestDirection: 'lower' },
  { run: 3, commit: 'bbbb222', metric: 40, metrics: { heap_mb: 16 }, status: 'keep', description: 'baseline', confidence: null },
  { run: 4, commit: '', metric: 41.25, metrics: { heap_mb: 17 }, status: 'discard', description: 'Unroll the loop', confidence: null },
  { run: 5, commit: '', metric: 0, metrics: {}, status: 'crash', description: 'Parallel merge', confidence: null },
  { run: 6, commit: 'cccc333', metric: 33.5, metrics: { heap_mb: 12.5 }, status: 'keep', description: 'Use insertion sort for short runs', confidence: 2.4, timing },
  { run: 7, commit: '', metric: 30, metrics: {}, status: 'checks_failed', description: 'Skip the stable pass', confidence: 2.4, timing },
]
const text = [...entries.map((entry) => JSON.stringify(entry)), 'not json', ''].join('\n')
const plain = (line: Line) => line.map(({ text: words }) => words).join('')

test('the log reads as pi-autoresearch reads it back: segments, the metric of each, secondary metrics and their units', () => {
  const log = parseLog(text)
  assert.deepEqual([log.name, log.metricName, log.metricUnit, log.direction, log.segment, log.runs.length, log.earlier], ['Faster sort', 'total_ms', 'ms', 'lower', 1, 7, 0])
  assert.deepEqual(log.runs.map((run) => run.segment), [0, 0, 1, 1, 1, 1, 1])
  assert.deepEqual(log.secondary, [{ name: 'heap_mb', unit: 'mb' }], "the current segment's, with the unit its name says")
  assert.deepEqual(log.runs[5]!.timing, { loop: 422, run: 32, checks: 10, longest: { name: 'agent/other', seconds: 380 } })
  assert.equal(parseLog('').runs.length, 0)
  // A header alone names the session before its first run.
  assert.deepEqual([parseLog(JSON.stringify(entries[0])).name, parseLog(JSON.stringify(entries[0])).segment], ['Faster sort', 0])
})

test('the dashboard says what the widget says: runs, kept and confidence, baseline, progress from the baseline and the first one, secondary metrics and timing', () => {
  const dashboard = dashboardOf(parseLog(text), { rows: WIDGET_ROWS })
  assert.equal(dashboard.title, '🔬 autoresearch: Faster sort')
  assert.deepEqual(dashboard.summary.map(plain), [
    'Runs: 7  2 kept  (conf: 2.4×)  1 discarded  1 crashed  1 checks failed',
    'Baseline: ★ total_ms: 40ms #3',
    'Progress: ★ total_ms: 33.50ms #6 (-16.3%) (-33.0% from first baseline)',
    '            heap_mb: 12.50mb -21.9%',
    'Loop 7m 2s · run 32s · checks 10s · longest: agent/other 6m 20s',
  ])
  const [runs, , progress, secondary] = dashboard.summary
  assert.equal(runs!.find(({ text: words }) => words.includes('conf'))?.tone, 'success', '2.0× and over is green')
  assert.deepEqual(progress!.map(({ tone }) => tone), ['muted', 'warning', 'dim', 'success', 'dim'])
  assert.equal(progress![1]!.bold, true)
  assert.equal(secondary!.at(-1)!.tone, 'success', 'a smaller secondary metric is better, as pi-autoresearch colors it')
})

test('the table shows the last six runs, or four in a narrow page, with their colors, and how many are above', () => {
  const log = parseLog(text)
  const { table } = dashboardOf(log, { rows: WIDGET_ROWS })
  assert.deepEqual(table.columns.map(plain), ['#', 'commit', '★ total_ms', 'heap_mb', 'status', 'description'])
  assert.equal(table.earlier, 1)
  assert.deepEqual(table.rows.map((row) => row.map(plain)), [
    ['2', '(old)', '55ms', '—', 'discard', 'old idea'],
    ['3', 'bbbb222', '40ms', '16mb', 'keep', 'baseline'],
    ['4', '—', '41.25ms', '17mb', 'discard', 'Unroll the loop'],
    ['5', '—', '0ms', '—', 'crash', 'Parallel merge'],
    ['6', 'cccc333', '33.50ms', '12.50mb', 'keep', 'Use insertion sort for short runs'],
    ['7', '—', '30ms', '—', 'checks_failed', 'Skip the stable pass'],
  ])
  const tones = table.rows.map((row) => [row[1]![0]!.tone, row[2]![0]!.tone, row[4]![0]!.tone])
  assert.deepEqual(tones, [
    ['dim', 'dim', 'dim'], // an old segment's run is dim
    ['accent', 'text', 'success'], // the baseline reads as text
    ['accent', 'text', 'warning'],
    ['accent', 'text', 'error'],
    ['accent', 'success', 'success'], // better than the baseline
    ['accent', 'text', 'error'],
  ])
  assert.deepEqual(dashboardOf(log, { rows: NARROW_ROWS }).table.rows.map((row) => plain(row[0]!)), ['4', '5', '6', '7'])
  assert.equal(dashboardOf(log, { rows: NARROW_ROWS }).table.earlier, 3)
  assert.equal(dashboardOf(log, { rows: 0 }).table.rows.length, 7, 'all of them in the fullscreen view')
})

test('higher is better turns the colors and the change around, and a very long log keeps its newest runs with their numbers', () => {
  const higher = [
    JSON.stringify({ type: 'config', name: 'Score', metricName: 'score', metricUnit: '', bestDirection: 'higher' }),
    JSON.stringify({ run: 1, commit: 'a1', metric: 70, status: 'keep', description: 'baseline' }),
    JSON.stringify({ run: 2, commit: 'b2', metric: 84, status: 'keep', description: 'better', confidence: 0.6 }),
  ].join('\n')
  const dashboard = dashboardOf(parseLog(higher), { rows: WIDGET_ROWS })
  assert.equal(plain(dashboard.summary[2]!), 'Progress: ★ score: 84 #2 (+20.0%)')
  assert.equal(dashboard.summary[0]!.find(({ text: words }) => words.includes('conf'))?.tone, 'error', 'under 1.0× is within noise')
  assert.equal(dashboard.table.rows[1]![2]![0]!.tone, 'success')

  const long = [JSON.stringify(entries[0]), ...Array.from({ length: MOST_RUNS + 5 }, (_, n) => JSON.stringify({ run: n + 1, commit: `c${n}`, metric: 100 - n / 100, status: 'keep', description: `run ${n + 1}` }))].join('\n')
  const kept = parseLog(long)
  assert.deepEqual([kept.runs.length, kept.earlier], [MOST_RUNS, 5])
  const { summary, table } = dashboardOf(kept, { rows: WIDGET_ROWS })
  assert.match(plain(summary[0]!), new RegExp(`^Runs: ${MOST_RUNS + 5} `))
  assert.equal(plain(table.rows.at(-1)![0]!), String(MOST_RUNS + 5))
})
