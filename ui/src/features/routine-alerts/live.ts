import { inSoundQuietHours } from '#shared/protocol/ui-settings.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import type { HostState } from '@/lib/host/state.ts'
import { shell, windowInFront } from '@/lib/native.ts'
import { play } from '@/features/sound/index.ts'
import { useSettings } from '@/features/settings/store.ts'
import { RoutineAlertController, ROUTINE_ALERT_EXPIRY_MS, sameSignal, type RoutineAlert, type RoutineAlertAction } from './controller.ts'
import { getRoutineAlertPreferences, subscribeRoutineAlertPreferences } from './preferences.ts'

function liveHome(host: HostState): string | null {
  return host.link === 'open' && host.snapshotReady ? host.home : null
}

function enabled(host: HostState, id: string): boolean {
  const matching = Array.isArray(host.snapshot.schedules) ? host.snapshot.schedules.filter(row => row?.id === id) : []
  return matching.length === 1 && matching[0].enabled === true
}

function isAlert(value: unknown): value is RoutineAlert {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return ['routineId', 'runId', 'blockId', 'driftId', 'title', 'body'].every(key => typeof row[key] === 'string' && row[key] !== '') &&
    typeof row.at === 'number' && Number.isFinite(row.at) && (row.kind === undefined || row.kind === 'routine')
}

export function routineAlertFacts(host: HostState): { home: string | null; alerts: RoutineAlert[] } {
  const home = liveHome(host)
  const rows = host.snapshot.routineAlerts
  return { home, alerts: home && Array.isArray(rows) ? rows.filter(isAlert).filter(alert => enabled(host, alert.routineId)) : [] }
}

export function alertAnswer(home: string, alert: RoutineAlert, action: RoutineAlertAction) {
  if (action === 'snooze' || alert.kind === 'routine') return null
  return { home, scheduleId: alert.routineId, runId: alert.runId, blockId: alert.blockId, driftId: alert.driftId, action: action === 'end' ? 'end' as const : 'still' as const }
}

const desktop = {
  notices: async () => (await shell()).notices,
  front: windowInFront,
  chime: () => play('nudge'),
  soundOn: () => {
    const state = useSettings.getState()
    return state.sound && !inSoundQuietHours(state.soundQuietHours)
  },
  answer: (args: NonNullable<ReturnType<typeof alertAnswer>>) => runCommand('routine.alertAnswer', args),
}

