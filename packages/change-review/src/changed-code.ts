/** Where the Reviewer reads each changed line: once, with the smallest part that holds it, or beside its file when no part does. */
import type { FileDiff, Hunk, ReviewNode } from './types.ts'

type Part = Pick<ReviewNode, 'id' | 'path' | 'lines' | 'change'>

export interface ChangedCode {
  /** The changed lines of each part as a diff, by the part's id. A part whose every line is with another part has none. */
  parts: Record<string, string>
  /** The changed lines no part holds, such as imports, by file: for the files read by line, never one only named or counted. */
  rest: { path: string; code: string }[]
}

/** The lines shown on each side of a changed one. */
const CONTEXT = 3

/** A line of a hunk and its number on each side. For a line one side lacks, that is the number of the next line there. */
interface Row {
  text: string
  old: number
  next: number
}

function rowsOf(hunk: Hunk): Row[] {
  // Git numbers a side with no lines by the line before it.
  let old = hunk.oldLines ? hunk.oldStart : hunk.oldStart + 1
  let next = hunk.newLines ? hunk.newStart : hunk.newStart + 1
  const rows: Row[] = []
  for (const text of hunk.lines) {
    if (text[0] === '\\') continue
    rows.push({ text, old, next })
    if (text[0] !== '+') old += 1
    if (text[0] !== '-') next += 1
  }
  return rows
}

/** The smallest part that holds a line: a method before its class, the first of two alike. */
function holderOf(line: number, parts: readonly Part[]): Part | undefined {
  let holder: Part | undefined
  for (const part of parts) {
    const [from, to] = part.lines
    if (from <= line && line <= to && (!holder || to - from < holder.lines[1] - holder.lines[0])) holder = part
  }
  return holder
}

/** The rows at `own` with a few rows around them, as a diff: each unbroken piece under its own line numbers. */
function diffOf(rows: readonly Row[], own: readonly number[]): string {
  const spans: [number, number][] = []
  for (const index of own) {
    const [from, to] = [Math.max(0, index - CONTEXT), Math.min(rows.length - 1, index + CONTEXT)]
    const last = spans.at(-1)
    if (last && from <= last[1] + 1) last[1] = to
    else spans.push([from, to])
  }
  return spans
    .map(([from, to]) => {
      const shown = rows.slice(from, to + 1)
      const side = (start: number, other: '+' | '-') => {
        const count = shown.filter(({ text }) => text[0] !== other).length
        return `${count ? start : start - 1},${count}`
      }
      return [`@@ -${side(shown[0]!.old, '+')} +${side(shown[0]!.next, '-')} @@`, ...shown.map(({ text }) => text)].join('\n')
    })
    .join('\n')
}

/**
 * Every changed line of the parts and of the files in `read`, placed once. A removed line belongs to the removed part
 * that held it at base, any other to the part around it at head. The few lines around each may be another part's, as in
 * any diff.
 */
export function changedCode(diffs: readonly FileDiff[], nodes: readonly Part[], read: ReadonlySet<string>): ChangedCode {
  const parts = new Map<string, string[]>()
  const rest: ChangedCode['rest'] = []
  for (const { path, hunks } of diffs) {
    const gone = nodes.filter((part) => part.path === path && part.change === 'removed')
    const there = nodes.filter((part) => part.path === path && part.change !== 'removed')
    if (!gone.length && !there.length && !read.has(path)) continue
    const loose: string[] = []
    for (const hunk of hunks) {
      const rows = rowsOf(hunk)
      const own = new Map<Part | undefined, number[]>()
      for (const [index, { text, old, next }] of rows.entries()) {
        if (text[0] !== '+' && text[0] !== '-') continue
        const holder = (text[0] === '-' ? holderOf(old, gone) : undefined) ?? holderOf(next, there)
        if (!holder && (!read.has(path) || !text.slice(1).trim())) continue
        const found = own.get(holder)
        if (found) found.push(index)
        else own.set(holder, [index])
      }
      for (const [part, indexes] of own) {
        const before = part ? parts.get(part.id) : loose
        const shown = diffOf(rows, indexes)
        if (before) before.push(shown)
        else parts.set(part!.id, [shown])
      }
    }
    if (loose.length) rest.push({ path, code: loose.join('\n') })
  }
  return { parts: Object.fromEntries([...parts].map(([id, shown]) => [id, shown.join('\n')])), rest }
}
