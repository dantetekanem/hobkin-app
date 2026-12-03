export interface PoolMachine {
  name: string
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

export type PoolJobState = 'queued' | 'sending' | 'accepted' | 'running'

export interface PoolJob {
  id: string
  title: string
  state: PoolJobState
  machine: string | null
  pin: string | null
  contactLost: boolean
  cancelPending: boolean
}

export interface PoolOverview {
  machines: PoolMachine[]
  jobs: PoolJob[]
}
