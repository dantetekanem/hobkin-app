import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { getRoutineAlertPreferences, setRoutineAlertApproval, setRoutineAlertChime, subscribeRoutineAlertPreferences } from '../src/features/routine-alerts/preferences.ts'

const files = new Map<string, string>()
const window = Object.assign(new EventTarget(), {
  localStorage: {
    getItem: (key: string) => files.get(key) ?? null,
    setItem: (key: string, value: string) => { files.set(key, value) },
  },
})
Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
beforeEach(() => files.clear())

const off = { approvedAt: null, chime: false }

test('approval belongs to one exact home and routine, and begins with the explicit user choice', () => {
  assert.deepEqual(getRoutineAlertPreferences('/home/a', 'check'), off)
  const start = Date.now()
  assert.equal(setRoutineAlertApproval('/home/a', 'check', true), true)
  const approvedAt = getRoutineAlertPreferences('/home/a', 'check').approvedAt!
  assert.ok(approvedAt >= start && approvedAt <= Date.now())
  setRoutineAlertChime('/home/a', 'check', true)
  assert.deepEqual(getRoutineAlertPreferences('/home/a', 'check'), { approvedAt, chime: true })
  assert.deepEqual(getRoutineAlertPreferences('/home/b', 'check'), off)
  assert.deepEqual(getRoutineAlertPreferences('/home/a', 'other'), off)
  assert.equal(setRoutineAlertApproval('/home/a', 'check', true), true)
  assert.equal(getRoutineAlertPreferences('/home/a', 'check').approvedAt, approvedAt)
  setRoutineAlertApproval('/home/a', 'check', false)
  assert.deepEqual(getRoutineAlertPreferences('/home/a', 'check'), off)
})

test('missing, malformed or unreachable storage never grants alerts', () => {
  assert.equal(setRoutineAlertApproval('', 'check', true), false)
  assert.equal(setRoutineAlertChime('/home/a', 'check', true), false)
  assert.deepEqual(getRoutineAlertPreferences('', 'check'), off)
  setRoutineAlertApproval('/home/a', 'check', true)
  const [key] = files.keys()
  for (const malformed of ['{', 'true', '{"approvedAt":"yes","chime":true}', '{"approvedAt":-9,"chime":true}']) {
    files.set(key!, malformed)
    assert.deepEqual(getRoutineAlertPreferences('/home/a', 'check'), off)
  }
  const original = window.localStorage.getItem
  window.localStorage.getItem = () => { throw new Error('unavailable') }
  try {
    assert.deepEqual(getRoutineAlertPreferences('/home/a', 'check'), off)
    assert.equal(setRoutineAlertApproval('/home/a', 'check', true), false)
  } finally { window.localStorage.getItem = original }
})

test('successful local writes and external storage changes notify subscribers', () => {
  let changes = 0
  const unsubscribe = subscribeRoutineAlertPreferences(() => { changes++ })
  setRoutineAlertApproval('/home/a', 'check', true)
  assert.equal(changes, 1)
  const storage = Object.assign(new Event('storage'), { key: [...files.keys()][0] })
  window.dispatchEvent(storage)
  assert.equal(changes, 2)
  unsubscribe()
  setRoutineAlertApproval('/home/a', 'check', false)
  assert.equal(changes, 2)
})
