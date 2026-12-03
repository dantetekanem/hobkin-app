import { allowProject, denyProject, listMachines, pairMachine, removeMachine, setLine, type PoolLink } from 'hobkin/src/cli/pool/machines.mjs'
import { readJob, storedJobs } from 'hobkin/src/cli/pool/jobs.mjs'
import { projectOf } from 'hobkin/src/cli/pool/source.mjs'
import { POOL_CAPABILITIES, type PoolOverview, type PoolJobState } from '#shared/protocol/pool.ts'
import { Unavailable, type HostHandlers } from './commands.ts'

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
  const machines = registeredMachines(root).map(({ name, workerId, pairedAt, pairingId, facts, projects, revokedAt, reachable, occupied, slots, free }) => ({
    name,
    ...(workerId && pairedAt && pairingId ? { workerId, pairedAt, pairingId } : {}),
    ...(Array.isArray(facts?.capabilities) ? { capabilities: POOL_CAPABILITIES.filter(cap => (facts.capabilities as unknown[]).includes(cap)) } : {}),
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
    const ahead = job.state === 'accepted' ? job.line?.ahead : undefined
    return [{
      id,
      title: job.title,
      state: job.state,
      machine: job.machine ?? null,
      pin: job.pin ?? null,
      contactLost: job.contact?.lost === true,
      cancelPending: job.cancel?.state === 'pending',
      // In its machine's line (086): accepted there, not started.
      ...(Number.isSafeInteger(ahead) ? { ahead } : {}),
    }]
  })
  return { machines, jobs }
}

// Parse errors from the CLI's private registry may contain file contents. Only return public facts or a fixed error.
function registeredMachines(root: string) {
  try {
    return listMachines(root)
  } catch {
    throw new Unavailable('Could not read the paired workers.')
  }
}

function destinations(root: string) {
  return registeredMachines(root).map(({ name, link, projects, slots, line, revokedAt }) => ({
    name,
    destination: link?.kind === 'ssh' ? link.destination : null,
    projects: projects ?? [],
    slots,
    ...(line ? { line } : {}),
    revoked: Boolean(revokedAt),
  }))
}

interface PoolSettings {
  live?: boolean
  real?: boolean
  link?: PoolLink
}

export function poolHandlers(root: () => string, { live, real, link }: PoolSettings = {}): Pick<HostHandlers, Extract<keyof HostHandlers, `pool.${string}`>> {
  function writableRoot() {
    if (!live || !real) throw new Unavailable('Only the live host on your own Hobkin home can change paired workers.')
    return root()
  }
  return {
    'pool.overview': ({ cwd }) => overview(root(), cwd),
    'pool.destinations': () => ({ destinations: destinations(root()) }),
    'pool.pair': async ({ name, destination, code }) => {
      const home = writableRoot()
      try {
        await pairMachine(home, { name, link: { kind: 'ssh', destination }, code }, { link })
      } catch {
        // SSH stderr and worker refusals can repeat anything they received, including the one-time code.
        throw new Unavailable('Could not pair the worker. Check that its name is unused, its SSH host key is trusted, and the worker is waiting with a fresh code.')
      }
      return { name }
    },
    'pool.project': ({ name, cwd, allow }) => {
      const home = writableRoot()
      // A saved canonical path can still be revoked after the checkout moves.
      const savedGrant = !allow && registeredMachines(home).some(machine => machine.name === name && machine.projects?.includes(cwd))
      const key = savedGrant ? cwd : projectKey(cwd)
      if (!key) throw new Unavailable('Choose an existing checkout folder.')
      try {
        if (allow) allowProject(home, name, key)
        else denyProject(home, name, key)
      } catch {
        throw new Unavailable('Could not change project access. Refresh the paired workers.')
      }
      return { name }
    },
    'pool.line': ({ name, line }) => {
      const home = writableRoot()
      try {
        setLine(home, name, line)
      } catch {
        throw new Unavailable('Could not change the waiting line. Refresh the paired workers.')
      }
      return { name }
    },
    'pool.remove': async ({ name }) => {
      const home = writableRoot()
      const machine = registeredMachines(home).find(machine => machine.name === name)
      if (!machine) throw new Unavailable('That worker is no longer paired. Refresh the paired workers.')
      if (machine.link?.kind !== 'ssh' || /^root@/i.test(machine.link.destination)) {
        throw new Unavailable('Settings can only remove unprivileged SSH destinations. Manage this worker with hobkin pool remove.')
      }
      if (machine.occupied || machine.waiting) throw new Unavailable('This worker may still have a job. Wait for it to finish or cancel it before removing the destination.')
      try {
        const { unpaired } = await removeMachine(home, name, { link })
        return { name, unpaired }
      } catch {
        throw new Unavailable('Could not remove the worker. Refresh the paired workers and check for running jobs.')
      }
    },
  }
}
