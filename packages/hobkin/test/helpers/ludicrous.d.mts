import type { LudicrousState } from '../../../../shared/protocol/ludicrous.ts'

/** What the host's Ludicrous test uses of hobkin's own Ludicrous test home (`ludicrous.mjs` beside this file). */

export interface FakePi {
  args: string[]
  env: Record<string, string>
  cwd: string
  pid: number
  done: boolean
  finish(result?: { code?: number | null; signal?: string | null; error?: string | null }): void
}

export interface LudicrousHome {
  base: string
  root: string
  folder: string
  clock: { now: number }
  pis: { started: FakePi[]; running(): FakePi[] }
  conductor(change?: Record<string, unknown>): { tick(): Promise<void>; view(): LudicrousState }
  ticks(conductor: { tick(): Promise<void> }, count?: number, each?: () => void): Promise<void>
  building(plan: unknown, given?: { statuses?: Record<string, unknown>; queues?: Record<string, unknown[]> }): Promise<{ id: string }>
}

export function ludicrousHome(t: { after(fn: () => void): void }, options?: { origin?: boolean; tier?: number }): LudicrousHome
export const CONFIG: Record<string, unknown>
export const PLAN: unknown
export const SPEC: string
export function roleOf(agent: FakePi): string
export function valuesOf(args: string[], flag: string): string[]
export function write(folder: string, path: string, text: string): void
export function writesOf(agent: FakePi): string[]
