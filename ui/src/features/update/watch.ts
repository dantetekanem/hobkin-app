/** The version an `update-ready` event or an `update_status` answer names, or null when it names none. */
export function readyVersion(value: unknown): string | null {
  const version = typeof value === 'object' && value !== null ? (value as { version?: unknown }).version : value
  return typeof version === 'string' && version.trim() !== '' ? version.trim() : null
}

export interface UpdateWatchDeps {
  status: () => Promise<unknown>
  onReady: (listener: (payload: unknown) => void) => Promise<() => void>
  show: (version: string) => void
  /** The shell supports updates but has none installed yet. No network check has been requested. */
  available?: () => void
}

/**
 * Tells `show` which version is ready: the one the shell already holds, and any that arrives later. A window outside
 * the Mac app, or a shell without the updater, makes both calls fail, and then nothing is shown. Returns how to stop.
 */
export function watchUpdate({ status, onReady, show, available }: UpdateWatchDeps): () => void {
  let stopped = false
  let shown: string | null = null
  const ready = (payload: unknown) => {
    const version = readyVersion(payload)
    if (stopped || !version || version === shown) return
    shown = version
    show(version)
  }
  let unlisten: (() => void) | null = null
  // Await registration before reading the snapshot so no install can fall between the two.
  const read = () => {
    if (stopped || shown) return
    status().then((value) => {
      if (stopped || shown) return
      if (value === null) available?.()
      else ready(value)
    }, () => {})
  }
  onReady(ready).then((stop) => {
    if (stopped) return stop()
    unlisten = stop
    read()
  }, read)
  return () => {
    stopped = true
    unlisten?.()
  }
}
