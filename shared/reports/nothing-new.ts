/**
 * A report that found nothing new (or is empty) is no report, so no list, count or notification keeps it.
 * Recognizes:
 * - explicit `no_change` outcomes
 * - empty or placeholder (`No result text.`) bodies
 * - the standard `Nothing new.` triage line
 * - short paraphrased zero-delta openings (`No new ...`, `All clear`, `Nothing to report`, `No changes ...`)
 *   when there is no `Critical:`/`Blocked:`/`Next:` marker and no failure/gap wording in the body.
 * A run that failed, stopped short or was stopped is never quiet.
 * Kept in lockstep with `saysNothingNew` in `packages/hobkin/src/cli/reports.mjs`.
 */
const nothingNew = /^(?:\*\*)?nothing new\.?(?:\*\*)?\.?$/i
const criticalOrBlocked = /^(?:\*\*)?(?:critical|blocked)(?:\*\*)?:/i
const nextLine = /^(?:\*\*)?next(?:\*\*)?:(?:\*\*)?\s+\S/im
const emptyPlaceholder = /^(?:no result text\.?|empty report\.?)$/i
const zeroDeltaLead = /^(?:\*\*)?(?:nothing new|no news|no new (?:emails?|messages?|items?|updates?|changes?|alerts?|findings?|events?|tasks?|prs?|pull requests?|issues?|activity|threads?|transactions?|bills?|deadlines?|entries)|no (?:material |notable |actionable )?(?:changes?|updates?|new findings?|action(?:s)? (?:needed|required)|issues?(?: found)?|follow-?ups?)|all clear|nothing (?:to report|material changed|requires? attention|needs? attention|changed|new to report))(?:\b[^.!?\n]{0,80})?[.!]?(?:\*\*)?$/i
const gapOrFailureSignal = /\b(?:failed|failure|error|blocked|unverified|could not|couldn't|unable to|timed out|missing coverage|rate limit|denied|auth(?:entication)? (?:expired|failed)|action required)\b/i
const wentWrong = new Set(['failed', 'incomplete', 'interrupted'])
const MAX_PARAPHRASED_QUIET_WORDS = 120

/** The first line with words on it, trimmed, read without splitting the rest of a long report. */
function firstLineOf(text: string): string {
  const start = text.trimStart()
  const end = start.indexOf('\n')
  return (end === -1 ? start : start.slice(0, end)).trim()
}

function wordCountUnder(text: string, limit: number): boolean {
  let count = 0
  for (const _ of text.matchAll(/\S+/g)) {
    if (++count > limit) return false
  }
  return true
}

/** Whether a report row found nothing new or is empty. A row that is not an object with text is not judged. */
export function isNothingNewReport(row: unknown): boolean {
  if (row === null || typeof row !== 'object') return false
  const { body, outcome } = row as { body?: unknown; outcome?: unknown }
  const status = String(outcome ?? '')
  if (wentWrong.has(status)) return false
  if (status === 'no_change') return true
  if (typeof body !== 'string') return false
  const trimmed = body.trim()
  if (!trimmed || emptyPlaceholder.test(trimmed)) return true
  const first = firstLineOf(trimmed)
  if (nothingNew.test(first)) return true
  if (criticalOrBlocked.test(first) || nextLine.test(trimmed)) return false
  return zeroDeltaLead.test(first) && wordCountUnder(trimmed, MAX_PARAPHRASED_QUIET_WORDS) && !gapOrFailureSignal.test(trimmed)
}

/** The reports that say something, in their order. */
export const withoutNothingNew = <Row>(rows: readonly Row[]): Row[] => rows.filter((row) => !isNothingNewReport(row))
