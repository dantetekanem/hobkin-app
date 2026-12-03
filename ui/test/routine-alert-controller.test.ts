import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RoutineAlertController, type RoutineAlert } from '../src/features/routine-alerts/controller.ts'

const NOW = 100_000_000
const drift = (patch: Partial<RoutineAlert> = {}): RoutineAlert => ({ routineId: 'focus', runId: 'run', blockId: 'block', driftId: 'drift', title: 'Focus', body: 'Check in?', at: NOW, ...patch })
const fixture = () => {
  const state = { active: true, now: NOW, approvedAt: NOW - 1000 as number | null, enabled: true, focused: true, fail: false, chime: true }
  const data = new Map<string, string>()
  const banners: (RoutineAlert | null)[] = []
  const notices: (() => void)[] = []
  let chimes = 0
  const controller = (homeId = 'home') => new RoutineAlertController({
    homeId, storage: { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { if (state.fail) throw Error('disk'); data.set(key, value) } },
    preferences: () => ({ approvedAt: state.approvedAt, chime: state.chime }), enabled: () => state.enabled, active: () => state.active, focused: () => state.focused, now: () => state.now,
    banner: (alert) => banners.push(alert), notify: (_, click) => { notices.push(click) }, chime: () => { chimes++ },
  })
  return { state, banners, notices, controller, get chimes() { return chimes } }
}

test('only newly approved enabled and recent drifts can interrupt', () => {
  const f = fixture(), c = f.controller()
  f.state.approvedAt = null
  assert.equal(c.deliver(drift()), false)
  f.state.approvedAt = NOW + 1
  assert.equal(c.deliver(drift()), false)
  f.state.approvedAt = NOW - 1000
  f.state.enabled = false
  assert.equal(c.deliver(drift()), false)
  f.state.enabled = true
  f.state.now += 31 * 60_000
  assert.equal(c.deliver(drift()), false)
  assert.equal(f.banners.length, 0)
  assert.equal(f.chimes, 0)
})

test('claims persist before displaying and isolate homes', () => {
  const f = fixture(), c = f.controller()
  f.state.fail = true
  assert.equal(c.deliver(drift()), false)
  assert.equal(f.banners.length, 0)
  f.state.fail = false
  assert.equal(c.deliver(drift()), true)
  assert.equal(f.chimes, 1)
  assert.equal(f.controller().deliver(drift()), false)
  assert.equal(f.controller('other').deliver(drift()), true)
})

test('native delivery does not open another surface until the user clicks and revocation invalidates click', () => {
  const f = fixture(), c = f.controller()
  f.state.focused = false
  assert.equal(c.deliver(drift()), true)
  assert.deepEqual(f.banners, [])
  assert.equal(f.chimes, 0)
  f.notices[0]!()
  assert.deepEqual(f.banners, [drift()])
  f.state.approvedAt = null
  c.reconcile()
  f.notices[0]!()
  assert.deepEqual(f.banners, [drift(), null])
})

test('acknowledging never resurfaces the same drift; snooze and end suppress until their boundaries', () => {
  const f = fixture(), c = f.controller()
  const fresh = (driftId: string, blockId = 'block') => drift({ driftId, blockId, at: f.state.now })
  assert.equal(c.deliver(drift()), true)
  assert.equal(c.act('still-on-task', drift()), true)
  assert.equal(c.deliver(drift()), false)
  assert.equal(c.deliver(fresh('2')), true)
  assert.equal(c.act('snooze', fresh('2')), true)
  f.state.now += 29 * 60_000
  const snoozed = fresh('3')
  assert.equal(f.controller().deliver(snoozed), false)
  f.state.now += 60_000
  assert.equal(c.deliver(snoozed), false, 'no replay of a drift observed during snooze')
  assert.equal(c.deliver(fresh('4')), true)
  assert.equal(c.act('end', fresh('4')), true)
  assert.equal(f.controller().deliver(fresh('5')), false)
  assert.equal(c.deliver(fresh('5', 'next')), true)
})

test('a delayed native click cannot resurrect a replaced or disposed alert', () => {
  const f = fixture(), c = f.controller()
  f.state.focused = false
  c.deliver(drift())
  f.state.focused = true
  const newer = drift({ driftId: 'newer' })
  c.deliver(newer)
  f.notices[0]!()
  assert.deepEqual(f.banners, [newer])
  f.state.focused = false
  c.deliver(drift({ driftId: 'third' }))
  c.dispose()
  f.notices[1]!()
  assert.deepEqual(f.banners, [newer, null])
})

test('different routines wait for their own turn and disappearing signals cannot resurface', () => {
  const f = fixture(), c = f.controller()
  const other = drift({ routineId: 'other' })
  assert.equal(c.deliver(drift()), true)
  assert.equal(c.deliver(other), true)
  assert.deepEqual(f.banners, [drift()])
  assert.equal(c.act('still-on-task', drift()), true)
  assert.deepEqual(f.banners.at(-1), other)
  f.state.active = false
  c.reconcile()
  assert.equal(f.banners.at(-1), null)
})

test('stale actions and failed persistence cannot alter current delivery state', () => {
  const f = fixture(), c = f.controller()
  c.deliver(drift())
  const newer = drift({ driftId: 'newer' })
  assert.equal(c.deliver(newer), true)
  assert.equal(c.act('end', drift()), false)
  f.state.fail = true
  assert.equal(c.act('snooze', newer), false)
  assert.deepEqual(f.banners.at(-1), newer)
  f.state.fail = false
  assert.equal(c.act('snooze', newer), true)
  assert.equal(f.banners.at(-1), null)
})
