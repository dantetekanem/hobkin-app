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

/** Workers shown here can take delegated tasks, not host the new conversation. */
export function MachineAvailability({ reading, homeFolder }: { reading: PoolReading; homeFolder: boolean }) {
  const machines = reading.snapshot?.machines.filter(machine => !machine.revoked) ?? []
  const status = (machine: PoolMachine) => homeFolder || machine.eligible ? capacity(machine) : 'Not allowed for this folder'

  return (
    <section aria-labelledby="new-hobkin-workers" className="flex min-w-0 flex-col gap-1.5">
      <h3 id="new-hobkin-workers" className="eyebrow">External compute</h3>
      <p className="text-sm font-medium">For delegated tasks only</p>
      {machines.length ? (
        <ul className="space-y-1 text-[13px]">
          {machines.map(machine => (
            <li key={machine.name} className="break-words">
              {machine.name} <span className="text-muted-foreground">· {status(machine)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="text-[12px] text-muted-foreground">{emptyMessage(reading.status)}</p>}
    </section>
  )
}
