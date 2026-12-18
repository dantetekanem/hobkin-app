/**
 * Read-only exact-head property verification evidence in Change Review.
 * Separate from tests and TLA+ model proofs: a passed property never satisfies a test, model proof, or release check,
 * and pending, running, stalled, interrupted, or unavailable states never read as green. Pure.
 */
import { PROPERTY_EVIDENCE_STATES, type PropertyEvidence, type PropertyEvidenceState, type PropertyVerification } from './types.ts'

/** Full lowercase hex commit SHA (40-char SHA-1 or 64-char SHA-256). Short SHAs and refs never qualify. */
export const FULL_HEAD_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

const VALID_STATES: ReadonlySet<string> = new Set(PROPERTY_EVIDENCE_STATES)
const STATE_PRIORITY: Readonly<Record<PropertyEvidenceState, number>> = {
  violated: 7,
  stalled: 6,
  interrupted: 5,
  unavailable: 4,
  running: 3,
  pending: 2,
  passed: 1,
}
const MAX_ROWS = 128
const MAX_ID_CHARS = 120
const MAX_NAMED = 4

const BREAKS = /[\t\n\r\f\v\u0085\u2028\u2029]/g
const HIDDEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g

export const isFullHeadSha = (value: unknown): value is string => typeof value === 'string' && FULL_HEAD_SHA.test(value)

const cleanId = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const text = value.replace(BREAKS, ' ').replace(HIDDEN, '').replace(/ {2,}/g, ' ').trim().slice(0, MAX_ID_CHARS)
  return text || null
}

function normalizeRows(rows: unknown): PropertyEvidence[] {
  if (!Array.isArray(rows) || rows.length === 0) return []
  const byId = new Map<string, PropertyEvidence>()
  for (const raw of rows) {
    if (byId.size >= MAX_ROWS) break
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = raw as { id?: unknown; state?: unknown; durationMs?: unknown }
    const id = cleanId(entry.id)
    if (!id || typeof entry.state !== 'string' || !entry.state.trim()) continue
    // An unrecognized state never becomes green ('passed') and never fabricates a confirmed violation.
    const state: PropertyEvidenceState = VALID_STATES.has(entry.state) ? (entry.state as PropertyEvidenceState) : 'unavailable'
    const durationMs = typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs) && entry.durationMs >= 0 ? Math.round(entry.durationMs) : undefined
    const next: PropertyEvidence = durationMs === undefined ? { id, state } : { id, state, durationMs }
    const prev = byId.get(id)
    if (!prev || STATE_PRIORITY[next.state] > STATE_PRIORITY[prev.state]) byId.set(id, next)
  }
  return [...byId.values()]
}

/** Validates and normalizes exact-head property evidence; mismatched or non-full SHAs yield empty. */
export function normalizePropertyEvidence(input: PropertyVerification | null | undefined, expectedHead: string): PropertyEvidence[] {
  if (!input || !isFullHeadSha(expectedHead) || !isFullHeadSha(input.head) || input.head !== expectedHead) return []
  return normalizeRows(input.rows)
}

/** Validates persisted `graph.property_checks` strictly bound to `graph.head === expectedHead`. */
export function normalizeStoredPropertyChecks(rows: unknown, graphHead: unknown, expectedHead: string): PropertyEvidence[] {
  if (!isFullHeadSha(expectedHead) || !isFullHeadSha(graphHead) || graphHead !== expectedHead) return []
  return normalizeRows(rows)
}

export interface PropertyEvidenceSummary {
  total: number
  violated: PropertyEvidence[]
  passed: PropertyEvidence[]
  pending: PropertyEvidence[]
  running: PropertyEvidence[]
  stalled: PropertyEvidence[]
  interrupted: PropertyEvidence[]
  unavailable: PropertyEvidence[]
  incomplete: PropertyEvidence[]
  hasViolation: boolean
  allPassed: boolean
}

