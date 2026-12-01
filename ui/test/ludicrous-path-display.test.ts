import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LudicrousRun } from '#shared/protocol/ludicrous.ts'
import { pathOf } from '../src/features/work/ludicrous-page.ts'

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

test('the trace comparison rejects a detour marked as completed building', () => {
  const path = pathOf({ phase: 'waiting' } as LudicrousRun)
  assert.throws(() => checkPath({ ...path, passed: [...path.passed, 'building'] }, 'waiting', ['idea', 'planning', 'plan']), assert.AssertionError)
})
