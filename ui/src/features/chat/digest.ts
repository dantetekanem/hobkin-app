import { readMemoryNote, type MemoryNote } from '#shared/protocol/memory.ts'
import type { ChatMessage, NoticeLevel } from '#shared/protocol/snapshot.ts'
import { sha256 } from '#shared/review/sha256.ts'
import type { Report } from '../reports/report.ts'

/**
 * What hobkin's desk (075-chief-of-staff S3, S4) puts on a Chat line, read without trust: a line's level, and a digest,
 * the one message that holds what waited. A hobkin from before sends neither, and its lines are as they always were.
 */

const LEVELS: readonly NoticeLevel[] = ['P0', 'P1', 'P2', 'P3']

/** A line's level, or null when it has none or one this window does not know. */
export const levelOf = (value: unknown): NoticeLevel | null => (LEVELS.includes(value as NoticeLevel) ? (value as NoticeLevel) : null)

/** One line a digest holds, with its level, optional category/folding metadata, and what the user can do from it. */
export interface DigestLine {
  /** The original notice's identity, not the digest's. */
  id?: string
  text: string
  level: NoticeLevel | null
  category?: string
  scheduleId?: string
  reportId?: string
  foldedCount?: number
  /** The review it is about, which the line offers to open. */
  review?: string
  /** The memory an agent changed, which the page can open by name. */
  memory?: MemoryNote
}

export interface Digest {
  /** Its first line, the count: "Digest: 2 for today, 1 that can wait." */
  point: string
  /** Optional concise category/highlight preview shown right in Chat. */
  preview?: string
  /** Optional counts by category (`communication`, `finances`, `work`, etc.). */
  categories?: Record<string, number>
  /** What hobkin says between the point and the lines, such as what to move so today fits. */
  notes: string[]
  lines: DigestLine[]
}

function lineOf(item: unknown): DigestLine | null {
  if (!item || typeof item !== 'object') return null
  const { id, content, level, category, scheduleId, reportId, foldedCount, review, memory } = item as Record<string, unknown>
  if (typeof content !== 'string' || !content.trim()) return null
  const note = readMemoryNote(memory)
  return {
    ...(typeof id === 'string' && id ? { id } : {}),
    text: content.trim(),
    level: levelOf(level),
    ...(typeof category === 'string' && category ? { category } : {}),
    ...(typeof scheduleId === 'string' && scheduleId ? { scheduleId } : {}),
    ...(typeof reportId === 'string' && reportId ? { reportId } : {}),
    ...(typeof foldedCount === 'number' && Number.isInteger(foldedCount) && foldedCount > 1 ? { foldedCount } : {}),
    ...(typeof review === 'string' && review ? { review } : {}),
    ...(note ? { memory: note } : {}),
  }
}

/** Resolve only producer IDs: run notices hash the run ID; session notices prefix the session report ID. */
export function reportsByNotice(reports: readonly Report[]): Map<string, Report> {
  const byNotice = new Map<string, Report>()
  for (const report of reports) {
    byNotice.set(`notice:report:${sha256(report.id)}`, report)
    if (report.id.startsWith('session:')) byNotice.set(`notice:${report.id}`, report)
  }
  return byNotice
}

/** The digest a message is, or null when it is none, or holds no line this window can read: then it shows as any notice. */
export function readDigest(message: Pick<ChatMessage, 'content' | 'digest'>): Digest | null {
  const raw = message.digest as { items?: unknown; preview?: unknown; categories?: unknown } | undefined
  const items: unknown = raw?.items
  if (!Array.isArray(items)) return null
  const lines = items.map(lineOf).filter((line) => line !== null)
  if (!lines.length) return null
  // The content is the point, any notes, then a "- " line for each item, which `lines` already holds.
  const [point = '', ...rest] = message.content.split('\n').map((line) => line.trim())
  const preview = typeof raw?.preview === 'string' && raw.preview.trim() ? raw.preview.trim() : undefined
  const categories = raw?.categories && typeof raw.categories === 'object' && !Array.isArray(raw.categories)
    ? Object.fromEntries(Object.entries(raw.categories as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isInteger(v) && v > 0)) as Record<string, number>
    : undefined
  return {
    point: point || 'Digest',
    ...(preview ? { preview } : {}),
    ...(categories && Object.keys(categories).length ? { categories } : {}),
    notes: rest.filter((line) => line && !line.startsWith('- ')),
    lines,
  }
}
