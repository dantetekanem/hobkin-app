export type Occasions = { id: string; label: string; date: string; daysBefore: number }[]
export type TimingWindow = { start: string; end: string; everyMinutes: number }
export type VersionedTimingEdit = { expectedDefinition: string } & ({ at: string | string[]; events?: never } | { window: TimingWindow } | { at: string; events: Occasions })
export interface TimingReceipt {
  status: 'draft' | 'discarded' | 'saved'; id: string; enabled: boolean; expectedDefinition: string; timezone: string;
  timing: { at?: string | string[]; window?: TimingWindow; events?: Occasions };
  nextState: 'scheduled' | 'held' | 'disabled' | 'unavailable'; nextOccurrence: string | null; previewOccurrence: string | null; previewOccurrences: string[]
}
export function guardedTimingChange(change: VersionedTimingEdit, guard: () => void): VersionedTimingEdit
export const ROUTINE_TIMING_HELP: string
export function routineTimingAction(action: unknown): boolean
export function parseRoutineTiming(args: string[]): { id: string; save: boolean; discard: boolean; json: boolean; expectedDefinition?: string }
export function runHostRoutineTiming(root: string, args: string[], options?: { now?: Date; save?: (id: string, change: VersionedTimingEdit) => Promise<unknown> }): Promise<TimingReceipt>
export function runRoutineTiming(root: string, args: string[]): Promise<string>
