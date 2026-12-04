import { hostStore, runCommand } from '../../lib/host/client.ts'
import { extraPreferences } from './extra-preferences.ts'
import { pickFilePreferences, readFilePreferences } from './file-preferences.ts'
import { useSettingsFileStatus } from './file-status.ts'
import { SettingsSync } from './file-sync.ts'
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

export function startFileSettings() {
  let home = cached(LAST_HOME) ?? undefined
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
        const target = home
        const file = await runCommand('settings.read')
        if (target === home && connected()) useSettingsFileStatus.setState({ path: file.path })
        return file
      },
      save: (version, values) => {
        if (!connected()) throw Error('Waiting to reconnect to this home.')
        return runCommand('settings.save', { version, values })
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
    }
    useSettingsFileStatus.setState({ path: 'ui-settings.json' })
    refresh()
  }
  const stopSettings = useSettings.subscribe(changed)
  const stopExtra = extraPreferences.subscribe(changed)
  const stopHost = hostStore.subscribe((state, before) => {
    if (state.link !== before.link || state.home !== before.home) follow()
  })
  const visible = () => { if (!document.hidden) refresh() }
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', visible)
  follow()
  return () => {
    sync.stop(); clearTimeout(scheduled); stopSettings(); stopExtra(); stopHost()
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', visible)
  }
}
