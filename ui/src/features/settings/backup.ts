import { BACKUP_LIMIT_MAX, BACKUP_NAME, type BackupState } from '#shared/backup/types.ts'

/** 1536 -> "1.5 KB". Backups run from kilobytes to tens of gigabytes. */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** What the limit field holds, as a limit the host takes, or null when it is not one. */
export function parseLimit(text: string): number | null {
  if (!/^\s*\d{1,3}\s*$/.test(text)) return null
  const limit = Number(text)
  return limit >= 1 && limit <= BACKUP_LIMIT_MAX ? limit : null
}

/** The line under the switch: what the schedule is doing. */
export function scheduleLine(state: Pick<BackupState, 'config' | 'busy' | 'nextAt'>, now: number): string {
  if (state.busy === 'backup') return 'Backing up now…'
  if (state.busy === 'restore') return 'Restoring…'
  if (!state.config.enabled) return 'Automatic backup is off. Back up now still works.'
  if (state.nextAt === null) return 'Waiting for the schedule.'
  const minutes = Math.round((state.nextAt - now) / 60_000)
  if (minutes <= 0) return 'The next backup starts any moment.'
  if (minutes < 60) return `The next backup runs in ${minutes} minute${minutes === 1 ? '' : 's'}.`
  const hours = Math.round(minutes / 60)
  return `The next backup runs in about ${hours} hour${hours === 1 ? '' : 's'}.`
}

/**
 * Why a restore must wait, or null: a restore swaps hobkin's records under it, so it waits while hobkin answers and
 * while any run is going or waiting, the way the host waits before it restarts.
 */
export function restoreWaitsFor(snapshot: { busy?: boolean; runs?: readonly { title: string; state: string }[] }): string | null {
  if (snapshot.busy) return 'hobkin is answering. Restore once it is done.'
  const going = (snapshot.runs ?? []).filter(({ state }) => ['running', 'queued', 'cancelling'].includes(state))
  if (going.length === 0) return null
  return `${going[0]!.title}${going.length > 1 ? ` and ${going.length - 1} more` : ''} ${going.length > 1 ? 'are' : 'is'} running. Restore once nothing runs.`
}

/** The word the user types to confirm a restore. */
export const RESTORE_WORD = 'restore'
export const confirmsRestore = (typed: string): boolean => typed.trim().toLowerCase() === RESTORE_WORD

/** Do not confuse a successful restore response with a host that actually reopened it. */
export type RestoreOutcome =
  | { status: 'restore-outcome-unknown' }
  | { status: 'restart-requested' | 'restart-not-requested' | 'restart-outcome-unknown'; name: string; safety: string }

export async function confirmedRestore(selection: { name: string; identity?: string; recoveryRevision?: string }, typed: string, current: () => boolean, sinks: {
  restore: (args: { name: string; identity: string; recoveryRevision: string; phrase: string; confirm: true }) => Promise<{ restored: string; safety: string | null }>
  restart: () => Promise<{ ok: true }>
}): Promise<RestoreOutcome> {
  if (!selection.recoveryRevision || !/^[a-f0-9]{64}$/.test(selection.recoveryRevision) || !selection.identity || !/^[a-f0-9]{64}$/.test(selection.identity) || !BACKUP_NAME.test(selection.name) || !confirmsRestore(typed) || !current()) throw Error('Select the exact backup and await idleness before confirming.')
  let done: { restored: string; safety: string | null }
  try { done = await sinks.restore({ name: selection.name, identity: selection.identity, recoveryRevision: selection.recoveryRevision, phrase: typed, confirm: true }) }
  catch { return { status: 'restore-outcome-unknown' } }
  if (done.restored !== selection.name || !done.safety || !BACKUP_NAME.test(done.safety) || done.safety === selection.name || !done.safety.endsWith('-before-restore.zip')) return { status: 'restore-outcome-unknown' }
  const result = { name: done.restored, safety: done.safety }
  if (!current()) return { ...result, status: 'restart-not-requested' }
  try {
    const receipt = await sinks.restart()
    return { ...result, status: receipt.ok === true ? 'restart-requested' : 'restart-outcome-unknown' }
  } catch { return { ...result, status: 'restart-outcome-unknown' } }
}