export function summarizePropertyEvidence(rows: readonly PropertyEvidence[]): PropertyEvidenceSummary {
  const violated: PropertyEvidence[] = []
  const passed: PropertyEvidence[] = []
  const pending: PropertyEvidence[] = []
  const running: PropertyEvidence[] = []
  const stalled: PropertyEvidence[] = []
  const interrupted: PropertyEvidence[] = []
  const unavailable: PropertyEvidence[] = []
  const incomplete: PropertyEvidence[] = []
  for (const row of rows) {
    switch (row.state) {
      case 'violated':
        violated.push(row)
        break
      case 'passed':
        passed.push(row)
        break
      case 'pending':
        pending.push(row)
        incomplete.push(row)
        break
      case 'running':
        running.push(row)
        incomplete.push(row)
        break
      case 'stalled':
        stalled.push(row)
        incomplete.push(row)
        break
      case 'interrupted':
        interrupted.push(row)
        incomplete.push(row)
        break
      case 'unavailable':
        unavailable.push(row)
        incomplete.push(row)
        break
    }
  }
  return {
    total: rows.length,
    violated,
    passed,
    pending,
    running,
    stalled,
    interrupted,
    unavailable,
    incomplete,
    hasViolation: violated.length > 0,
    allPassed: rows.length > 0 && passed.length === rows.length,
  }
}

function namedIds(rows: readonly PropertyEvidence[], code: boolean): string {
  const fmt = (id: string) => (code ? `\`${id.replace(/`/g, '')}\`` : id)
  const shown = rows.slice(0, MAX_NAMED).map((row) => fmt(row.id))
  const more = rows.length - shown.length
  if (more > 0) shown.push(`${more} more`)
  return shown.join(', ')
}

function incompleteParts(summary: PropertyEvidenceSummary, code: boolean): string[] {
  const groups: readonly [PropertyEvidenceState, readonly PropertyEvidence[]][] = [
    ['stalled', summary.stalled],
    ['interrupted', summary.interrupted],
    ['unavailable', summary.unavailable],
    ['running', summary.running],
    ['pending', summary.pending],
  ]
  return groups.flatMap(([state, group]) => (group.length ? [`${group.length} ${state} (${namedIds(group, code)})`] : []))
}

function violationWhyFromSummary(summary: PropertyEvidenceSummary): string | null {
  if (!summary.hasViolation) return null
  const noun = summary.violated.length === 1 ? 'a confirmed violation' : `${summary.violated.length} confirmed violations`
  return `Property verification found ${noun} at this commit: ${namedIds(summary.violated, false)}.`
}

/** One-line reason for confirmed property violation(s) at exact head; null when none are violated. */
export function propertyViolationWhy(rows: readonly PropertyEvidence[]): string | null {
  return violationWhyFromSummary(summarizePropertyEvidence(rows))
}

/** Concise non-green status note for assessment summaries when checks are incomplete/unavailable (and no violation). */
export function propertySummaryNote(rows: readonly PropertyEvidence[]): string | null {
  const summary = summarizePropertyEvidence(rows)
  if (summary.total === 0 || summary.hasViolation || summary.allPassed) return null
  const parts = incompleteParts(summary, false)
  if (!parts.length) return null
  return `Property verification at this commit: ${parts.join(', ')} — not passing.`
}

function storyLineFromSummary(summary: PropertyEvidenceSummary): string | null {
  if (summary.total === 0) return null
  const parts: string[] = []
  if (summary.hasViolation) {
    const noun = summary.violated.length === 1 ? 'Confirmed violation' : `${summary.violated.length} confirmed violations`
    parts.push(`${noun} in ${namedIds(summary.violated, true)}`)
  }
  const incomplete = incompleteParts(summary, true)
  if (incomplete.length) parts.push(`${incomplete.join(', ')} (not passing)`)
  if (summary.passed.length) parts.push(`${summary.passed.length} passed (${namedIds(summary.passed, true)})`)
  const tail = summary.hasViolation
    ? 'Automatic merge is held for this commit; separate from tests and TLA+ proofs.'
    : summary.incomplete.length
      ? 'Incomplete or unavailable checks are not passing; separate from tests and TLA+ proofs.'
      : 'Separate from tests and TLA+ proofs.'
  return `${parts.join('; ')}. ${tail}`
}

/** Markdown line body for `**Properties:** ...` in `story.md`; null when no evidence exists. */
export function propertyStoryLine(rows: readonly PropertyEvidence[]): string | null {
  return storyLineFromSummary(summarizePropertyEvidence(rows))
}

