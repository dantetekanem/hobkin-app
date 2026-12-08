declare module 'hobkin/src/cli/work/exact-control.mjs' {
  import type { WorkControlEffect, WorkControlRequest, WorkControlSeat } from './work-control.ts'
  export function inspectExactControl(root: string, director: WorkControlSeat['director'], request: WorkControlRequest): { identity: unknown; proposed?: number } | null
  export function applyExactControl(root: string, director: WorkControlSeat['director'], request: WorkControlRequest, guard: () => void): WorkControlEffect
}
