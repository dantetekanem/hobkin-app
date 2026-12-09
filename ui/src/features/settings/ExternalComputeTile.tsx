import { useEffect, useRef, useState } from 'react'
import type { PoolDestination } from '#shared/protocol/pool.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { Tile } from './SettingsScreen.tsx'

/**
 * The machines this Mac can run agents on (085-compute-pool). A machine is added by its SSH address alone: the worker
 * installed there makes the pairing code over SSH. Any machine takes any project; what it gets is chosen at each launch.
 */
export function ExternalComputeTile() {
  const epoch = useHost((state) => state.epoch)
  const home = useHost((state) => state.home)
  const link = useHost((state) => state.link)
  const ready = useHost((state) => state.snapshotReady)
  return (
    <Tile name="External compute" value="Your machines" className="col-span-6 @max-[820px]:col-span-2">
      {link === 'open' && ready && home ? <Machines key={`${epoch}:${home}`} epoch={epoch} home={home} /> : <p className="text-sm text-muted-foreground">Connect to Hobkin to see your machines.</p>}
    </Tile>
  )
}

/** How a machine stands, in a few words: whether it answers, and whether its worker can run anything yet. */
function standing(machine: PoolDestination): string {
  if (machine.revoked) return 'Removed'
  const answers = machine.reachable === false ? 'Offline' : machine.reachable === null ? 'Not checked yet' : 'Online'
  return `${answers} · ${machine.ready ? 'Ready' : 'Needs a worker update'}`
}

const lineOf = (text: string) => (/^\d{1,2}$/.test(text) && Number(text) <= 64 ? Number(text) : null)

/** How many jobs a machine may hold waiting beyond its slots. Its worker starts each one itself, so they run while this Mac sleeps. */
function WaitingLine({ machine, busy, save }: { machine: PoolDestination; busy: boolean; save: (line: number) => void }) {
  const current = machine.line ?? 0
  const [draft, setDraft] = useState(String(current))
  const line = lineOf(draft)
  const locked = busy || machine.revoked
  const nothingToSave = line === null || line === current

  return (
    <div className="flex basis-full flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1">Waiting line (0 to 64 jobs)
        <Input
          name={`line-${machine.name}`}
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

function Machines({ epoch, home }: { epoch: number; home: string }) {
  const [machines, setMachines] = useState<PoolDestination[] | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [remove, setRemove] = useState<{ name: string; pairingId: string | null } | null>(null)
  const samePreview = (machine: PoolDestination) => remove?.name === machine.name && remove.pairingId === (machine.pairingId ?? null)
  const current = () => {
    const state = hostStore.getState()
    return state.epoch === epoch && state.home === home && state.link === 'open' && state.snapshotReady
  }

  /** Runs a change, then reads the machines again. `said` lets the host's own sentence through, which names only an address. */
  async function update(mutation?: () => Promise<unknown>, said = false) {
    if (pending.current || !current()) return
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await mutation?.()
    } catch (problem) {
      if (current()) setError(said && problem instanceof Error && problem.message ? problem.message : 'The change could not be confirmed. Refresh and try again.')
    }
    try {
      if (!current()) return
      const result = await runCommand('pool.destinations')
      if (current()) {
        setMachines(result.destinations)
        setRemove(prev => prev && result.destinations.some(m => m.name === prev.name && (m.pairingId ?? null) === prev.pairingId) ? prev : null)
      }
    } catch {
      if (current()) {
        setMachines(null)
        setError('Could not read your machines. The host may need a restart.')
      }
    } finally {
      pending.current = false
      if (current()) setBusy(false)
    }
  }

  // The list is what this tile is for, so it reads at once.
  useEffect(() => {
    void update()
    // Read once per host and epoch; the tile is keyed by both.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function confirmRemoval(machine: string) {
    setRemove(null)
    void update(async () => {
      const { unpaired } = await runCommand('pool.remove', { name: machine })
      if (current() && !unpaired) setNotice(`This Mac forgot ${machine}. Its worker did not confirm unpairing, so reset it there before adding it again.`)
    })
  }

  function updateWorker(machine: string) {
    void update(() => runCommand('pool.update', { name: machine }), true)
  }

  function add() {
    const destination = address.trim()
    if (pending.current || !current() || !destination) return
    const given = name.trim()
    void update(async () => {
      await runCommand('pool.pair', { destination, ...(given ? { name: given } : {}) })
      if (current()) {
        setAddress('')
        setName('')
      }
    }, true)
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">Machines this Mac can run agents on. Choose one when you start an agent; the folder you pick is what it gets.</p>
      {busy && <p role="status" className="text-sm text-muted-foreground">Updating your machines…</p>}
      {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {machines === null ? null : (
        <ul className="flex flex-col gap-2">
          {!machines.length && <li className="text-sm text-muted-foreground">No machines yet.</li>}
          {machines.map((machine) => (
            <li key={`${machine.name}:${machine.pairingId ?? ''}`} data-compute-machine={machine.name} data-compute-pairing={machine.pairingId ?? ''} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface p-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium break-all">{machine.name}</p>
                <p className="break-all text-muted-foreground">
                  {machine.destination ?? 'A worker on this Mac'} · {standing(machine)} · {machine.slots} {machine.slots === 1 ? 'slot' : 'slots'} · {machine.line ? `up to ${machine.line} waiting` : 'no waiting line'}{machine.version ? ` · hobkin ${machine.version}` : ''}
                </p>
              </div>
              {machine.destination && !machine.ready && !machine.revoked && !samePreview(machine) ? (
                <Button size="sm" variant="outline" data-stop="" disabled={busy} onClick={() => updateWorker(machine.name)}>Update worker</Button>
              ) : null}
              {!machine.destination ? <span className="text-muted-foreground">Remove with hobkin pool remove.</span> : samePreview(machine) ? (
                <div data-compute-remove-preview={machine.name} className="flex flex-wrap items-center gap-2">
                  <span>Remove {machine.name}?</span>
                  <Button size="sm" variant="outline" data-stop="" data-compute-remove-confirm={machine.name} disabled={busy} onClick={() => confirmRemoval(machine.name)}>Confirm removal</Button>
                  <Button size="sm" variant="ghost" data-stop="" data-compute-remove-cancel={machine.name} onClick={() => setRemove(null)}>Cancel</Button>
                </div>
              ) : <Button size="sm" variant="ghost" data-stop="" data-compute-remove-open={machine.name} disabled={busy} onClick={() => setRemove({ name: machine.name, pairingId: machine.pairingId ?? null })}>Remove</Button>}
              <WaitingLine key={machine.line ?? 0} machine={machine} busy={busy} save={line => void update(() => runCommand('pool.line', { name: machine.name, line }))} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2 rounded-2xl bg-surface p-3">
        <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-sm">SSH address
          <Input name="address" data-stop="" placeholder="hobkin@box, or an ssh config alias" disabled={busy} value={address} onChange={event => setAddress(event.target.value)} />
        </label>
        <label className="flex w-40 flex-col gap-1 text-sm">Name (optional)
          <Input name="name" data-stop="" placeholder="its host" disabled={busy} value={name} onChange={event => setName(event.target.value)} />
        </label>
        <Button size="sm" data-stop="" disabled={busy || !address.trim()} onClick={add}>Add machine</Button>
        <p className="basis-full text-[12px] text-muted-foreground">Its worker must be installed at ~/.local/bin/hobkin-worker, and this Mac must already trust its SSH host key.</p>
      </div>
    </div>
  )
}
