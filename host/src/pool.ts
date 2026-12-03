import { listMachines } from 'hobkin/src/cli/pool/machines.mjs'
import { readJob, storedJobs } from 'hobkin/src/cli/pool/jobs.mjs'
import { projectOf } from 'hobkin/src/cli/pool/source.mjs'
import type { PoolOverview, PoolJobState } from '#shared/protocol/pool.ts'
import type { HostHandlers } from './commands.ts'

const isActive = (state: string): state is PoolJobState =>
  state === 'queued' || state === 'sending' || state === 'accepted' || state === 'running'

function projectKey(cwd?: string): string | null {
  if (!cwd) return null
  try {
    return projectOf(cwd).key
  } catch {
    return null // Do not offer a worker when the selected checkout cannot be identified.
  }
}

/** Only the last known facts the window needs. Reading this never contacts a worker. */
function overview(root: string, cwd?: string): PoolOverview {
  const project = projectKey(cwd)
  const machines = listMachines(root).map(({ name, projects, revokedAt, reachable, occupied, slots, free }) => ({
    name,
    eligible: !revokedAt && project !== null && (projects ?? []).includes(project),
    revoked: Boolean(revokedAt),
    reachable: reachable ?? null,
    occupied,
    slots,
    free,
  }))
  const jobs = storedJobs(root).flatMap(({ id }) => {
    const job = readJob(root, id)
    if (!job || !isActive(job.state)) return []
    return [{
      id,
      title: job.title,
      state: job.state,
      machine: job.machine ?? null,
      pin: job.pin ?? null,
      contactLost: job.contact?.lost === true,
      cancelPending: job.cancel?.state === 'pending',
    }]
  })
  return { machines, jobs }
}

export function poolHandlers(root: () => string): Pick<HostHandlers, 'pool.overview'> {
  return { 'pool.overview': ({ cwd }) => overview(root(), cwd) }
}
