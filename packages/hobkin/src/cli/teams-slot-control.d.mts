export type TierId = 'fast' | 'mid' | 'high' | 'max'
export type SlotRole = 'read' | 'write'
export type ReviewRole = 'reviewer' | 'quick'
export type SlotBinding = { engine: 'pi'; model: string; effort: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' } | { engine: 'claude'; model: 'default' | 'opus' | 'sonnet' | 'haiku' | 'fable'; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' } | { engine: 'agy'; model: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' }
export type TeamsSlotRequest =
  | { kind: 'slots.show'; tier?: TierId; role?: SlotRole }
  | { kind: 'role.show'; role?: ReviewRole }
  | { kind: 'slots.set'; tier: TierId; role: SlotRole; version: string; binding: SlotBinding }
  | { kind: 'slots.follow'; tier: TierId; role: SlotRole; version: string }
  | { kind: 'role.set'; tier: TierId; role: ReviewRole; version: string }
export type TeamsSlotChange = { slots?: Partial<Record<TierId, Partial<Record<SlotRole, SlotBinding | null>>>>; review?: Partial<Record<ReviewRole, TierId>> }
export type TeamsSlotNative<T> = { readTiers: () => T | Promise<T>; applyGuardedTiers?: (change: TeamsSlotChange, expected: string, check: (current: T, version: string) => void) => Promise<T> }
export const TEAMS_SLOT_HELP: string
export function parseTeamsSlotArgs(words: string[]): { help: true } | { request: TeamsSlotRequest; json: boolean }
export function validTeamsSlotRequest(body: unknown): body is TeamsSlotRequest
export function runTeamsSlotRequest<T>(request: TeamsSlotRequest, native: TeamsSlotNative<T>): Promise<Record<string, unknown> & { kind: TeamsSlotRequest['kind']; status: 'observed' | 'saved' | 'partial' | 'stale' | 'handoff'; version: string }>
