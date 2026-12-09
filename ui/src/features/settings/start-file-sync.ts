import { getPreferenceSchema, isSavedPreference, type PreferenceValue } from 'hobkin/src/cli/ui-preferences-contract.mjs'
import { MAIN_SETTINGS_KEYS } from '#shared/protocol/ui-settings.ts'
import { isLivePreferenceKey } from '#shared/protocol/ui-drive-settings.ts'
import { overlayOpen } from '../../app/key-page.ts'
import { hostStore, runCommand } from '../../lib/host/client.ts'
import { extraPreferences } from './extra-preferences.ts'
import { pickFilePreferences, readFilePreferences } from './file-preferences.ts'
import { useSettingsFileStatus } from './file-status.ts'
import { SettingsSync } from './file-sync.ts'
import { useNativeBrowser } from './native-browser.ts'
import { useSettings } from './store.ts'

// The old stores still supply first paint and work without a host. Track only *which* edits await delivery.
const LAST_HOME = 'hobkin-ui-settings-home'
const checkpoint = (home?: string) => `hobkin-ui-settings-sync:${home ?? ''}`
const switchedCache = (home: string) => `hobkin-ui-settings-offline:${home}`
function cached(key: string): string | null { try { return localStorage.getItem(key) } catch { return null } }
function keep(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch { /* Session-only cache. */ }
}
function json(key: string) { try { return JSON.parse(cached(key) ?? 'null') } catch { return null } }

type RefreshStatus = Awaited<ReturnType<SettingsSync['applyVersion']>>
type RefreshVersion = (key: string, version: string, signal: AbortSignal) => Promise<RefreshStatus>
export type LivePreferenceRead = { status: 'applied'; value: PreferenceValue | null } | { status: 'pending' | 'unavailable' }
type ReadLive = (key: string, signal: AbortSignal) => LivePreferenceRead
let refreshVersion: RefreshVersion | undefined
let readLive: ReadLive | undefined

/** Called only by the admitted main window's live-settings adapter, never a second sync writer. */
export async function applyFileSettingsVersion(key: string, version: string, signal: AbortSignal): Promise<RefreshStatus> {
  return refreshVersion?.(key, version, signal) ?? 'unavailable'
}

/** A query never refreshes or writes, and does not read a persisted or private fallback. */
export function readFileSettingsLive(key: string, signal: AbortSignal): LivePreferenceRead {
  return readLive?.(key, signal) ?? { status: 'unavailable' }
}

function pathValue(values: unknown, path: readonly string[]): unknown {
  let value = values
  for (const segment of path) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, segment)) return undefined
    value = (value as Record<string, unknown>)[segment]
  }
  return value
}

