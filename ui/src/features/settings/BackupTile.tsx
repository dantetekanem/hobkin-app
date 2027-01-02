import { useCallback, useEffect, useLayoutEffect, useState, useRef, useId } from 'react'
import { BACKUP_CADENCES, BACKUP_SAFETY_KEPT, type BackupCadence, type BackupEntry, type BackupState } from '#shared/backup/types.ts'
import { Rise } from '@/app/Reveal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { subscribeClock } from '@/lib/clock.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { useHasHost } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { mountedBackupTiles, type MountedBackup } from './backup-window.ts'
import { confirmedRestore, type RestoreOutcome, confirmsRestore, formatBytes, parseLimit, RESTORE_WORD, restoreWaitsFor, scheduleLine } from './backup.ts'

const CADENCE_LABEL: Record<BackupCadence, string> = { hourly: 'Hourly', daily: 'Daily' }
const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
const beforeRestore = (name: string) => name.endsWith('-before-restore.zip')
type RestoreSelection = BackupEntry & Pick<ReturnType<typeof hostStore.getState>, 'home' | 'epoch'>

/** The quiet line of what the newest backup left out as not Hobkin's own, largest first, or null when it left out nothing. */
function strayLine(strays: BackupState['strays'] | undefined): string | null {
  const entries = strays?.entries ?? []
  if (entries.length === 0) return null
  const named = entries.slice(0, 3).map(({ path, bytes }) => (bytes === null ? path : `${path} (${formatBytes(bytes)})`))
  return `Left out, not Hobkin's own: ${named.join(', ')}${entries.length > 3 ? ` and ${entries.length - 3} more` : ''}`
}

/**
 * Local backup of Hobkin's own records into zips kept beside its folder. The host does the work, on a schedule while it
 * runs. A backup taken while Hobkin writes is best-effort. Restore puts the records back as they were and leaves working
 * copies as they are, so it asks for a typed word. It waits until nothing runs, and the host restarts right after it,
 * so Hobkin opens the restored records instead of writing on into them.
 */
