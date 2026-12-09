/**
 * Later, on the notice of a new version (`077-new-version`): the user puts that version off for a day. A newer version
 * shows at once. The choice is kept in the window's storage, so a reload, which a copy run from git has often, does
 * not bring the notice straight back. The watcher offers each notice once a window, so a version put off comes back
 * the first time the window opens after its day.
 */

/** How long Later keeps a version's notice away. */
export const LATER_MS = 24 * 60 * 60 * 1000
const KEY = 'hobkin:update-later'

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>

const windowStorage = (): Storage | undefined => {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

/** Whether the user said Later to this version less than a day ago. False wherever storage cannot be read. */
export function putOff(version: string, now = Date.now(), storage: Storage | undefined = windowStorage()): boolean {
  try {
    const kept: unknown = JSON.parse(storage?.getItem(KEY) ?? 'null')
    if (!kept || typeof kept !== 'object') return false

    const { version: putOffVersion, until } = kept as { version?: unknown; until?: unknown }
    return putOffVersion === version && typeof until === 'number' && now < until
  } catch {
    return false
  }
}

/** Keeps Later for this version, for a day from now. Where storage cannot be written, Later lasts until the window reloads. */
export function remindLater(version: string, now = Date.now(), storage: Storage | undefined = windowStorage()): number | null {
  try {
    if (!storage) return null
    const until = now + LATER_MS
    storage.setItem(KEY, JSON.stringify({ version, until }))
    return until
  } catch {
    // The notice is closed already; it only comes back sooner.
    return null
  }
}
