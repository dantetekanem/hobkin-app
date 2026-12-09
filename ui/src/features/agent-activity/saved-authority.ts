import { MAIN_ACTIVITY, sameEntry, type ActivityEntry, type JobActivity } from '#shared/protocol/activity.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'

/** Saved-session rows may outlive a connection. Only attest entries read from this live owner. */
const received = new WeakMap<ActivityEntry, { run: string; epoch: number; home: string | null; owner: unknown }>()
export async function nativeOwnerRead<T>(read: () => Promise<T>, accept?: (value: T, owner: ReturnType<typeof hostStore.getState>) => void): Promise<T> {
  const before = hostStore.getState()
  if (!isLive(before) || !before.snapshotReady) throw Object.assign(new Error('Connection changed'), { code: 'disconnected' })
  const page = await read()
  const now = hostStore.getState()
  if (!isLive(now) || !now.snapshotReady || before.epoch !== now.epoch || before.home !== now.home || before.owner !== now.owner) throw Object.assign(new Error('Connection changed'), { code: 'disconnected' })
  accept?.(page, now)
  return page
}

export async function nativeSavedPage<T extends { steps: readonly ActivityEntry[] }>(run: string, read: () => Promise<T>): Promise<T> {
  return nativeOwnerRead(read, (page, now) => {
    for (const step of page.steps) received.set(step, { run, epoch: now.epoch, home: now.home, owner: now.owner })
  })
}

/** A DOM marker is scoped to the specific entries that the native page actually received. */
export function savedEntries(run: string, entries: readonly ActivityEntry[]): string | undefined {
  const host = hostStore.getState()
  if (!isLive(host) || !host.snapshotReady) return
  const ids = entries.filter(entry => {
    const row = received.get(entry)
    return row?.run === run && row.epoch === host.epoch && row.home === host.home && row.owner === host.owner
  }).map(entry => entry.id)
  return ids.length ? `${host.epoch}\n${ids.join('\n')}` : undefined
}

/** Match the actual retained entry, not a stale row whose id happens to coincide after reconnect. */
const byId = new WeakMap<readonly ActivityEntry[], Map<string, ActivityEntry | null>>()
function exactFeedEntry(feed: readonly ActivityEntry[], id: string) {
  let mapped = byId.get(feed)
  if (!mapped) {
    mapped = new Map()
    for (const entry of feed) mapped.set(entry.id, mapped.has(entry.id) ? null : entry)
    byId.set(feed, mapped)
  }
  return mapped.get(id)
}
export function nativeEntryMatches(run: string, entry: ActivityEntry, id: string): boolean {
  if (entry.id !== id) return false
  const host = hostStore.getState()
  if (!isLive(host) || !host.snapshotReady) return false
  const feed = run === MAIN_ACTIVITY ? host.snapshot.mainActivity : (host.snapshot.jobActivity as JobActivity | undefined)?.[run]
  const matching = feed && exactFeedEntry(feed, id)
  return matching ? sameEntry(matching, entry) : matching === undefined && savedEntries(run, [entry]) !== undefined
}

export function entryAuthority(run: string, entries: readonly ActivityEntry[]): string | undefined {
  const ids = entries.filter(entry => nativeEntryMatches(run, entry, entry.id)).map(entry => entry.id)
  return ids.length ? `${hostStore.getState().epoch}\n${ids.join('\n')}` : undefined
}
