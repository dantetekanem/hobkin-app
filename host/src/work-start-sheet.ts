import type { Readable } from 'node:stream'
import { confirmationSheet, type SheetWindow } from './confirm-sheet.ts'
import type { Questions } from './questions.ts'
import type { WorkStartTarget } from './work-control.ts'

/** Compatibility wrapper over the shared trusted confirmation sheet for Work Start. */
export function workStartSheet(questions: Questions, window: () => SheetWindow | null, parent: Readable) {
  const sheet = confirmationSheet(questions, window, parent)
  return {
    close: sheet.close,
    windowChanged: sheet.windowChanged,
    confirm: (target: WorkStartTarget, signal: AbortSignal) => sheet.confirmWorkStart(target, signal),
  }
}
