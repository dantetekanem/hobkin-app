import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { AutoresearchView } from '#shared/protocol/autoresearch.ts'
import { parseLog } from '#shared/autoresearch/log.ts'
import { isDashboardCommand, rowsFor, runningExperiment, runningLine, widgetFace, widgetLine } from '../src/features/autoresearch/widget.ts'

const header = JSON.stringify({ type: 'config', name: 'Faster sort', metricName: 'total_ms', metricUnit: 'ms', bestDirection: 'lower' })
const runLine = JSON.stringify({ run: 1, commit: 'a1b2c3d', metric: 40.7, status: 'keep', description: 'baseline' })
const view = (extra: Partial<AutoresearchView> = {}): AutoresearchView => ({ workDir: '~/code/sort', phase: 'on', playbook: true, log: parseLog(`${header}\n${runLine}`), problem: null, ...extra })
const working = { state: 'working', mode: 'autoresearch' } as const
const waiting = { state: 'waiting' } as const
const running = { command: './.auto/measure.sh', elapsed: '12s', at: 1000 }

test('the widget shows what pi-autoresearch shows above the editor for each state of its loop', () => {
  const on = view()
  assert.deepEqual(widgetFace(on, null, waiting), { kind: 'dashboard', log: on.log, running: null }, 'on with runs, even while the hobkin waits')
  assert.deepEqual(widgetFace(on, running, working), { kind: 'dashboard', log: on.log, running })
  const paused = view({ phase: 'paused' })
  assert.deepEqual(widgetFace(paused, running, working), { kind: 'paused', log: paused.log }, 'paused runs remain inspectable without showing a stale running experiment')
  assert.deepEqual(widgetFace(view({ phase: 'paused', log: parseLog(header) }), null, waiting), { kind: 'paused', log: null }, 'no empty table before the first result')
  assert.deepEqual(widgetFace(view({ phase: 'off' }), null, waiting), { kind: 'none' }, 'off shows nothing, as in Pi')

  // A session with no run yet: named once init_experiment wrote its header, and running its first benchmark.
  const named = view({ log: parseLog(header) })
  assert.deepEqual(widgetFace(named, null, working), { kind: 'awaiting', name: 'Faster sort' })
  assert.deepEqual(widgetFace(named, running, working), { kind: 'starting', name: 'Faster sort', command: './.auto/measure.sh' })
  assert.deepEqual(widgetFace(view({ log: null }), null, working), { kind: 'awaiting', name: null })

  // Before activation there is no active banner, including during goal discussion.
  assert.deepEqual(widgetFace(null, null, working), { kind: 'none' })
  assert.deepEqual(widgetFace(null, null, { state: 'waiting', mode: 'autoresearch' }), { kind: 'none' })
  assert.deepEqual(widgetFace(null, null, { state: 'working' }), { kind: 'none' })
})

test("the lines of a widget without a table are pi-autoresearch's own words, in its colors", () => {
  const plain = (face: Parameters<typeof widgetLine>[0]) => widgetLine(face).map(({ text }) => text).join('')
  assert.equal(plain({ kind: 'paused' }), '🔬 autoresearch paused — /autoresearch resume to continue')
  assert.equal(plain({ kind: 'awaiting', name: 'Faster sort' }), '🔬 autoresearch: Faster sort — awaiting first successful baseline')
  assert.equal(plain({ kind: 'awaiting', name: null }), '🔬 autoresearch active — initialize the experiment now with experiment_set')
  const starting = widgetLine({ kind: 'starting', name: 'Faster sort', command: './bench.sh' })
  assert.equal(starting.map(({ text }) => text).join(''), '🔬 running… │ Faster sort │ ./bench.sh │ waiting for first logged result')
  assert.deepEqual(starting.map(({ tone }) => tone), ['accent', 'warning', 'dim', 'dim', 'dim'])
})

test('the running experiment is the newest run_experiment still running, with its command and how long it has run', () => {
  const entries: ActivityEntry[] = [
    { id: 'tool:1', kind: 'tool', name: 'run_experiment', state: 'completed', input: '{"description":"baseline"}', at: 10 },
    { id: 'tool:2', kind: 'tool', name: 'experiment_run', state: 'running', input: '{"description":"insertion sort","command":"./bench.sh"}', experiment: { elapsed: '4s' }, at: 20 },
  ]
  assert.deepEqual(runningExperiment(entries), { command: './bench.sh', elapsed: '4s', at: 20 })
  assert.deepEqual(runningExperiment([{ ...entries[1]!, input: '{"description":"x"}', experiment: undefined }]), { command: './.auto/measure.sh', elapsed: undefined, at: 20 }, "2.0's default command")
  assert.equal(runningExperiment([entries[0]!]), null)
  assert.deepEqual(runningExperiment([{ ...entries[1]!, name: 'run_experiment' }]), { command: './bench.sh', elapsed: '4s', at: 20 }, "2.0's run_experiment")
  assert.deepEqual(runningExperiment([{ ...entries[1]!, name: 'experiment' }]), { command: './bench.sh', elapsed: '4s', at: 20 }, "2.3 and 2.4's experiment")
  // Under the table, as the fullscreen view adds it: the next run's number and its time so far.
  assert.equal(runningLine(8, { command: './bench.sh', elapsed: '4s', at: 20 }).map(({ text }) => text).join(''), '8  ⏳ running… 4s')
  assert.equal(runningExperiment(undefined), null)
})

test('six rows, four in a page as narrow as a terminal under 95 columns, all once opened; and only /autoresearch dashboard opens it', () => {
  assert.equal(rowsFor(900, false), 6)
  assert.equal(rowsFor(500, false), 4)
  assert.equal(rowsFor(900, true), 0)
  assert.equal(isDashboardCommand(' /autoresearch dashboard '), true)
  assert.equal(isDashboardCommand('/autoresearch dashboard fullscreen'), false)
  assert.equal(isDashboardCommand('/autoresearch export'), false)
})
