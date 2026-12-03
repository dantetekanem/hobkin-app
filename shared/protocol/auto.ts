import type { TierId } from '../tiers/tiers.ts'
import type { PoolTarget } from './pool.ts'

/** Only public choices cross the window boundary. An option id is meaningful for one submitted prompt. */
export type AutoResult =
  | { kind: 'choose'; question: string; options: { id: string; label: string }[] }
  | { kind: 'started'; id: string; run: string | null }

/** Fast can suggest work, never a machine, executable, permission or filesystem path. */
export type FirstIntent =
  | { kind: 'answer'; text: string }
  | { kind: 'work'; tier: TierId; projectIds: string[]; scratch: boolean; testing: boolean }

/** Internal handoff from the host to its durable runtime. Never accepted as a window command. */
export interface AutoLaunch {
  requestId: string
  text: string
  allowExternal: boolean
  cwd: string
  engine: { kind: 'tier'; tier: TierId }
  machine?: PoolTarget & { endpointId: string }
  workspace?: { name: string; source: 'existing' | 'empty' | 'project'; testing: boolean }
  expectedRevision?: string
  answer?: string
}
