import { foldsOf, type ReportPart } from './folds.ts'
import { plainLine, readerParts, shortOf, toneOf, type Report, type Tone, type Triage } from './report.ts'

/**
 * Pure presentation rules for the Report Reader: how the headline is derived from the finding,
 * when a short version should lead, which report Next unread jumps to, and how folds label and expand.
 */

const MAX_HEADLINE_CHARS = 220
const MIN_SPLIT_CHARS = 40
const LONG_REPORT_WORDS = 350
const MIN_SHORT_RATIO = 2
const SMALL_FOLD_WORDS = 80
const SMALL_FOLD_LINES = 6

const OUTCOME_NOTE: Record<string, string> = {
  failed: 'The run failed. What it wrote before it stopped is below.',
  incomplete: 'The run stopped before it finished. What it did is below.',
  interrupted: 'The run was interrupted. What it did is below.',
}

export interface ReaderHeadline {
  headline: string
  /** Remainder of a very long triage finding, set as the first body paragraph so no words are lost. */
  overflow: string | null
  /** True when one unbroken finding exceeds the comfortable display headline length. */
  compact: boolean
  tone: Tone
  /** Plain-text explanation for an unfinished run that wrote no triage line. */
  outcomeNote: string | null
}

/** Finds a sentence end between MIN_SPLIT_CHARS and MAX_HEADLINE_CHARS, or -1 when none fits. */
function sentenceSplit(text: string): number {
  let last = -1
  for (const match of text.matchAll(/[.!?]\s+/g)) {
    const end = match.index + 1
    if (end > MAX_HEADLINE_CHARS) break
    if (end >= MIN_SPLIT_CHARS) last = end
  }
  return last
}

export function readerHeadline(report: Report, triage: Triage | null): ReaderHeadline {
  const tone = toneOf(report, triage)
  if (triage?.message) {
    const plain = plainLine(triage.message)
    if (plain.length <= MAX_HEADLINE_CHARS) {
      return { headline: plain, overflow: null, compact: false, tone, outcomeNote: null }
    }
    const split = sentenceSplit(plain)
    if (split !== -1) {
      const overflow = plain.slice(split).trim()
      return { headline: plain.slice(0, split).trim(), overflow: overflow || null, compact: false, tone, outcomeNote: null }
    }
    return { headline: plain, overflow: null, compact: true, tone, outcomeNote: null }
  }
  return {
    headline: report.title,
    overflow: null,
    compact: false,
    tone,
    outcomeNote: OUTCOME_NOTE[report.outcome] ?? null,
  }
}

const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length

/** Words in visible body prose outside `<details>` folds, so collapsed verification blocks don't trigger short-first mode. */
function visibleBodyWords(markdown: string): number {
  let total = 0
  for (const part of foldsOf(markdown)) {
    if (part.kind === 'markdown') total += wordCount(part.text)
  }
  return total
}

/**
 * Short versions lead only when the visible body is genuinely long (> 350 words, at least 2x the short version)
 * and not critical/blocked, so warnings and single-screen reports open directly in full.
 */
export function shouldLeadWithShort(report: Report): string | null {
  const short = shortOf(report)
  if (!short) return null
  const tone = toneOf(report)
  if (tone === 'critical' || tone === 'blocked') return null
  const { markdown } = readerParts(report)
  const fullWords = visibleBodyWords(markdown || report.body)
  const shortWords = Math.max(1, wordCount(short))
  if (fullWords <= LONG_REPORT_WORDS || fullWords < shortWords * MIN_SHORT_RATIO) return null
  return short
}

/** The next unread report in the current list after `openId`, wrapping to the top if needed, never `openId` itself. */
export function nextUnreadReport(list: readonly Report[], openId: string | null, read: ReadonlySet<string>): Report | null {
  if (!list.length) return null
  const start = openId ? list.findIndex((report) => report.id === openId) : -1
  for (let offset = 1; offset <= list.length; offset += 1) {
    const candidate = list[(start + offset) % list.length]!
    if (candidate.id !== openId && !read.has(candidate.id)) return candidate
  }
  return null
}

/** Generic fold labels ("Verification", "Details", empty) read as "See more" / "See less". Specific labels stay as written. */
export function foldLabel(summary: string, open: boolean): string {
  const normalized = summary.trim().toLowerCase()
  if (normalized === '' || normalized === 'verification' || normalized === 'details') {
    return open ? 'See less' : 'See more'
  }
  return summary
}

/**
 * Small plain-text folds (<= 80 words, <= 6 non-empty lines, no code block, table, nested fold, or error fold)
 * start expanded so the reader does not hide a short note behind a click.
 */
export function foldStartsOpen(part: Extract<ReportPart, { kind: 'fold' }>): boolean {
  if (part.open) return true
  if (/\berror\b/i.test(part.summary)) return false
  let words = 0
  let lines = 0
  for (const child of part.parts) {
    if (child.kind !== 'markdown') return false
    if (/^ {0,3}(`{3,}|~{3,})/m.test(child.text)) return false
    if (/^\|.+\|\s*$/m.test(child.text)) return false
    for (const line of child.text.split('\n')) {
      if (line.trim()) lines += 1
    }
    words += wordCount(child.text)
    if (words > SMALL_FOLD_WORDS || lines > SMALL_FOLD_LINES) return false
  }
  return words > 0
}
