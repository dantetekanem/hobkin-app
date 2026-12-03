import { useState } from 'react'
import type { PoolMachine } from '#shared/protocol/pool.ts'
import type { PoolReading } from '@/lib/host/pool.ts'

function capacity({ reachable, free, slots }: PoolMachine): string {
  const total = `${slots} ${slots === 1 ? 'slot' : 'slots'}`
  if (reachable === false) return `Offline · ${total}`
  if (reachable !== true) return `Status unknown · ${total}`
  return `${free} of ${total} free${free === 0 ? ' · Busy' : ''}`
}

function emptyMessage(status: PoolReading['status']): string {
  if (status === 'older-host') return 'Worker status needs a newer host. Restart Hobkin when your agents are idle.'
  if (status === 'loading') return 'Reading worker status…'
  if (status === 'unavailable') return 'Machine status unavailable.'
  return 'No destinations paired yet.'
}

/** A selection inspects a worker. It never grants access or silently changes where Start runs. */
export function MachineAvailability({ reading, homeFolder }: { reading: PoolReading; homeFolder: boolean }) {
  const [wanted, choose] = useState('')
  const machines = reading.snapshot?.machines.filter(machine => !machine.revoked) ?? []
  const selected = machines.find(machine => machine.name === wanted) ?? (machines.length === 1 ? machines[0] : undefined)
  const status = (machine: PoolMachine) => homeFolder || machine.eligible ? capacity(machine) : 'Not allowed for this folder'

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label className="eyebrow" htmlFor="new-hobkin-worker">External compute</label>
      <select id="new-hobkin-worker" aria-describedby="new-hobkin-worker-help"
        className="h-9 w-full min-w-0 rounded-full border-[1.5px] border-border-strong bg-background px-3.5 text-sm"
        value={selected?.name ?? ''} disabled={!machines.length} onChange={event => choose(event.target.value)}>
        {!selected && <option value="">{machines.length ? 'Choose a worker to inspect' : 'No selection'}</option>}
        {machines.map(machine => <option key={machine.name} value={machine.name}>{machine.name} · {status(machine)}</option>)}
      </select>
      {!machines.length && <p className="text-[12px] text-muted-foreground">{emptyMessage(reading.status)}</p>}
      <p id="new-hobkin-worker-help" className="text-[12px] text-muted-foreground">Delegation status only. Start opens the chat on This Mac.</p>
    </div>
  )
}