export function BackupTile() {
  const hasHost = useHasHost()
  const connected = useHost((host) => host.link === 'open')
  const waits = useHost((host) => restoreWaitsFor(host.snapshot))
  const home = useHost(host => host.home)
  const epoch = useHost(host => host.epoch)
  const [state, setState] = useState<BackupState | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [limitText, setLimitText] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [restoring, setRestoring] = useState<RestoreSelection | null>(null)
  const [typed, setTyped] = useState('')
  const [restored, setRestored] = useState<RestoreOutcome | null>(null)
  const tileRef = useRef<HTMLElement>(null)
  const tileOwner = useId()
  const latestState = useRef(state)
  latestState.current = state
  const [now, setNow] = useState(() => Date.now())

  const refresh = useCallback(async () => {
    const before = hostStore.getState()
    if (before.link !== 'open') return
    try {
      const result = await runCommand('backup.list')
      const after = hostStore.getState()
      if (before.home === after.home && before.epoch === after.epoch) setState(result)
    } catch (error) {
      setProblem(reason(error))
    }
    setNow(Date.now())
  }, [])

  useEffect(() => {
    setState(null)
    setRestoring(null)
    setTyped('')
  }, [hasHost, home, epoch])

  // What the host has now, and again every so often, since a backup can start by itself.
  useEffect(() => {
    if (!hasHost || !connected) return
    let live = true
    let inFlight = false
    const tick = () => {
      if (!live || inFlight || hostStore.getState().link !== 'open') return
      inFlight = true
      void refresh().finally(() => { inFlight = false })
    }
    tick()
    const stop = subscribeClock(15_000, tick)
    return () => {
      live = false
      stop()
    }
  }, [hasHost, connected, home, epoch, refresh])

  const act = async (work: () => Promise<void>) => {
    setProblem(null)
    setPending(true)
    try {
      await work()
    } catch (error) {
      setProblem(reason(error))
    } finally {
      setPending(false)
      setNow(Date.now())
    }
  }
  const configure = (change: { enabled?: boolean; cadence?: BackupCadence; limit?: number }) => act(async () => {
    if (!state) return
    setState(await runCommand('backup.config', { ...change, version: state.configVersion }))
  })
  const commitLimit = () => {
    const limit = limitText === null ? null : parseLimit(limitText)
    if (limit === null) {
      if (limitText !== null) setProblem('The limit is a whole number from 1 to 100.')
      setLimitText(null)
      return
    }
    setLimitText(null)
    if (limit !== state?.config.limit) void configure({ limit })
  }
  const closeRestore = () => {
    setRestoring(null)
    setTyped('')
  }
  const restore = () => {
    const entry = restoring
    if (!entry || !confirmsRestore(typed) || waits !== null || pending || state?.busy) return
    const phrase = typed
    const sameHost = () => {
      const next = hostStore.getState()
      return next.home === entry.home && next.epoch === entry.epoch && next.link === 'open' && restoreWaitsFor(next.snapshot) === null
    }
    if (!sameHost() || !entry.identity || !entry.recoveryRevision || !latestState.current?.backups.some(item => item.name === entry.name && item.identity === entry.identity && item.recoveryRevision === entry.recoveryRevision)) {
      setProblem('The selected backup changed. Select it again.')
      closeRestore()
      return
    }
    closeRestore()
    setRestored(null)
    void act(async () => {
      setRestored(await confirmedRestore(entry, phrase, sameHost, {
        restore: (args) => runCommand('backup.restore', args),
        restart: () => runCommand('host.restart'),
      }))
    })
  }

  const busy = pending || state?.busy != null
  // Keep the actual committed state as the authority for request-only navigation. No
  // remote caller receives a text-field or restore callback.
  const bindingRef = useRef<MountedBackup | null>(null)
  useLayoutEffect(() => {
    bindingRef.current = {
      owner: tileOwner,
      selected: () => restoring,
      select: (entry: BackupEntry) => {
        const host = hostStore.getState()
        if (restoring || typed || busy || waits !== null || host.home !== home || host.epoch !== epoch || host.link !== 'open' || restoreWaitsFor(host.snapshot) !== null || !entry.identity || !entry.recoveryRevision) return false
        if (!state) return 'waiting'
        if (!state.backups.some(item => item.name === entry.name && item.identity === entry.identity && item.recoveryRevision === entry.recoveryRevision)) return false
        setRestoring({...entry,home,epoch}); return true
      },
      cancel: () => {
        if (!restoring || typed || hostStore.getState().home !== home || hostStore.getState().epoch !== epoch) return false
        closeRestore(); return true
      },
    }
  }, [home,epoch,restoring,typed,busy,waits,state,tileOwner])
  useLayoutEffect(() => {
    const tile = tileRef.current
    if (!tile) return
    const binding: MountedBackup = {
      owner: tileOwner,
      selected: () => bindingRef.current?.selected() ?? null,
      select: entry => bindingRef.current?.select(entry) ?? false,
      cancel: () => bindingRef.current?.cancel() ?? false,
    }
    mountedBackupTiles.set(tile,binding)
    return () => { if (mountedBackupTiles.get(tile) === binding) mountedBackupTiles.delete(tile) }
  }, [tileOwner])
  const strays = strayLine(state?.strays)

  return (
    <Rise className="col-span-6 @max-[820px]:col-span-2">
      <section ref={tileRef} aria-label="Backup" tabIndex={-1} data-part="card" className="flex h-full flex-col gap-3 rounded-3xl bg-background p-5">
        <header>
          <h2 className="eyebrow">Backup</h2>
          <p className="mt-1 font-heading text-[20px] leading-tight font-semibold tracking-[-0.022em]">A zip of Hobkin's own records</p>
          <p className="mt-1 max-w-[70ch] text-[13px] text-muted-foreground">
            Holds settings, memory, notes, routines, reports, decisions, conversations and the work queue. Leaves out working copies and clones of projects, installed tools, proof runs, review caches, what runs leave beside their reports, agent transcripts, the search index, and anything Hobkin did not write.
          </p>
          <p className="mt-1 max-w-[70ch] text-[13px] text-muted-foreground">
            Saved on this Mac beside the Hobkin folder while the host runs. A copy taken while Hobkin writes is best effort, and the oldest are deleted past the limit.
          </p>
        </header>
        {!hasHost || !state ? (
          <p className="text-[13px] text-muted-foreground">{hasHost ? 'Reading backups…' : 'Backups are managed by the host, which is not connected.'}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 rounded-2xl bg-surface px-4 py-3">
              <label className="flex items-center gap-3">
                <Switch checked={state.config.enabled} disabled={busy} onCheckedChange={(enabled) => void configure({ enabled })} data-stop="" />
                <span className="text-[14px] font-medium">Back up automatically</span>
              </label>
              <div role="radiogroup" aria-label="How often" className="flex w-fit rounded-full bg-tone-1 p-0.5">
                {BACKUP_CADENCES.map((cadence) => {
                  const selected = state.config.cadence === cadence
                  return (
                    <button
                      key={cadence}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={busy}
                      data-stop={selected ? '' : undefined}
                      onClick={() => !selected && void configure({ cadence })}
                      className={cn('rounded-full px-3 py-1 text-[13px] outline-offset-2', selected ? 'bg-background font-medium' : 'text-muted-foreground')}
                    >
                      {CADENCE_LABEL[cadence]}
                    </button>
                  )
                })}
              </div>
              <label className="flex items-center gap-2 text-[13px]">
                Keep
                <Input
                  type="number"
                  min={1}
                  max={100}
                  inputMode="numeric"
                  aria-label="How many backups to keep"
                  data-stop=""
                  disabled={busy}
                  className="w-16"
                  value={limitText ?? String(state.config.limit)}
                  onChange={(event) => setLimitText(event.target.value)}
                  onBlur={commitLimit}
                  onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
                />
                backups
              </label>
              <Button variant="outline" className="ml-auto" data-stop="" disabled={busy} onClick={() => void act(async () => setState(await runCommand('backup.now')))}>
                {state.busy === 'backup' || pending ? 'Backing up…' : 'Back up now'}
              </Button>
            </div>
            <p className="text-[12px] text-muted-foreground">{scheduleLine(state, now)}</p>
            <div className="text-[12px] text-muted-foreground">
              <p>Kept in {state.directory}</p>
              {/* Always one line tall, so nothing below it moves when it fills or empties. */}
              <p className="min-h-lh truncate" title={strays ?? undefined}>
                {strays}
              </p>
            </div>
            {state.lastError ? (
              <p role="alert" className="text-[13px] leading-snug text-bad-fg">
                The last backup failed. {state.lastError}
              </p>
            ) : null}
            {state.skipped ? (
              <p role="alert" className="text-[13px] leading-snug text-bad-fg">
                The backup of {when(state.backups.find(({ name }) => name === state.skipped?.name)?.at ?? now)} could not take {state.skipped.paths.length}{' '}
                {state.skipped.paths.length === 1 ? 'file' : 'files'}: {state.skipped.paths.slice(0, 3).join(', ')}
                {state.skipped.paths.length > 3 ? ' and more' : ''}. A restore leaves them as they are.
              </p>
            ) : null}
            {state.backups.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">No backups yet.</p>
            ) : (
              <ul aria-label="Backups" className="flex flex-col gap-1.5">
                {state.backups.map((backup) => (
                  <li key={backup.name} className="flex items-center gap-4 rounded-2xl bg-surface px-4 py-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                      {when(backup.at)}
                      {beforeRestore(backup.name) ? <span className="ml-2 font-normal text-muted-foreground">Before a restore</span> : null}
                    </span>
                    <span className="text-[12px] text-muted-foreground">{formatBytes(backup.bytes)}</span>
                    <Button variant="ghost" size="sm" data-stop="" disabled={busy || waits !== null || !backup.identity || !backup.recoveryRevision} aria-label={`Restore the backup from ${when(backup.at)}`} onClick={() => {
                      const host = hostStore.getState()
                      setRestoring({ ...backup, home: host.home, epoch: host.epoch })
                    }}>
                      Restore
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {waits && state.backups.length > 0 ? <p className="text-[12px] text-muted-foreground">{waits}</p> : null}
            {restored ? (
              <div role="status" className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-[13px]">
                <span className="min-w-0 flex-1">
                  {restored.status === 'restore-outcome-unknown' ? 'Restore outcome unknown. Read backup status before trying again; no restart was requested by this window.' : (
                    <>Recovered {restored.name}. Pre-restore safety copy: {restored.safety}. {restored.status === 'restart-requested' ? 'The host restart was requested; reopening the restored records has not been verified.' : restored.status === 'restart-not-requested' ? 'The host context changed, so this window did not request a restart.' : 'Restart outcome is unknown; check the host before retrying.'}</>
                  )}
                </span>
              </div>
            ) : null}
          </>
        )}
        {problem ? (
          <p role="alert" className="text-[13px] leading-snug text-bad-fg">
            {problem}
          </p>
        ) : null}
      </section>
      <Dialog open={restoring !== null} onOpenChange={(open) => !open && closeRestore()}>
        <DialogContent data-backup-dialog-owner={tileOwner} data-backup-dialog-name={restoring?.name} data-backup-dialog-identity={restoring?.identity} data-backup-dialog-revision={restoring?.recoveryRevision}>
          <DialogHeader>
            <DialogTitle>Go back to this backup?</DialogTitle>
            <DialogDescription>
              {restoring ? `Selected ${restoring.name} (${when(restoring.at)}). Hobkin's records go back to that point. ` : ''}
              Conversations, reports, routines, notes, settings and the work queue since then are replaced. Working copies of projects stay as they are now. A copy of the records there now is saved first, marked Before a restore, so you can undo it: the last {BACKUP_SAFETY_KEPT} of those are kept whatever the limit. The host restarts right after, so Hobkin opens the restored records.
            </DialogDescription>
          </DialogHeader>
          <label className="flex flex-col gap-1 text-[13px]">
            Type “{RESTORE_WORD}” to confirm
            <Input value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button variant="destructive" disabled={busy || !restoring?.identity || !restoring?.recoveryRevision || !confirmsRestore(typed) || waits !== null} onClick={restore}>
              Restore records
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Rise>
  )
}
