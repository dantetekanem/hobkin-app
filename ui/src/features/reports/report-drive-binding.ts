import type { Report } from './report.ts'
import type { savedDrive } from './saved-drive.ts'
import type { Inbox } from './inbox.ts'

interface CommittedReportPage {
  readonly report: Report
  /** The version Page chose when it opened, which may differ from the latest host snapshot. */
  readonly short: string | null
  /** Explicitly reopening the saved short version may refresh Page's captured short. */
  readonly reopenSavedShort?: () => void
}

const committed = new WeakMap<HTMLElement, CommittedReportPage>()

/** Registered in the real Reader's layout commit; a DOM attribute by itself cannot attest a report. */
export function commitReportPage(article: HTMLElement, report: Report, short: string | null, reopenSavedShort?: () => void): () => void {
  const binding = { report, short, reopenSavedShort }
  committed.set(article, binding)
  return () => { if (committed.get(article) === binding) committed.delete(article) }
}

export const committedReportPage = (article: HTMLElement) => committed.get(article)

interface CommittedSavedRun { readonly report: Report; readonly ready: boolean; readonly drive?: ReturnType<typeof savedDrive> }
const savedRuns = new WeakMap<HTMLElement, CommittedSavedRun>()

/** Saved transcript stays in the native panel; only exact report identity, readiness and a closed metadata/control driver are bound. */
export function commitSavedRun(panel: HTMLElement, report: Report, ready: boolean, drive?: ReturnType<typeof savedDrive>): () => void {
  const binding = { report, ready, drive }
  savedRuns.set(panel, binding)
  return () => { if (savedRuns.get(panel) === binding) savedRuns.delete(panel) }
}
export const committedSavedRun = (panel: HTMLElement) => savedRuns.get(panel)

const undoLines = new WeakMap<HTMLElement, NonNullable<Inbox['removed']>>()
/** A particular native undo line, including its instance (not just the same ID or deadline). */
export function commitReportUndo(button: HTMLElement, removed: NonNullable<Inbox['removed']>): () => void {
  undoLines.set(button, removed)
  return () => { if (undoLines.get(button) === removed) undoLines.delete(button) }
}
export const committedReportUndo = (button: HTMLElement) => undoLines.get(button)