/** Connects the window's live store to exactly one alert surface; it never moves keyboard focus. */
export function startRoutineAlerts(show: (alert: RoutineAlert | null) => void, ports = desktop) {
  let stopped = false
  let current: { home: string; controller: RoutineAlertController } | null = null
  let displayed: RoutineAlert | null = null
  const display = (alert: RoutineAlert | null) => { displayed = alert; show(alert) }
  let inFront = false
  let sampling = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const answers = new Set<string>()
  const clicks = new Map<string, { alert: RoutineAlert; open: () => void; expires: number }>()
  let unlisten: (() => void) | undefined
  const noticesReady = ports.notices().then(async notices => {
    if (!notices || stopped) return null
    unlisten = await notices.onOpen((key, action) => {
      const click = clicks.get(key)
      if (!click) return
      clicks.delete(key)
      if (Date.now() >= click.expires) return
      if (!action) click.open()
      else if (click.alert.kind !== 'routine') void respond(action, click.alert, true).catch(() => {
        // A response that couldn't be saved stays available when the user returns.
        click.open()
      })
    })
    if (stopped) { unlisten(); return null }
    return notices
  }).catch(() => null)

  function clear() {
    current?.controller.dispose()
    current = null
    clicks.clear()
    display(null)
  }

  function active(home: string, alert: RoutineAlert) {
    const facts = routineAlertFacts(hostStore.getState())
    return facts.home === home && facts.alerts.some(row => sameSignal(row, alert))
  }

  function connect(home: string) {
    const controller = new RoutineAlertController({
      homeId: home,
      storage: { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) },
      preferences: id => getRoutineAlertPreferences(home, id),
      enabled: id => liveHome(hostStore.getState()) === home && enabled(hostStore.getState(), id),
      focused: () => inFront,
      active: alert => active(home, alert),
      banner: display,
      chime: () => { if (inFront && ports.soundOn()) ports.chime() },
      notify: async (alert, onClick) => {
        const approvedAt = getRoutineAlertPreferences(home, alert.routineId).approvedAt
        const valid = () => !stopped && current?.controller === controller && active(home, alert) && approvedAt !== null &&
          getRoutineAlertPreferences(home, alert.routineId).approvedAt === approvedAt && Date.now() - alert.at < ROUTINE_ALERT_EXPIRY_MS
        const notices = await noticesReady
        if (!notices || !valid()) return
        const permission = await notices.permission(false)
        const front = await ports.front()
        if (!valid()) return
        if (front) {
          inFront = true
          onClick(true) // No native notice was sent; deliver the banner instead.
          return
        }
        if (permission !== 'granted') return
        const preferences = getRoutineAlertPreferences(home, alert.routineId)
        const key = `routine-alert:${crypto.randomUUID()}`
        clicks.set(key, { alert, open: onClick, expires: alert.at + ROUTINE_ALERT_EXPIRY_MS })
        try {
          await notices.send({ key, title: alert.title, body: alert.body, focusCheck: alert.kind !== 'routine', chime: preferences.chime && ports.soundOn() })
        } catch { clicks.delete(key) }
      },
    })
    current = { home, controller }
  }

  function refresh() {
    if (stopped) return
    clearTimeout(timer)
    const { home, alerts } = routineAlertFacts(hostStore.getState())
    if (current?.home !== home) {
      clear()
      if (home) connect(home)
    }
    current?.controller.reconcile()
    for (const [key, click] of clicks) if (Date.now() >= click.expires) clicks.delete(key)
    const nextExpiry = Math.min(...alerts.map(alert => alert.at + ROUTINE_ALERT_EXPIRY_MS).filter(at => at > Date.now()))
    if (Number.isFinite(nextExpiry)) timer = setTimeout(refresh, Math.max(1, nextExpiry - Date.now()))
    if (!current || sampling || !alerts.some(alert => current?.controller.canDeliver(alert))) return
    const connected = current
    sampling = true
    void ports.front().then(focused => {
      if (stopped || current !== connected) return
      const facts = routineAlertFacts(hostStore.getState())
      if (facts.home !== connected.home) return
      inFront = focused
      for (const alert of facts.alerts) connected.controller.deliver(alert)
    }).catch(() => {}).finally(() => {
      sampling = false
      if (!stopped && current && current !== connected) refresh()
    })
  }

  async function respond(action: RoutineAlertAction, alert: RoutineAlert, native = false) {
    const connected = current
    if (!connected || (!native && displayed !== alert) || !connected.controller.canAct(alert, native)) return
    const key = JSON.stringify([connected.home, alert.routineId, alert.runId, alert.blockId, alert.driftId])
    if (answers.has(key)) return
    const answer = alertAnswer(connected.home, alert, action)
    answers.add(key)
    try {
      if (answer) await ports.answer(answer)
      if (current === connected && connected.controller.canAct(alert, native) && !connected.controller.act(action, alert, native)) {
        throw Error('Could not save the routine alert response.')
      }
    } catch (error) {
      if (current === connected && connected.controller.canAct(alert, native)) throw error
    } finally { answers.delete(key) }
  }

  const unsubscribe = hostStore.subscribe((host, before) => {
    if (liveHome(host) !== liveHome(before) || host.snapshot.routineAlerts !== before.snapshot.routineAlerts || host.snapshot.schedules !== before.snapshot.schedules) refresh()
  })
  const unprefs = subscribeRoutineAlertPreferences(refresh)
  refresh()
  return {
    act: (action: RoutineAlertAction, alert: RoutineAlert) => respond(action, alert),
    stop() {
      stopped = true
      unsubscribe(); unprefs(); clearTimeout(timer); unlisten?.(); clear()
    },
  }
}
