import type { PoolMachine } from '#shared/protocol/pool.ts'
import type { PoolReading } from '@/lib/host/pool.ts'

function capacity({ reachable, free, slots }: PoolMachine): string {
  const total = `${slots} ${slots === 1 ? 'slot' : 'slots'}`
  if (reachable === false) return `Offline · ${total}`
  if (reachable !== true) return `Status unknown · ${total}`
  return `${free} of ${total} free${free === 0 ? ' · Busy' : ''}`
}

function emptyMessage(status: PoolReading['status'], homeFolder: boolean): string {
  if (homeFolder) return 'Choose a project folder to see its workers.'
  if (status === 'older-host') return 'Worker status needs a newer host. Restart Hobkin when your agents are idle.'
  if (status === 'loading') return 'Reading worker status…'
  if (status === 'unavailable') return 'Machine status unavailable.'
  return 'No paired workers are allowed for this folder.'
}

/** This is an inventory, not a destination picker: Start still opens a conversation on the Mac. */
export function MachineAvailability({ reading, homeFolder }: { reading: PoolReading; homeFolder: boolean }) {
  const machines = reading.snapshot?.machines.filter(machine => machine.eligible && !machine.revoked) ?? []
  return (
    <div className="rounded-2xl border border-border px-3.5 py-2.5 text-[13px]">
      <p className="flex items-baseline justify-between gap-2">
        <span className="font-medium">This Mac</span>
        <span className="text-muted-foreground">This hobkin runs here</span>
      </p>
      <div className="mt-2 border-t border-border pt-2">
        <p className="text-[12px] text-muted-foreground">Delegated tasks · last reported capacity</p>
        {machines.length ? (
          <ul className="mt-1 space-y-1">
            {machines.map(machine => (
              <li key={machine.name} className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate font-medium" title={machine.name}>{machine.name}</span>
                <span className="shrink-0 text-muted-foreground">{capacity(machine)}</span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-1 text-muted-foreground">{emptyMessage(reading.status, homeFolder)}</p>}
      </div>
    </div>
  )
}