/** Plain-text review notice line(s) for `review.notices`; empty when no evidence exists. */
export function propertyNoticeLines(rows: readonly PropertyEvidence[]): string[] {
  const summary = summarizePropertyEvidence(rows)
  if (summary.total === 0) return []
  const parts: string[] = []
  if (summary.hasViolation) {
    const noun = summary.violated.length === 1 ? 'a confirmed violation' : `${summary.violated.length} confirmed violations`
    parts.push(`found ${noun}: ${namedIds(summary.violated, false)}`)
  }
  const incomplete = incompleteParts(summary, false)
  if (incomplete.length) parts.push(`${incomplete.join(', ')} (not passing)`)
  if (summary.passed.length) parts.push(`${summary.passed.length} passed (${namedIds(summary.passed, false)})`)
  const prefix = summary.hasViolation ? 'Property verification at this commit ' : 'Property verification at this commit: '
  const suffix = summary.hasViolation
    ? 'Automatic merge is held for this commit; manual decisions remain yours. Separate from tests and TLA+ proofs.'
    : summary.incomplete.length
      ? 'Incomplete or unavailable checks are not passing. Separate from tests and TLA+ proofs.'
      : 'Separate from tests and TLA+ proofs.'
  return [`${prefix}${parts.join('; ')}. ${suffix}`]
}

const PROPERTY_LINE = /^\*\*Properties:\*\* .*$/
const SAFE_OPENING = /^\*\*Safe to deploy\.\*\* .*$/
const SAFE_VERDICT = /^\*\*Verdict: safe to deploy\*\*(.*)$/

/**
 * Updates an existing rendered story in memory with live exact-head property verification evidence.
 * Preserves code blocks untouched, never fabricates a risky verdict, and removes stale `**Properties:**` lines when empty.
 */
export function applyPropertyEvidenceToStory(story: string, rows: readonly PropertyEvidence[], originalSafeReason?: string): string {
  if (!rows.length && !story.includes('**Properties:**')) return story
  const summary = summarizePropertyEvidence(rows)
  const line = storyLineFromSummary(summary)
  const violation = violationWhyFromSummary(summary)
  const out: string[] = []
  let fence = ''
  let section = ''
  let wroteOpening = false
  let wroteConclusion = false
  let restoreSafe = false
  const lines = story.split('\n')

  for (let index = 0; index < lines.length; index += 1) {
    const current = lines[index]!
    const mark = /^(`{3,})/.exec(current)
    if (fence) {
      out.push(current)
      if (mark && mark[1]!.length >= fence.length && current.trim() === mark[1]) fence = ''
      continue
    }
    if (mark) {
      fence = mark[1]!
      out.push(current)
      continue
    }
    if (current.startsWith('## ')) section = current.slice(3).trim()

    if (PROPERTY_LINE.test(current)) {
      const written = section === 'Opening' ? wroteOpening : wroteConclusion
      if (line && !written) {
        out.push(`**Properties:** ${line}`)
        if (section === 'Opening') wroteOpening = true
        if (section === 'Conclusion') wroteConclusion = true
      } else if (out.at(-1) === '') {
        out.pop()
      }
      continue
    }

    // Withdraw only a verdict that this overlay withheld. Never upgrade an unproven review.
    if (section === 'Opening' && current.startsWith('**No deployment verdict.** Property verification found ')) {
      restoreSafe = !violation && Boolean(originalSafeReason)
      out.push(restoreSafe ? `**Safe to deploy.** ${originalSafeReason}` : `**No deployment verdict.** ${violation ?? 'No current property evidence.'}`)
      continue
    }
    if (restoreSafe && section === 'Conclusion' && current.startsWith('**Verdict: no deployment verdict**')) {
      out.push(current.replace('**Verdict: no deployment verdict**', '**Verdict: safe to deploy**'))
      continue
    }
    if (violation && section === 'Opening' && SAFE_OPENING.test(current)) {
      out.push(`**No deployment verdict.** ${violation}`)
      continue
    }
    const verdictMatch = violation && section === 'Conclusion' ? SAFE_VERDICT.exec(current) : null
    if (verdictMatch) {
      out.push(`**Verdict: no deployment verdict**${verdictMatch[1] ?? ''}`)
      continue
    }

    out.push(current)

    if (line && section === 'Opening' && !wroteOpening && /^\*\*Level: /.test(current)) {
      out.push('', `**Properties:** ${line}`)
      wroteOpening = true
    } else if (line && section === 'Conclusion' && !wroteConclusion && /^\*\*Proof:\*\* /.test(current)) {
      out.push('', `**Properties:** ${line}`)
      wroteConclusion = true
    }
  }

  return out.join('\n')
}
