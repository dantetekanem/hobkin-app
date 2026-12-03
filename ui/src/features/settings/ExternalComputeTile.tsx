import { useRef, useState } from 'react'
import type { PoolDestination } from '#shared/protocol/pool.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { folderOffers } from '@/features/hobkins/rules.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { Tile } from './SettingsScreen.tsx'

export function ExternalComputeTile() {
  const epoch = useHost((state) => state.epoch)
  const home = useHost((state) => state.home)
  const link = useHost((state) => state.link)
  const ready = useHost((state) => state.snapshotReady)
  return (
    <Tile name="External compute" value="Paired workers" className="col-span-6 @max-[820px]:col-span-2">
      {link === 'open' && ready && home ? <Workers key={`${epoch}:${home}`} epoch={epoch} home={home} /> : <p className="text-sm text-muted-foreground">Connect to Hobkin to manage paired machines.</p>}
    </Tile>
  )
}

const lineOf = (text: string) => (/^\d{1,2}$/.test(text) && Number(text) <= 64 ? Number(text) : null)

/** How many jobs a worker may hold waiting beyond its slots. It starts each one itself, so they run while this Mac sleeps. */
function WaitingLine({ worker, busy, save }: { worker: PoolDestination; busy: boolean; save: (line: number) => void }) {
  const current = worker.line ?? 0
  const [draft, setDraft] = useState(String(current))
  const line = lineOf(draft)
  const locked = busy || worker.revoked
  const nothingToSave = line === null || line === current

  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1">Waiting line (0 to 64 jobs)
        <Input
          name={`line-${worker.name}`}
          inputMode="numeric"
          className="w-24"
          data-stop=""
          disabled={locked}
          value={draft}
          onChange={event => setDraft(event.target.value)}
        />
      </label>
      <Button
        size="sm"
        variant="outline"
        data-stop=""
        disabled={locked || nothingToSave}
        onClick={() => { if (line !== null) save(line) }}
      >
        Save line
      </Button>
      <p className="basis-full text-muted-foreground">Jobs beyond its slots wait on the worker and start there as a slot frees, also while this Mac sleeps. 0 keeps waiting jobs on this Mac.</p>
    </div>
  )
}

