/**
 * Hobkin's reports catch-up (069-report-catch-up), typed here because Hobkin ships plain JavaScript. The names are the
 * spec's contract with Hobkin's `src/cli/catch-up.mjs`, which is newer than some Hobkin, so the host looks them up on
 * the module. Hobkin stays the owner of the settings, the run and what it covers.
 */

declare module 'hobkin/src/cli/catch-up.mjs' {
  import type { CatchUpState } from '#shared/protocol/reports.ts'

  /** The settings as Hobkin keeps them, whether one is running, when the last finished, and how many unread reports wait. */
  export function readCatchUp(root: string): CatchUpState | Promise<CatchUpState>
  /** Saves the user's word and answers the settings as they now are. Throws Hobkin's refusal for a bad time or a count outside 1–1000. */
  export function setCatchUp(root: string, change: { daily?: string | null; pileUp?: number | null }): CatchUpState | Promise<CatchUpState>
  export function keptCatchUp(root: string): { daily: string; pileUp: number }
  export function tickCatchUp(root: string, app: unknown): void
  /** Starts one now on Hobkin's application, or starts nothing when nothing is uncovered and unread. Says which in Hobkin's words. */
  export function startCatchUp(root: string, app: unknown): { message: string } | Promise<{ message: string }>
}
