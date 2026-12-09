export type MemoryNowDriveAction =
  | { kind: 'memory-now-drive'; op: 'show' }
  | { kind: 'memory-now-drive'; op: 'add'; version: string; text: string }
  | { kind: 'memory-now-drive'; op: 'edit'; version: string; row: number; text: string }
  | { kind: 'memory-now-drive'; op: 'remove'; version: string; row: number }
  | { kind: 'memory-now-drive'; op: 'undo'; receipt: string }
export type MemoryNowDriveReceipt =
  | { op: 'show'; status: 'shown'; version: string; rows: readonly { row: number; text: string }[]; receipt?: string }
  | { op: 'add'|'edit'|'remove'|'undo'; status: 'awaiting-user' }
export function isMemoryNowDriveAction(a: unknown): a is MemoryNowDriveAction
export function isMemoryNowDriveView(v: unknown): boolean
export function matchesMemoryNowDrive(a: unknown, v: unknown): boolean
export function parseMemoryNowDrive(command: string,args: readonly string[]): { action: MemoryNowDriveAction; json: boolean } | { help: true } | undefined
export const MEMORY_NOW_DRIVE_HELP: string
