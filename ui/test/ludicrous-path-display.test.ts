import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LudicrousRun } from '#shared/protocol/ludicrous.ts'
import { pathOf, phaseLine } from '../src/features/work/ludicrous-page.ts'

const observations = [
  [null, 'idea', []],
  [{ phase: 'planning' }, 'planning', ['idea']],
  [{ phase: 'plan-ready' }, 'plan', ['idea', 'planning']],
  [{ phase: 'building' }, 'building', ['idea', 'planning', 'plan']],
  [{ phase: 'waiting' }, 'waiting', ['idea', 'planning', 'plan']],
  [{ phase: 'compiling', compiling: 'stop' }, 'stopped', ['idea', 'planning', 'plan']],
  [{ phase: 'compiling', compiling: 'done' }, 'done', ['idea', 'planning', 'plan', 'building']],
  [{ phase: 'stopped', planned: false }, 'idea', []],
  [{ phase: 'stopped', planned: true }, 'stopped', ['idea', 'planning', 'plan']],
  [{ phase: 'done' }, 'done', ['idea', 'planning', 'plan', 'building']],
] as const

function checkPath(path: ReturnType<typeof pathOf>, at: string, passed: readonly string[]) {
  assert.equal(path.at, at)
  assert.deepEqual(path.passed, passed)
}

test('the path projection matches each modeled display observation', () => {
  for (const [run, at, passed] of observations) {
    checkPath(pathOf(run as LudicrousRun | null), at, passed)
  }
})

test('Stop stays pending while any external packet is queued, running or unconfirmed', () => {
  const run = { phase: 'compiling', compiling: 'stop', packetWorkers: { queued: 0, running: 0, unknown: 0 } } as LudicrousRun
  for (const status of ['queued', 'running', 'unknown'] as const) {
    const pending = { ...run, packetWorkers: { ...run.packetWorkers!, [status]: 1 } }
    assert.deepEqual(pathOf(pending), { at: 'building', passed: ['idea', 'planning', 'plan'], working: false })
    assert.match(phaseLine(pending), /waiting.*worker/i)
  }
  assert.equal(pathOf(run).at, 'stopped')
})

test('the trace comparison rejects a detour marked as completed building', () => {
  const path = pathOf({ phase: 'waiting' } as LudicrousRun)
  assert.throws(() => checkPath({ ...path, passed: [...path.passed, 'building'] }, 'waiting', ['idea', 'planning', 'plan']), assert.AssertionError)
})
