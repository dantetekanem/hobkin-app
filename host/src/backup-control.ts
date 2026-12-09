import type { BackupConfig, BackupState } from '#shared/backup/types.ts'
import type { Backups } from './backup.ts'

export interface BackupRequest { kind: string; version?: string; enabled?: boolean; cadence?: BackupConfig['cadence']; limit?: number; name?: string }
export interface BackupSeat { home: string; dataRoot: string; epoch: string; backups: Pick<Backups, 'state' | 'restoreWait' | 'setConfig' | 'backupNow'> }
export type BackupApproval = (prompt: string, signal: AbortSignal) => Promise<boolean>
const excluded = ['Working copies and project clones', 'Run artifacts and transcripts', 'Search index', 'Non-Hobkin records']

/** A synchronous snapshot, not a scan of archives or a mutable selection. */
function inventory(state: BackupState) {
  const { config, configVersion, backups, busy, nextAt, lastError, skipped, strays } = state
  return { config, configVersion, backups, busy, nextAt, lastError, skipped, strays, excluded }
}

/** Only one approved operation at a time; never a restore or restart callable from CLI. */
export function createBackupControl(capture: () => BackupSeat | null, confirm?: BackupApproval) {
  let active = false
  return async (seat: BackupSeat, body: BackupRequest, signal: AbortSignal) => {
    const current = () => {
      const at = capture()
      return !signal.aborted && at?.home === seat.home && at.dataRoot === seat.dataRoot && at.epoch === seat.epoch && at.backups === seat.backups
    }
    const fail = (code: string) => ({ ok: false as const, code })
    const done = (status: string, details: object = {}) => ({ ok: true as const, kind: body.kind, status, ...details })
    if (!current()) return fail('stale')
    try {
      if (body.kind === 'cancel') return done('cancelled', { note: 'No restore or backup was requested. Close any native confirmation there.' })
      const state = seat.backups.state()
      if (['list','status'].includes(body.kind) || body.kind === 'config' && !body.version) return done('read', inventory(state))
      if (['inspect','preview','restore'].includes(body.kind)) {
        const entry = state.backups.find(item => item.name === body.name && item.identity)
        if (!entry) return fail('stale')
        return done(body.kind === 'inspect' ? 'read' : 'preview-only', { entry, excluded, skipped: state.skipped?.name === entry.name ? state.skipped : null, strays: state.strays?.name === entry.name ? state.strays : null, archiveInspected: false, waitsFor: seat.backups.restoreWait(), nativeRestore: 'Select this exact entry in Settings > Backup. Type restore there or cancel. No restore or restart requested.' })
      }
      if (!confirm) return fail('unsupported')
      if (active || state.busy) return fail('busy')
      const versionAtApproval = state.configVersion
      if (body.kind === 'config' && body.version !== versionAtApproval) return fail('stale')
      active = true
      try {
        const { enabled, cadence, limit } = body
        const change = { ...(enabled !== undefined && { enabled }), ...(cadence !== undefined && { cadence }), ...(limit !== undefined && { limit }) }
        const prompt = body.kind === 'now' ? 'Create a backup now? Retention may delete older backups.' : `Change backup schedule to ${JSON.stringify({ ...state.config, ...change })}? An enabled schedule may start a backup and delete older copies past retention.`
        if (!await confirm(prompt, signal)) return fail('declined')
        if (!current()) return fail('stale')
        const next = seat.backups.state()
        if (next.busy) return fail('busy')
        if (next.configVersion !== versionAtApproval) return fail('stale')
        if (body.kind === 'config') return done('saved', inventory(seat.backups.setConfig(change, body.version)))
        if (body.kind === 'now') {
          const made = await seat.backups.backupNow()
          return current() ? done('completed', inventory(made)) : fail('indeterminate')
        }
        return fail('invalid')
      } finally { active = false }
    } catch { return fail('indeterminate') }
  }
}
