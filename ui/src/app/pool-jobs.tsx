import type { PoolJob, PoolMachine, PoolOverview } from '#shared/protocol/pool.ts'
import { AgentHood } from '@/components/Mark.tsx'

export function poolJobWords(job: PoolJob, machines: readonly PoolMachine[] = []): string {
  const machine = job.machine ?? job.pin
  const offline = machines.some(item => item.name === machine && item.reachable === false)
  const place = machine ? `${machine}${offline ? ' (offline)' : ''}` : 'Unassigned'
  if (job.cancelPending) return `Cancellation pending · ${place}`
  if (job.contactLost) return `Contact lost · ${place}`
  if (job.state === 'queued') {
    return job.pin && !job.machine ? `Queued · Waiting for ${place}` : `Queued · ${place}`
  }
  if (offline) return `Contact lost · ${place}`
  // In its machine's line: it starts there when a slot frees, and has not started.
  if (job.ahead !== undefined) return `Waiting in line · ${place} · ${job.ahead ? `${job.ahead} ahead` : 'next to start'}`
  const state = { sending: 'Sending', accepted: 'Accepted', running: 'Running' }[job.state]
  return `${state} · ${place}`
}

/** Pool jobs end in Reports. They do not have a local agent conversation or its controls. */
export function DelegatedJobs({ pool }: { pool: PoolOverview | null }) {
  if (!pool?.jobs.length) return null
  return (
    <section aria-label="Delegated agents" className="max-h-40 overflow-y-auto border-t border-border/50 pt-1">
      <h3 className="px-4 py-1 text-[11px] text-muted-foreground">Delegated agents</h3>
      <ul>
        {pool.jobs.map(job => {
          const status = poolJobWords(job, pool.machines)
          return (
            <li key={job.id} className="flex min-w-0 items-center gap-2.5 px-4 py-1.5">
              <AgentHood hue={200} size={24} mood="idle" working={false} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-tight" title={job.title}>{job.title}</span>
                <span className="block truncate text-[11px] text-muted-foreground" title={status}>{status}</span>
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