export function startFileSettings() {
  let home = cached(LAST_HOME) ?? undefined
  let boundEpoch: number | undefined
  const local = () => ({ ...pickFilePreferences(useSettings.getState()), ...extraPreferences.read(home) })
  const apply = (values: Record<string, unknown>) => {
    useSettings.setState(readFilePreferences(values))
    extraPreferences.apply(values, home)
  }
  const connected = () => hostStore.getState().link === 'open' && hostStore.getState().home === home
  const make = () => {
    const held = json(checkpoint(home))
    return new SettingsSync({ local, apply,
      read: async () => {
        const target = home, epoch = hostStore.getState().epoch
        const file = await runCommand('settings.read')
        if (target !== home || !connected() || epoch !== hostStore.getState().epoch) throw Error('Waiting to reconnect to this home.')
        useSettingsFileStatus.setState({ path: file.path })
        return file
      },
      save: async (version, values) => {
        if (!connected()) throw Error('Waiting to reconnect to this home.')
        const target = home, epoch = hostStore.getState().epoch
        const saved = await runCommand('settings.save', { version, values })
        if (target !== home || !connected() || epoch !== hostStore.getState().epoch) throw Error('Waiting to reconnect to this home.')
        return saved
      },
      problem: message => useSettingsFileStatus.setState({ problem: message }),
      remember: (migrate, paths) => {
        keep(checkpoint(home), JSON.stringify({ migrate, paths }))
        if (home && !paths.length) keep(switchedCache(home), null)
      },
    }, held?.migrate !== false, held?.paths)
  }
  let sync = make()
  const refresh = () => {
    if (connected()) {
      useSettingsFileStatus.setState({ problem: null })
      void sync.refresh()
    }
  }
  let scheduled: ReturnType<typeof setTimeout> | undefined
  let switching = false
  const changed = () => {
    if (!switching && sync.changed() && connected()) {
      clearTimeout(scheduled)
      scheduled = setTimeout(refresh, 50)
    }
  }
  const follow = () => {
    const host = hostStore.getState()
    if (host.link !== 'open' || !host.home) return
    if (host.home !== home) {
      sync.stop()
      switching = true
      try {
        if (home) {
          // Keep undelivered edits with their original home, not the next host's file.
          if (json(checkpoint(home))?.paths?.length) keep(switchedCache(home), JSON.stringify(local()))
          home = host.home
          apply(json(switchedCache(home)) ?? { lastCompute: extraPreferences.read(home).lastCompute })
        } else {
          // Local changes made before the very first hello belong to this home.
          const unbound = cached(checkpoint())
          if (unbound) { keep(checkpoint(host.home), unbound); keep(checkpoint(), null) }
          home = host.home
        }
        keep(LAST_HOME, home)
        sync = make()
      } finally { switching = false }
    } else if (boundEpoch !== undefined && boundEpoch !== host.epoch) {
      // A new socket to the same home must not reuse a flight from the old connection.
      sync.stop()
      sync = make()
    }
    boundEpoch = host.epoch
    useSettingsFileStatus.setState({ path: 'ui-settings.json' })
    refresh()
  }
  const interactive = () => {
    const active = document.activeElement
    return useNativeBrowser.getState().saving || overlayOpen(document) ||
      (active?.closest('[data-settings-root]') && active.matches('input, textarea, [contenteditable="true"]'))
  }
  const observedValue = (path: readonly string[]) => {
    const root = path[0]!
    const value = (MAIN_SETTINGS_KEYS as readonly string[]).includes(root) ?
      pathValue(useSettings.getState(), [root]) : extraPreferences.readNamed(root)
    return pathValue(value, path.slice(1))
  }
  const observe: ReadLive = (key, signal) => {
    if (signal.aborted || !home || !connected() || document.hidden || !isLivePreferenceKey(key)) return { status: 'unavailable' }
    const schema = getPreferenceSchema(key)
    if (!schema) return { status: 'unavailable' }
    if (!sync.canObserve || interactive() || (key === 'themeChoice' && useSettings.getState().customTheme)) return { status: 'pending' }
    const value = observedValue(schema.path)
    if (schema.default === null && (value === null || value === undefined)) return { status: 'applied', value: null }
    return isSavedPreference(key, value) ? { status: 'applied', value } : { status: 'unavailable' }
  }
  readLive = observe
  const exact: RefreshVersion = async (key, version, signal) => {
    const schema = getPreferenceSchema(key)
    if (!schema || !isLivePreferenceKey(key)) return 'unavailable'
    const instance = sync
    const epoch = hostStore.getState().epoch
    const requestedHome = home
    const sameWindow = () => instance === sync && !!requestedHome && requestedHome === home && connected() && epoch === hostStore.getState().epoch && !document.hidden
    const current = () => sameWindow() && !signal.aborted
    // These can contain incomplete input that hasn't changed a durable settings field yet.
    const canHydrate = () => !interactive() && !(key === 'themeChoice' && useSettings.getState().customTheme)
    const status = await instance.applyVersion(version, current, values => {
      const written = pathValue(values, schema.path)
      const expected = written === undefined ? schema.default : written
      if (written !== undefined && !isSavedPreference(key, written)) return false
      // Some sparse preferences intentionally read as absent (e.g. routine group choices).
      const actual = observedValue(schema.path)
      return Object.is(actual === undefined && schema.default === null ? null : actual, expected)
    }, canHydrate)
    return status
  }
  refreshVersion = exact
  const stopSettings = useSettings.subscribe(changed)
  const stopExtra = extraPreferences.subscribe(changed)
  const stopHost = hostStore.subscribe((state, before) => {
    if (state.link !== before.link || state.home !== before.home || state.epoch !== before.epoch) follow()
  })
  const visible = () => { if (!document.hidden) refresh() }
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', visible)
  follow()
  return () => {
    if (refreshVersion === exact) refreshVersion = undefined
    if (readLive === observe) readLive = undefined
    sync.stop(); clearTimeout(scheduled); stopSettings(); stopExtra(); stopHost()
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', visible)
  }
}
