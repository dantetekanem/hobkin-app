declare module 'hobkin/src/cli/work/exact-control.mjs' {
  import type { WorkControlEffect, WorkControlRequest, WorkControlSeat, ProjectTarget, WorkStartTarget } from './work-control.ts'
  export function inspectExactControl(root: string, director: WorkControlSeat['director'], request: WorkControlRequest): { identity: unknown; proposed?: number; project?: ProjectTarget; start?: WorkStartTarget } | null
  export function applyExactControl(root: string, director: WorkControlSeat['director'], request: WorkControlRequest, guard: () => void): WorkControlEffect
}

declare module 'hobkin/src/cli/work/director.mjs' {
  import type { WorkControlEffect } from './work-control.ts'
  export class WorkDirector {
    constructor(options: Record<string, unknown>)
    active: Map<string, Record<string, unknown>>
    outlook(): Record<string, unknown>
    running(): Record<string, unknown>[]
    startExactNow(key: string, guard: () => void): WorkControlEffect
  }
}
