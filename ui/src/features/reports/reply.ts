import { create } from 'zustand'
import type { Report } from './report.ts'

export { splitRoutineReference, withRoutineReference } from '#shared/reports/routine-reference.ts'

/** The report a reply is about: enough to name it on the message and for the host to find it. */
export interface ReplyTo {
  id: string
  title: string
  /** What it is about. A report when left out. */
  kind?: 'report' | 'routine' | 'item'
  /** A routine's file, from the routines folder down. */
  file?: string
  /** An action item's own words, which go to hobkin with the message since hobkin keeps no item to look up by id. */
  body?: string
}

interface ReportReplyState {
  /** The report that goes with the next message, if any. One at a time, as in the terminal app. */
  report: ReplyTo | null
  attach: (report: ReplyTo) => void
  clear: () => void
}

/**
 * "Reply in chat": the report the user's next message is about. The composer reads this to show the report on
 * the input and to send it along (hobkin's `send(text, report)`), and clears it once the message goes or the
 * user drops it. Until the composer is wired, the Reports screen is the only place that shows it.
 */
export const useReportReply = create<ReportReplyState>()((set) => ({
  report: null,
  attach: (report) => set({ report }),
  clear: () => set({ report: null }),
}))

/** Puts a report on the next message, as `r` does in the terminal app. */
export function replyToReport(report: Report): void {
  useReportReply.getState().attach({ id: report.id, title: report.title })
}

/** Puts a routine on the next message. hobkin's `about` only knows reports, so it goes as a line of words (`withRoutineReference`). */
export function replyToRoutine(routine: { id: string; title: string; file: string }): void {
  useReportReply.getState().attach({ id: routine.id, title: routine.title, kind: 'routine', file: routine.file })
}