function Workers({ epoch, home }: { epoch: number; home: string }) {
  const projects = useHost((state) => (state.snapshot.work as { projects?: unknown[] } | undefined)?.projects)
  const offers = folderOffers(projects).filter(({ cwd }) => cwd.startsWith('/'))
  const [workers, setWorkers] = useState<PoolDestination[] | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [name, setName] = useState('')
  const [destination, setDestination] = useState('')
  const [code, setCode] = useState('')
  const [remove, setRemove] = useState<string | null>(null)
  const current = () => {
    const state = hostStore.getState()
    return state.epoch === epoch && state.home === home && state.link === 'open' && state.snapshotReady
  }

  async function update(mutation?: () => Promise<unknown>) {
    if (pending.current || !current()) return
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await mutation?.()
    } catch {
      // Never render server-side errors that might include submitted pairing material.
      if (current()) setError('The change could not be confirmed. Check the worker configuration before trying again.')
    }
    try {
      if (!current()) return
      const result = await runCommand('pool.destinations')
      if (current()) setWorkers(result.destinations)
    } catch {
      if (current()) {
        setWorkers(null)
        setError('Could not read paired workers. The host may need an update.')
      }
    } finally {
      pending.current = false
      if (current()) setBusy(false)
    }
  }

  function confirmRemoval(name: string) {
    setRemove(null)
    void update(async () => {
      const { unpaired } = await runCommand('pool.remove', { name })
      if (current() && !unpaired) {
        setNotice(`This Mac forgot ${name}. The worker did not confirm unpairing; reset its pairing before adding it again.`)
      }
    })
  }

  function pair() {
    if (pending.current || !current() || !name.trim() || !destination.trim() || !code) return
    const args = { name: name.trim(), destination: destination.trim(), code }
    setCode('')
    void update(async () => {
      await runCommand('pool.pair', args)
      if (current()) {
        setName('')
        setDestination('')
      }
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3 @max-[820px]:flex-col @max-[820px]:items-start">
        <p className="text-sm text-muted-foreground">Choose which projects each worker can run. Local sessions stay on this Mac.</p>
        <Button variant="outline" size="sm" data-stop="" disabled={busy} onClick={() => void update()}>
          {workers === null ? 'Manage workers' : 'Refresh workers'}
        </Button>
      </div>
      {busy && <p role="status" className="text-sm text-muted-foreground">Updating paired workers…</p>}
      {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {workers !== null && <>
        {!workers.length && <p className="text-sm text-muted-foreground">No paired workers.</p>}
        <ul className="flex flex-col gap-2">
          {workers.map((worker) => <li key={worker.name} className="flex flex-col gap-2 rounded-2xl bg-surface p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium break-all">{worker.name}{worker.revoked ? ' (revoked)' : ''}</p>
                <p className="break-all text-muted-foreground">{worker.destination ?? 'Local worker'} · {worker.slots} {worker.slots === 1 ? 'slot' : 'slots'} · {worker.line ? `up to ${worker.line} waiting` : 'no waiting line'}</p>
              </div>
              {!worker.destination ? <span className="text-muted-foreground">Remove with the pool command.</span> : remove === worker.name ? <div className="flex flex-wrap items-center gap-2">
                <span>Remove this destination?</span>
                <Button size="sm" variant="outline" data-stop="" disabled={busy} onClick={() => confirmRemoval(worker.name)}>Confirm removal</Button>
                <Button size="sm" variant="ghost" data-stop="" onClick={() => setRemove(null)}>Cancel</Button>
              </div> : <Button size="sm" variant="ghost" data-stop="" disabled={busy} onClick={() => setRemove(worker.name)}>Remove destination</Button>}
            </div>
            <WaitingLine key={worker.line ?? 0} worker={worker} busy={busy} save={line => void update(() => runCommand('pool.line', { name: worker.name, line }))} />
            <p className="font-medium">Allowed projects</p>
            {!worker.projects.length && <p className="text-muted-foreground">None</p>}
            {worker.projects.map((cwd) => <div key={cwd} className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-all">{offers.find((offer) => offer.cwd === cwd)?.label ?? cwd}</span>
              <Button size="sm" variant="outline" data-stop="" disabled={busy || worker.revoked} onClick={() => void update(() => runCommand('pool.project', { name: worker.name, cwd, allow: false }))}>Remove access</Button>
            </div>)}
            {offers.filter(({ cwd }) => !worker.projects.includes(cwd)).map(({ cwd, label }) => <div key={cwd} className="flex flex-wrap items-center justify-between gap-2">
              <span title={cwd}>{label}</span>
              <Button size="sm" variant="outline" data-stop="" disabled={busy || worker.revoked} onClick={() => void update(() => runCommand('pool.project', { name: worker.name, cwd, allow: true }))}>Grant access</Button>
            </div>)}
          </li>)}
        </ul>
        <div className="flex flex-col gap-2 rounded-2xl bg-surface p-3">
          <p className="text-sm font-medium">Pair another machine</p>
          <p className="text-sm text-muted-foreground">Run <code>hobkin worker init</code> on the worker. Verify its SSH host key on this Mac, then pair using a non-root account. Pairing alone grants no project access.</p>
          <label className="flex flex-col gap-1 text-sm">Worker name
            <Input name="name" data-stop="" disabled={busy} value={name} onChange={event => setName(event.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-sm">SSH destination (user@host)
            <Input name="destination" data-stop="" disabled={busy} value={destination} onChange={event => setDestination(event.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-sm">One-time worker code
            <Input name="code" type="password" autoComplete="off" data-stop="" disabled={busy} value={code} onChange={event => setCode(event.target.value)} />
          </label>
          <Button size="sm" data-stop="" className="w-fit" disabled={busy || !name.trim() || !destination.trim() || !code} onClick={pair}>Pair</Button>
        </div>
      </>}
    </div>
  )
}
