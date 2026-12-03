import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ActivityEntry, ExperimentFacts } from '#shared/protocol/activity.ts'
import { stepsOf } from '../src/features/agent-activity/steps.ts'

const call = (id: string, name: string, input: unknown, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: `tool:${id}`, kind: 'tool', name, state: 'completed', input: JSON.stringify(input), output: '', ...extra,
})

test("each of pi-autoresearch's calls is a step of its own with its arguments and facts, never one of the commands or other tools around it", () => {
  const facts: ExperimentFacts = { run: 1, status: 'keep', description: 'baseline', metric: 40.7, metricName: 'total_ms', metricUnit: 'ms', logged: true }
  const entries: ActivityEntry[] = [
    call('1', 'bash', { command: 'git checkout -b autoresearch/sort' }),
    call('2', 'init_experiment', { name: 'Faster sort', metric_name: 'total_ms' }, { output: '✅ Experiment initialized' }),
    call('3', 'run_experiment', { description: 'baseline' }, { experiment: facts, output: '✅ KEEP #1: baseline' }),
    call('4', 'run_experiment', { description: 'Use insertion sort' }, { state: 'running', experiment: { elapsed: '4s' }, output: 'building…' }),
    call('5', 'bash', { command: 'cat .auto/log.jsonl' }),
  ]

  const steps = stepsOf(entries)
  assert.deepEqual(steps.map((step) => step.kind), ['shell', 'experiment', 'experiment', 'experiment', 'shell'])
  const [, init, kept, running] = steps
  assert.ok(init?.kind === 'experiment' && kept?.kind === 'experiment' && running?.kind === 'experiment')
  assert.deepEqual([init.name, init.args.name, init.output], ['init_experiment', 'Faster sort', '✅ Experiment initialized'])
  assert.deepEqual([kept.name, kept.state, kept.facts], ['run_experiment', 'done', facts])
  assert.deepEqual([running.state, running.facts], ['running', { elapsed: '4s' }])
  // A job that ended while the run was out stopped it.
  const stopped = stepsOf(entries, { ended: true })[3]
  assert.equal(stopped?.kind === 'experiment' && stopped.state, 'stopped')
})

test('inside a codemode script a call of pi-autoresearch is drawn as its own step too', () => {
  const entries: ActivityEntry[] = [
    call('script', 'codemode', { code: 'await run_experiment({ description: "x" })' }),
    call('inner', 'run_experiment', { description: 'x' }, { parent: 'tool:script', experiment: { run: 2, status: 'discard', description: 'x', logged: true } }),
  ]
  const [script] = stepsOf(entries)
  assert.ok(script?.kind === 'codemode')
  assert.deepEqual(script.calls.map((step) => step.kind), ['experiment'])
})
