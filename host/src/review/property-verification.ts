/**
 * Read-only exact-head property verification evidence for Change Review.
 * Reads approved verification rows synchronously via hobkin's `readVerification` (never spawns checks, waits, calls an
 * LLM, or modifies state) and overlays status/violations onto visible review assessment outputs without mixing them into
 * test results or TLA+ model proofs.
 */
import { readVerification, type PropertyEvidence } from 'hobkin/src/cli/work/verification/evidence.mjs'
import { deployOf, deployWhy, type AssessmentSummary } from '#shared/review/assessment.ts'
import {
  applyPropertyEvidenceToStory,
  isFullHeadSha,
  normalizePropertyEvidence,
  normalizeStoredPropertyChecks,
  propertyNoticeLines,
  propertySummaryNote,
  propertyViolationWhy,
} from '../../../packages/change-review/src/property-evidence.ts'

export type { PropertyEvidence }
export { applyPropertyEvidenceToStory, isFullHeadSha, normalizePropertyEvidence, normalizeStoredPropertyChecks, propertyNoticeLines }

export type PropertyVerificationRead = (root: string, slug: string, head: string) => readonly PropertyEvidence[]

/**
 * Exact-head property verification rows for one project revision.
 * Rejects non-full SHAs and unknown projects without calling `read`, logs read failures, and returns `[]` when empty.
 */
export function reviewPropertyChecks(
  { slug, head }: { slug: string | null | undefined; head: string },
  { data, read = readVerification, log }: { data: () => string; read?: PropertyVerificationRead; log?: (line: string) => void },
): PropertyEvidence[] {
  if (!slug || !isFullHeadSha(head)) return []
  try {
    return normalizePropertyEvidence({ head, rows: read(data(), slug, head) }, head)
  } catch (error) {
    log?.(`Change review at ${head.slice(0, 7)}: its property verification could not be read: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
}

function appendSentence(base: string | undefined, extra: string): string {
  const trimmed = base?.trim() ?? ''
  if (!trimmed) return extra
  if (trimmed.includes(extra)) return trimmed
  return `${trimmed} ${extra}`
}

/**
 * Overlays exact-head property status/violations onto an assessment summary without mutating disk state:
 * - Confirmed violations withhold a green `safe` deploy verdict (`deploy: null`) so the user sees the violation, while
 *   NEVER elevating `deploy` to `'risky'` (no automatic fix loop).
 * - Pending/running/stalled/interrupted/unavailable states keep `deploy` untouched and append a truthful non-green note.
 * - Passed states leave `deploy` and `why` untouched so properties never turn unrun/risky reviews green.
 */
export function overlayPropertySummary(summary: AssessmentSummary, rows: readonly PropertyEvidence[]): AssessmentSummary {
  if (!rows.length) return summary
  const violation = propertyViolationWhy(rows)
  if (violation) {
    const deploy = deployOf(summary)
    if (deploy === 'safe') return { ...summary, deploy: null, why: violation }
    return { ...summary, why: appendSentence(summary.why ?? deployWhy(summary), violation) }
  }
  const note = propertySummaryNote(rows)
  if (!note) return summary
  return { ...summary, why: appendSentence(summary.why ?? deployWhy(summary), note) }
}
