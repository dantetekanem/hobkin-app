import { CONFIRM_MS, createTwoClicks } from '../../../ui/src/lib/two-clicks.ts'
import { CLOSE_REASONS, closeWarning, type CloseReason } from '../issue-close-rules.ts'

export { CLOSE_REASONS, closeWarning, type CloseReason }

/**
 * Close issue on the GitHub page, confirmed in place by the core's two clicks: the first click arms the button, which waits ten seconds for
 * a second, and the second closes the issue through the host's gh, as the user. Completed is the reason unless the user picks Not planned.
 * Pure, so the timing is tested without a window; `rows.tsx` draws it. Spec: 024-github.
 */

/** How long the button waits for its second click, as every button that asks twice does (`CONFIRM_MS` in `lib/two-clicks.ts`). */
export const CLOSE_CONFIRM_MS = CONFIRM_MS

/** What the action answers with no host, which has nothing to close. */
export const SAMPLE_CLOSE = 'This is sample data, so nothing was closed. With a host, gh closes the issue on GitHub as you.'

/** One issue's Close issue button: the core's two clicks, closing with the reason chosen. `close` answers what was done, or throws why not. */
export function createIssueClose({ close, confirmMs = CLOSE_CONFIRM_MS }: { close: (reason: CloseReason) => Promise<string>; confirmMs?: number }) {
  return createTwoClicks<CloseReason>({ initial: 'completed', run: close, confirmMs })
}

export type IssueClose = ReturnType<typeof createIssueClose>

/** The host's command that closes an issue (`github.issue.close`), answering what was done. */
export type CloseCommand = (args: { repo: string; number: number; reason: CloseReason }) => Promise<{ message: string }>

/** What the second click does: the host closes the issue and says so. With no host there is nothing to close, and it answers that this is sample data. */
export async function closeIssueAs(reason: CloseReason, { live, issue, command }: { live: boolean; issue: { repo: string; number: number }; command: CloseCommand }): Promise<string> {
  if (!live) return SAMPLE_CLOSE
  const { message } = await command({ repo: issue.repo, number: issue.number, reason })
  return message
}
