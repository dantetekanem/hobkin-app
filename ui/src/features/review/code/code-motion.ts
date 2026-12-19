import { lineNumberOn, openingIndex, rowOfLine, type DiffItem, type DiffView, type Emphasis, type SplitItem } from './diff-rows.ts'

type Anchor = { side: Emphasis['side']; line: number }

/** Only a change of source coordinates opens the view again, not a refreshed citation label. */
export function anchorIdentity(emphasis: readonly Emphasis[] = [], tag?: Anchor): string {
  return JSON.stringify([emphasis.map(({ side, startLine, endLine }) => [side, startLine, endLine]), tag?.side, tag?.line])
}

/** The opening row in the virtual list, whose inserted row counts as a real slot. */
export function diffOpeningRow(items: readonly (DiffItem | SplitItem)[], emphasis: readonly Emphasis[], tag: Anchor | undefined, inserted: number): number {
  const at = tag ? rowOfLine(items, tag.side, tag.line) : openingIndex(items, emphasis)
  if (at < 0) return -1
  const opening = tag ? at : Math.max(0, at - 3)
  return inserted >= 0 && inserted <= opening ? opening + 1 : opening
}

/** Never scan the entire file to paint a rail. A note or a gap isn't a source line. */
export function visibleCursor<Row extends { index: number }>(
  visible: readonly Row[],
  itemAt: (index: number) => DiffItem | SplitItem | null,
  cursor: Anchor & { column: 'old' | 'new' },
): Row | undefined {
  return visible.find(({ index }) => {
    const item = itemAt(index)
    if (!item || item.type === 'gap') return false
    const line = item.type === 'line' ? item.line : cursor.column === 'new' ? item.right : item.left
    return line != null && lineNumberOn(line, cursor.side) === cursor.line
  })
}

/** Position within the tab/file never outweighs the order of the containing tab/file. */
export function codePosition(index: number, line: number): number {
  return index + (line > 0 ? line / (1 + line) : 0)
}

/** Layout changes only: marker updates, highlighting, and a note's contents are not layout transitions. */
export function diffLayoutIdentity(view: DiffView | null, split: boolean): string {
  return JSON.stringify([split, view?.whole ?? false, view?.more ?? {}])
}
