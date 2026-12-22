import type { BoardWidget } from 'hobkin/src/cli/widget-shapes.mjs'

/**
 * How Home packs its board (078-home-widgets). Widgets that fill half of Home's width, alone or side by side, stack in
 * two columns, so a short one leaves no empty space beside a tall one. Anything else keeps a row of its own.
 */

/** The left or the right column. */
export type Side = 0 | 1
/** What fills one column's width: a half, or smaller widgets side by side, such as a third and a sixth. */
export type Unit = readonly BoardWidget[]
export type Band = { kind: 'row'; widgets: BoardWidget[] } | { kind: 'stack'; units: Unit[]; sides: Side[] }

const HALF = 3
/** Sixths of Home's width. A width given as a percentage is the user's own, so it stays in its row. */
const SIXTHS: Partial<Record<BoardWidget['size'], number>> = { full: 6, half: HALF, third: 2, sixth: 1 }
const sixths = ({ size }: BoardWidget) => SIXTHS[size] ?? (parseFloat(size) / 100) * 6

/** The rows a board falls into when each widget goes beside the last one until there is no room. */
function rowsOf(widgets: readonly BoardWidget[]): BoardWidget[][] {
  const rows: BoardWidget[][] = []
  let left = 0
  for (const widget of widgets) {
    const width = sixths(widget)
    if (!rows.length || width > left + 1e-6) {
      rows.push([])
      left = 6
    }
    rows.at(-1)!.push(widget)
    left -= width
  }
  return rows
}

/** A row's two halves, or its one, or null for a row that does not part in the middle. */
function halvesOf(row: readonly BoardWidget[]): Unit[] | null {
  if (row.some(({ size }) => !SIXTHS[size])) return null
  let width = 0
  const middle = row.findIndex((widget) => (width += sixths(widget)) === HALF)
  if (middle < 0) return null
  const rest = row.slice(middle + 1)
  return rest.length ? [row.slice(0, middle + 1), rest] : [row.slice(0, middle + 1)]
}

export function bandsOf(widgets: readonly BoardWidget[]): Band[] {
  const bands: Band[] = []
  for (const row of rowsOf(widgets)) {
    const halves = halvesOf(row)
    const last = bands.at(-1)
    if (!halves) bands.push({ kind: 'row', widgets: row })
    else {
      const stack = last?.kind === 'stack' ? last : { kind: 'stack' as const, units: [], sides: [] }
      if (stack !== last) bands.push(stack)
      stack.units.push(...halves)
      stack.sides.push(...halves.map((_, side) => side as Side))
    }
  }
  return bands
}

export const unitKey = (unit: Unit) => unit.map(({ id }) => id).join('+')

/** What keeping a widget on the side its row gives it is worth in height, so little is gained by moving it for less. */
const SIDE_WORTH = 24
/** Past this many, trying every way to part them takes too long, so each goes to the shorter column. */
const MOST_TRIED = 12

/**
 * The side for each unit that ends both columns nearest to each other. Each column keeps the board's order from the
 * top, the first unit stays where it is, and `given` are the sides the board's rows give them.
 */
export function balance(heights: readonly number[], given: readonly Side[], gap: number): Side[] {
  if (heights.length > MOST_TRIED) {
    const ends = [0, 0]
    return heights.map((height) => {
      const side: Side = ends[1]! < ends[0]! ? 1 : 0
      ends[side]! += height + gap
      return side
    })
  }
  let best: { cost: number; sides: Side[] } | null = null
  const others = Math.max(0, heights.length - 1)
  for (let way = 0; way < 2 ** others; way++) {
    const ends = [0, 0]
    let moved = 0
    const sides = heights.map((height, index) => {
      const side = (index ? (way >> (others - index)) & 1 : given[0]) as Side
      ends[side]! += height + gap
      if (side !== given[index]) moved += 1
      return side
    })
    const cost = Math.max(ends[0]!, ends[1]!) + moved * SIDE_WORTH
    if (!best || cost < best.cost) best = { cost, sides }
  }
  return best?.sides ?? []
}
