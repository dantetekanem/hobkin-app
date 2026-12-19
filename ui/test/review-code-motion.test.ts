import { expect, test } from 'bun:test'
import { anchorIdentity, codePosition, diffLayoutIdentity, diffOpeningRow, visibleCursor } from '../src/features/review/code/code-motion.ts'
import { diffOf, revealLines, showWholeFile, splitRows, startView, unifiedRows } from '../src/features/review/code/diff-rows.ts'

test('an exact opening targets the correct side even when context insertion shifts the virtual index', () => {
  const diff = diffOf('start\nold rule\nend', 'start\nnew rule\nend')
  const emphasis = [{ side: 'added' as const, startLine: 2, endLine: 2 }]
  const old = { side: 'deleted' as const, line: 2 }
  const now = { side: 'added' as const, line: 2 }
  const view = startView(diff, emphasis)
  const unified = unifiedRows(diff, view)
  const split = splitRows(diff, view)
  expect(diffOpeningRow(unified, emphasis, old, 0)).toBe(2)
  expect(diffOpeningRow(unified, emphasis, now, 0)).toBe(3)
  expect(diffOpeningRow(split, emphasis, old, 0)).toBe(2)
  expect(diffOpeningRow(unified, emphasis, { ...old, line: 99 }, 0)).toBe(-1)
})

test('cursor motion reads only mounted rows, skipping the inserted field and respecting the column', () => {
  const diff = diffOf('start\nold rule\nend', 'start\nnew rule\nend')
  const split = splitRows(diff, startView(diff))
  const visible = [{ index: 50000 }, { index: 50001 }]
  const reads: number[] = []
  const itemAt = (index: number) => {
    reads.push(index)
    return index === 50000 ? null : split[1]!
  }
  const cursor = { side: 'added' as const, line: 2, column: 'new' as const }
  expect(visibleCursor(visible, itemAt, cursor)).toBe(visible[1])
  expect(reads).toEqual([50000, 50001])
  expect(visibleCursor(visible, itemAt, { ...cursor, column: 'old' })).toBeUndefined()
  expect(visibleCursor(visible, itemAt, { ...cursor, line: 1 })).toBeUndefined()
  const unified = unifiedRows(diff, startView(diff))
  expect(visibleCursor(visible, () => unified[2]!, cursor)).toBe(visible[0])
})

test('a polled copy or a changed citation label does not reopen a diff, but a new side or line does', () => {
  const range = { side: 'added' as const, startLine: 4, endLine: 8 }
  const tag = { side: 'added' as const, line: 5, text: 'Running' }
  const refreshed = { ...tag, text: 'Passed' }
  expect(anchorIdentity([{ ...range }], refreshed)).toBe(anchorIdentity([range], tag))
  expect(anchorIdentity([range], { ...tag, side: 'deleted' })).not.toBe(anchorIdentity([range], tag))
  expect(anchorIdentity([range], { ...tag, line: 6 })).not.toBe(anchorIdentity([range], tag))
})

test('revealing real context or switching columns moves the layout, copied state does not', () => {
  const context = Array.from({ length: 30 }, (_, index) => `context ${index}`).join('\n')
  const diff = diffOf(`old\n${context}`, `new\n${context}`)
  const initial = startView(diff)
  const before = diffLayoutIdentity(initial, false)
  expect(diffLayoutIdentity({ ...initial }, false)).toBe(before)
  expect(diffLayoutIdentity(revealLines(diff, initial, 'added', 20, 20), false)).not.toBe(before)
  expect(diffLayoutIdentity(showWholeFile(initial), false)).not.toBe(before)
  expect(diffLayoutIdentity(initial, true)).not.toBe(before)
})

test('file order leads motion, then movement within a file, in either direction', () => {
  const early = codePosition(2, 4)
  const late = codePosition(2, 140)
  const next = codePosition(3, 0)
  expect(Math.sign(late - early)).toBe(1)
  expect(Math.sign(early - late)).toBe(-1)
  expect(Math.sign(next - late)).toBe(1)
  expect(Math.sign(late - next)).toBe(-1)
})
