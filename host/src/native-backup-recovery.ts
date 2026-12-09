import { createHash } from 'node:crypto'
import type { BackupEntry, BackupState } from '#shared/backup/types.ts'

export interface NativeRecoverySeat {
  home: string
  dataRoot: string
  epoch: string
  mode: 'live' | 'failed'
}

/** An inventory revision, not a credential. Bind both the owner generation and the selected archive. */
function revision(seat: NativeRecoverySeat, entry: Pick<BackupEntry, 'name' | 'identity'>): string {
  return createHash('sha256').update(JSON.stringify([seat.home, seat.dataRoot, seat.epoch, seat.mode, entry.name, entry.identity])).digest('hex')
}

export function nativeBackupInventory(state: BackupState, seat: NativeRecoverySeat | null): BackupState {
  return { ...state, backups: state.backups.map(entry => seat && entry.identity ? { ...entry, recoveryRevision: revision(seat, entry) } : entry) }
}

/** The returned guard stays bound to the selection even while the owner prepares its store for restore. */
export function nativeBackupGuard(
  capture: (duringPreparedRestore?: boolean) => NativeRecoverySeat | null,
  selection: Pick<BackupEntry, 'name' | 'identity' | 'recoveryRevision'>,
): (duringPreparedRestore?: boolean) => boolean {
  return (duringPreparedRestore = false) => {
    const current = capture(duringPreparedRestore)
    return !!current && !!selection.identity && revision(current, selection) === selection.recoveryRevision
  }
}
