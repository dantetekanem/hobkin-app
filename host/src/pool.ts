import { listMachines, pairByAddress, pairMachine, removeMachine, setLine, type PoolLink } from 'hobkin/src/cli/pool/machines.mjs'
import { macOverview } from 'hobkin/src/cli/native-mac/registry.mjs'
import * as poolJobs from 'hobkin/src/cli/pool/jobs.mjs'
import { updateWorker } from 'hobkin/src/cli/pool/worker-install.mjs'
import { POOL_CAPABILITIES, type PoolOverview, type PoolJobState } from '#shared/protocol/pool.ts'
import { Unavailable, type HostHandlers } from './commands.ts'

interface StoredPoolJob {
  id: string
  title: string
  state: string
  machine?: string | null
  pin?: string | null
  contact?: { lost: boolean }
  cancel?: { state: string }
  line?: { ahead: number }
}

const listMachinesWithOptions = listMachines as unknown as (
  root: string,
  options?: { jobs?: readonly StoredPoolJob[] },
) => ReturnType<typeof listMachines>

const readStoredJobs = poolJobs.storedJobs as unknown as (root: string) => StoredPoolJob[]
const readAskedCancels = (poolJobs as unknown as {
  askedCancels: (root: string) => Record<string, { requestedAt?: string }>
}).askedCancels

const isActive = (state: string): state is PoolJobState =>
  state === 'queued' || state === 'sending' || state === 'accepted' || state === 'running'

/** Only the last known facts the window needs. Reading this never contacts a worker. Any machine not revoked takes any project. */
function overview(root: string, native: boolean): PoolOverview {
  let stored: StoredPoolJob[]
  try {
    stored = readStoredJobs(root)
  } catch {
    throw new Unavailable('Could not read the paired workers.')
  }
  const machines: PoolOverview['machines'] = registeredMachines(root, stored).map(({ name, workerId, pairedAt, pairingId, facts, revokedAt, reachable, occupied, slots, free }) => ({
    name,
    ...(workerId && pairedAt && pairingId ? { workerId, pairedAt, pairingId } : {}),
    ...(Array.isArray(facts?.capabilities) ? { capabilities: POOL_CAPABILITIES.filter(cap => cap !== 'native-mac-v1' && (facts.capabilities as unknown[]).includes(cap)) } : {}),
    eligible: !revokedAt,
    revoked: Boolean(revokedAt),
    reachable: reachable ?? null,
    occupied,
    slots,
    free,
  }))
  if (native) {
    try {
      const paired = new Set(machines.map(m => m.name))
      machines.push(...macOverview(root).filter(mac => !paired.has(mac.name)))
    } catch {
      throw new Unavailable('Could not read the native Mac destinations.')
    }
  }
  let cancels: Record<string, { requestedAt?: string }> | null = null
  const jobs: PoolOverview['jobs'] = []
  for (const job of stored) {
    if (!isActive(job.state)) continue
    const ahead = job.state === 'accepted' ? job.line?.ahead : undefined
    const cancelPending = job.cancel
      ? job.cancel.state === 'pending'
      : Object.hasOwn((cancels ??= readAskedCancels(root)), job.id) && Boolean(cancels[job.id])
    jobs.push({
      id: job.id,
      title: job.title,
      state: job.state,
      machine: job.machine ?? null,
      pin: job.pin ?? null,
      contactLost: job.contact?.lost === true,
      cancelPending,
      // In its machine's line (086): accepted there, not started.
      ...(Number.isSafeInteger(ahead) ? { ahead } : {}),
    })
  }
  return { machines, jobs }
}

// Parse errors from the CLI's private registry may contain file contents. Only return public facts or a fixed error.
function registeredMachines(root: string, jobs?: readonly StoredPoolJob[]) {
  try {
    return jobs ? listMachinesWithOptions(root, { jobs }) : listMachines(root)
  } catch {
    throw new Unavailable('Could not read the paired workers.')
  }
}

function destinations(root: string) {
  return registeredMachines(root, []).map(({ name, pairingId, link, slots, line, revokedAt, reachable, facts }) => ({
    name,
    ...(pairingId ? { pairingId } : {}),
    destination: link?.kind === 'ssh' ? link.destination : null,
    slots,
    ...(line ? { line } : {}),
    revoked: Boolean(revokedAt),
    reachable: reachable ?? null,
    ready: Array.isArray(facts?.capabilities) && POOL_CAPABILITIES.some(cap => cap !== 'native-mac-v1' && (facts.capabilities as unknown[]).includes(cap)),
    version: typeof facts?.hobkin === 'string' ? facts.hobkin : null,
  }))
}

/** Our own sentences about adding a machine by address, which name only its address, may reach the window as they are. */
const SAID = /^(No worker is installed at |The worker on \S+ is already paired\.)/

interface PoolSettings {
  live?: boolean
  real?: boolean
  link?: PoolLink
  /** How a worker is updated; the tests give their own. */
  update?: (root: string, name: string) => Promise<{ name: string }>
}

export function poolHandlers(root: () => string, { live, real, link, update }: PoolSettings = {}): Pick<HostHandlers, Extract<keyof HostHandlers, `pool.${string}`>> {
  function writableRoot() {
    if (!live || !real) throw new Unavailable('Only the live host on your own Hobkin home can change paired workers.')
    return root()
  }
  return {
    'pool.overview': () => overview(root(), Boolean(live && real)),
    'pool.destinations': () => ({ destinations: destinations(root()) }),
    'pool.pair': async ({ name, destination, code }) => {
      const home = writableRoot()
      if (code === undefined) {
        // The address alone: the worker there makes the code over SSH, and it never comes back here.
        try {
          return { name: (await pairByAddress(home, { destination, ...(name ? { name } : {}) }, { link })).name }
        } catch (error) {
          const said = error instanceof Error ? error.message : ''
          throw new Unavailable(SAID.test(said) ? said : `Could not pair ${destination}. Check that this Mac trusts its SSH host key and that its worker is installed.`)
        }
      }
      if (!name) throw new Unavailable('A pairing code needs a worker name.')
      try {
        await pairMachine(home, { name, link: { kind: 'ssh', destination }, code }, { link })
      } catch {
        // SSH stderr and worker refusals can repeat anything they received, including the one-time code.
        throw new Unavailable('Could not pair the worker. Check that its name is unused, its SSH host key is trusted, and the worker is waiting with a fresh code.')
      }
      return { name }
    },
    'pool.update': async ({ name }) => {
      const home = writableRoot()
      try {
        return await (update ?? updateWorker)(home, name)
      } catch (error) {
        // Its own sentences name the machine and its address only; anything else stays generic.
        const said = error instanceof Error ? error.message : ''
        throw new Unavailable(/^(No machine named |\S+ (is not reached|has a job running|'s worker is not)|\S+ has no Bun |Could not update the worker on )/.test(said) ? said : 'Could not update the worker. Check that the machine is online.')
      }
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
