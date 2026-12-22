/** Public worker identity. A name can be reused after a machine is removed and paired again. */
export interface PoolTarget {
  name: string
  workerId: string
  pairedAt: string
  /** Public identifier for this pairing, not a credential. */
  pairingId: string
}

/** Older hosts may name the worker but not the exact pairing. Such a machine is inventory only. */
export function poolTargetOf(value: unknown): PoolTarget | null {
  if (!value || typeof value !== 'object') return null
  const { name, workerId, pairedAt, pairingId } = value as Partial<PoolTarget>
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)
    || typeof workerId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(workerId)
    || typeof pairedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(pairedAt)
    || typeof pairingId !== 'string' || !/^[0-9a-f]{64}$/.test(pairingId)) return null
  return { name, workerId, pairedAt, pairingId }
}

/** A folder private to this conversation on the worker. Empty workspaces never receive Mac files. */
export interface PoolWorkspace {
  name: string
  source: 'empty' | 'project'
  testing: boolean
}

export const POOL_CAPABILITIES = [
  'durable-chat-v1', 'owned-subagent-v1', 'ludicrous-packet-v1', 'workspace-chat-v1', 'test-chat-v1',
  'native-mac-v1',
] as const
export type PoolCapability = (typeof POOL_CAPABILITIES)[number]

/** What a chat on a native Mac (`native-mac-v1`) runs on unless the launch names another Gemini model. */
export const NATIVE_MAC_ENGINE = { kind: 'antigravity', model: 'gemini-4-neon-high' } as const

/** Whether a native Mac can run this engine: Antigravity on a Gemini model named outright, never an account default. */
export function isNativeMacEngine(engine: { kind: string; model?: unknown }): boolean {
  return engine.kind === 'antigravity' && typeof engine.model === 'string' && /^gemini-[a-z0-9][a-z0-9._-]{0,120}$/.test(engine.model)
}

export interface PoolMachine {
  name: string
  workerId?: string
  pairedAt?: string
  pairingId?: string
  capabilities?: PoolCapability[]
  /** Allowed for the selected checkout and not revoked. False when no checkout is selected. */
  eligible: boolean
  revoked: boolean
  /** Last known reachability, or null when not known. */
  reachable: boolean | null
  occupied: number
  slots: number
  /** Unoccupied configured slots, not a guarantee of reachability. */
  free: number
}

/** The settings a paired worker exposes to the window, never its credential or command. */
/** A paired machine as Settings shows it: where it is, whether it answers, and whether its worker can run anything yet. */
export interface PoolDestination {
  name: string
  pairingId?: string
  destination: string | null
  slots: number
  /** How many jobs it may hold waiting beyond its slots and start by itself (086). Absent means none. */
  line?: number
  revoked: boolean
  /** Whether it answered when last asked; null before anyone asked. */
  reachable: boolean | null
  /** Its worker says it can run at least one kind of job. False means it needs a worker update or setup. */
  ready: boolean
  /** The hobkin version its worker runs, when it said. */
  version: string | null
}

export type PoolJobState = 'queued' | 'sending' | 'accepted' | 'running'

export interface PoolJob {
  id: string
  title: string
  state: PoolJobState
  machine: string | null
  pin: string | null
  contactLost: boolean
  cancelPending: boolean
  /** Set while the job waits in its machine's line: how many wait ahead of it there (086). It has not started. */
  ahead?: number
}

export interface PoolOverview {
  machines: PoolMachine[]
  jobs: PoolJob[]
}
