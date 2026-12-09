import { describe, expect, test } from 'bun:test'
import { hostStore } from '../src/lib/host/client.ts'
import type { NativeFocusAction, NoticeShell } from '../src/lib/native.ts'
import type { RoutineAlert } from '../src/features/routine-alerts/controller.ts'
import { setRoutineAlertApproval, setRoutineAlertChime } from '../src/features/routine-alerts/preferences.ts'
import { alertAnswer, routineAlertFacts, startRoutineAlerts } from '../src/features/routine-alerts/live.ts'
import { initialHostState, type HostState } from '../src/lib/host/state.ts'

const alert = { routineId: 'focus', runId: 'run', blockId: 'block', driftId: 'drift', title: 'Focus check', body: 'Still on task?', at: 123 }
const connected = { ...initialHostState, link: 'open' as const, snapshotReady: true, home: '/home' }
const schedules = [{ id: 'focus', enabled: true }]

test('the live connection routes three native choices without a banner or second sound, and an unapproved check stays silent', async () => {
  const saved = hostStore.getState()
  const globals = ['window', 'localStorage'] as const
  const descriptors = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key))
  const values = new Map<string, string>()
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { localStorage: storage }) })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  const notices: Parameters<NoticeShell['send']>[0][] = []
  const banners: RoutineAlert[] = []
  const answers: string[] = []
  let click!: (key: string, action?: NativeFocusAction) => void
  let front = false, chimes = 0
  const live = startRoutineAlerts(row => { if (row) banners.push(row) }, {
    notices: async () => ({ permission: async () => 'granted', send: async notice => { notices.push(notice) }, onOpen: async listener => { click = listener; return () => {} } }),
    front: async () => front, soundOn: () => true, chime: () => { chimes++ }, answer: async args => { answers.push(args.action); return { ok: true } },
  })
  async function publish(blockId: string, driftId: string) {
    const row = { ...alert, runId: `${blockId}-${driftId}`, at: Date.now() - (driftId === 'unapproved' ? 1000 : 0), blockId, driftId }
    hostStore.setState({ ...connected, snapshot: { schedules, routineAlerts: [row] } })
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  try {
    await publish('one', 'unapproved')
    expect(notices.length + banners.length + chimes).toBe(0)
    setRoutineAlertApproval('/home', 'focus', true)
    setRoutineAlertChime('/home', 'focus', true)
    await publish('one', 'first')
    for (const [index, action] of (['still-on-task', 'snooze', 'end'] as const).entries()) {
      expect(notices).toHaveLength(index + 1)
      const sent = notices[index]!
      expect([sent.focusCheck, sent.chime]).toEqual([true, true])
      click(sent.key, action)
      click(sent.key, action)
      await Promise.resolve()
      if (action === 'still-on-task') await publish('one', 'second')
      if (action === 'snooze') {
        await publish('one', 'during-snooze')
        expect(notices).toHaveLength(2)
        await publish('two', 'third')
      }
    }
    await publish('two', 'after-end')
    expect(answers).toEqual(['still', 'end'])
    expect(notices).toHaveLength(3)
    expect(banners.length + chimes).toBe(0)
    front = true
    await publish('three', 'same-drift')
    front = false
    await publish('three', 'same-drift')
    expect([banners.length, chimes, notices.length]).toEqual([1, 1, 3])
  } finally {
    live.stop()
    hostStore.setState(saved, true)
    globals.forEach((key, index) => { const descriptor = descriptors[index]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key) })
  }
})

describe('routine alert live facts', () => {
  test('feedback references the exact home and run; snooze and generic dismissal stay local', () => {
    const args = { home: '/home', scheduleId: 'focus', runId: 'run', blockId: 'block', driftId: 'drift' }
    expect(alertAnswer('/home', alert, 'still-on-task')).toEqual({ ...args, action: 'still' })
    expect(alertAnswer('/home', alert, 'end')).toEqual({ ...args, action: 'end' })
    expect(alertAnswer('/home', alert, 'snooze')).toBeNull()
    expect(alertAnswer('/home', { ...alert, kind: 'routine' }, 'still-on-task')).toBeNull()
  })
  test('consumes only a ready home and the exact enabled schedule', () => {
    expect(routineAlertFacts({ ...connected, snapshot: { schedules, routineAlerts: [alert] } })).toEqual({ home: '/home', alerts: [alert] })
    for (const snapshot of [
      { schedules: [{ id: 'other', enabled: true }], routineAlerts: [alert] },
      { schedules: [{ id: 'focus', enabled: false }], routineAlerts: [alert] },
      { schedules: [...schedules, ...schedules], routineAlerts: [alert] },
      { schedules, routineAlerts: [{ ...alert, at: 'yesterday' }] },
      { schedules, routineAlerts: [{ ...alert, runId: '' }] },
      { schedules, routineAlerts: [alert, { ...alert, runId: 'replacement' }] },
      { schedules, routineAlerts: [{ ...alert, kind: 'unknown' }] },
    ]) expect(routineAlertFacts({ ...connected, snapshot: snapshot as HostState['snapshot'] }).alerts).toEqual([])
  })
  test('preserves generic alerts so the banner can offer acknowledgment only', () => {
    const generic = { ...alert, kind: 'routine' as const }
    expect(routineAlertFacts({ ...connected, snapshot: { schedules, routineAlerts: [generic] } }).alerts).toEqual([generic])
  })
  test('does not use retained facts from a disconnected or pre-hello home', () => {
    const snapshot = { schedules, routineAlerts: [alert] }
    expect(routineAlertFacts({ ...connected, snapshotReady: false, snapshot }).home).toBeNull()
    expect(routineAlertFacts({ ...connected, link: 'lost', snapshot }).home).toBeNull()
    expect(routineAlertFacts({ ...connected, owner: { state: 'failed', message: 'fixture' }, snapshot }).home).toBeNull()
    expect(routineAlertFacts({ ...connected, snapshot: { ...snapshot, connection: 'offline' } }).home).toBeNull()
  })
})
