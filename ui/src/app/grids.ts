/**
 * Up to six agents on one screen (`091-agents-in-a-grid`, grown from `090-agents-side-by-side`). An agent dragged from
 * the screen menu's agents row, or from the agents list under the chat, onto an agent's page joins it there, and more
 * join the pages already there, up to three across and two down. These are the rules, with no window: where a drop
 * lands, what it makes, where each page stands, how the lines between them resize them, how a page leaves, and how the
 * menu draws a grid.
 *
 * A grid is lines of pages. Its lines stand side by side, each a column of at most two pages one over the other, or
 * one over the other, each a row of at most three pages side by side. Every size is a weight against its neighbors'.
 */

/** A side of a page, where another lands beside it. */
export type Side = 'left' | 'right' | 'top' | 'bottom'
/** Side by side, or one over the other. */
export type Axis = 'row' | 'column'

/** A page of a grid: an agent, and its share of its line as a weight. */
export interface Cell {
  agent: string
  size: number
}

/** A line of a grid: its share of the room as a weight, and its pages in order. */
export interface Line {
  size: number
  cells: Cell[]
}

/** Agents sharing the screen, by the window's ids for them. */
export interface Grid {
  /** How its lines stand: side by side, so each is a column, or one over the other, so each is a row. */
  axis: Axis
  /** At least two: a grid of one line stands its pages as lines the other way. */
  lines: Line[]
  /** Its agents in the order they joined, the page it formed on first: a page leaving hands the keyboard to the last. */
  joined: string[]
}

export interface Point {
  x: number
  y: number
}

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/** Where letting go puts the dragged agent: beside a page, or in its place (a page of the grid swaps with it). */
export type DropTarget = { kind: 'side'; agent: string; side: Side } | { kind: 'replace'; agent: string }

/** The gap between two pages, in pixels, where the line between them is. */
export const PANE_GAP = 10
/** The least room a page keeps, in pixels: across beside another, down over or under another. */
export const SMALLEST = { row: 300, column: 220 } as const
/** At most this many pages across the screen, and down it. */
export const MOST = { across: 3, down: 2 } as const
/** The middle of a page in a grid, as a share of its width and of its height: dropped there, an agent takes its place. */
const MIDDLE = 0.4

export const axisOf = (side: Side): Axis => (side === 'left' || side === 'right' ? 'row' : 'column')
const otherAxis = (axis: Axis): Axis => (axis === 'row' ? 'column' : 'row')
/** The sides a page lands on before the page it is dropped on. */
const leads = (side: Side) => side === 'left' || side === 'top'
/** How many lines a grid can have, and how many pages each line. */
const linesMost = (axis: Axis) => (axis === 'row' ? MOST.across : MOST.down)
const cellsMost = (axis: Axis) => (axis === 'row' ? MOST.down : MOST.across)
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)
const mean = (values: readonly number[]) => sum(values) / values.length
const one = (agent: string, size = 1): Line => ({ size, cells: [{ agent, size: 1 }] })

/** The agents of a grid in their order on screen: line by line. */
export const agentsOf = (grid: Grid): string[] => grid.lines.flatMap((line) => line.cells.map((cell) => cell.agent))
export const inGrid = (grid: Grid, agent: string): boolean => grid.lines.some((line) => line.cells.some((cell) => cell.agent === agent))

/** How many vertical columns of pages stand across the screen in `grid` (1 when alone or stacked, up to 3 across). */
export function columnsOf(grid: Grid | null): number {
  if (!grid || !grid.lines.length) return 1
  if (grid.axis === 'row') return grid.lines.length
  return Math.max(1, ...grid.lines.map((line) => line.cells.length))
}

/** The grid `agent` is in, if any. */
export function gridOf(grids: readonly Grid[], agent: string | null): Grid | null {
  if (agent === null) return null
  return grids.find((grid) => inGrid(grid, agent)) ?? null
}

/** Where `agent` stands: its line, and its place in the line. */
function locate(grid: Grid, agent: string): { line: number; cell: number } | null {
  for (const [line, each] of grid.lines.entries()) {
    const cell = each.cells.findIndex((entry) => entry.agent === agent)
    if (cell >= 0) return { line, cell }
  }
  return null
}

/** The same pages in the same places, whatever their sizes. */
export function sameLayout(left: Grid, right: Grid): boolean {
  const shapeOf = (grid: Grid) => JSON.stringify([grid.axis, grid.lines.map((line) => line.cells.map((cell) => cell.agent))])
  return shapeOf(left) === shapeOf(right)
}

// Where the pages stand.

/** A length on the screen: a part of the screen's own length, plus pixels. */
export interface Measure {
  part: number
  px: number
}

/** Where a page or a line between pages stands on the screen, whatever its size. */
export interface Place {
  left: Measure
  top: Measure
  width: Measure
  height: Measure
}

interface Span {
  start: Measure
  size: Measure
}

const WHOLE: Span = { start: { part: 0, px: 0 }, size: { part: 1, px: 0 } }

/** Where pieces of the given weights stand along a length, with `gap` pixels between each two. */
function spans(sizes: readonly number[], gap: number): Span[] {
  const total = sum(sizes)
  const gaps = (sizes.length - 1) * gap
  let before = 0
  return sizes.map((size, index) => {
    const part = size / total
    const start = { part: before, px: index * gap - before * gaps }
    before += part
    return { start, size: { part, px: -part * gaps } }
  })
}

/** A place from its span along `axis` and its span across it. */
const placed = (along: Span, across: Span, axis: Axis): Place =>
  axis === 'row'
    ? { left: along.start, width: along.size, top: across.start, height: across.size }
    : { top: along.start, height: along.size, left: across.start, width: across.size }

/** The gap after a span. */
const gapAfter = (span: Span, gap: number): Span => ({
  start: { part: span.start.part + span.size.part, px: span.start.px + span.size.px },
  size: { part: 0, px: gap },
})

/** Where each page of a grid stands, by its agent. */
export function placesOf(grid: Grid, gap = PANE_GAP): Map<string, Place> {
  const places = new Map<string, Place>()
  const inner = otherAxis(grid.axis)
  const lines = spans(grid.lines.map((line) => line.size), gap)
  grid.lines.forEach((line, index) => {
    const across = lines[index]!
    spans(line.cells.map((cell) => cell.size), gap).forEach((along, at) => places.set(line.cells[at]!.agent, placed(along, across, inner)))
  })
  return places
}

const lengthOf = (measure: Measure, of: number) => Math.round((measure.part * of + measure.px) * 100) / 100

/** A place in pixels, on a screen at `rect`. */
export function rectIn(place: Place, rect: Rect): Rect {
  return {
    left: rect.left + lengthOf(place.left, rect.width),
    top: rect.top + lengthOf(place.top, rect.height),
    width: lengthOf(place.width, rect.width),
    height: lengthOf(place.height, rect.height),
  }
}

/** Where each page of a grid stands on a screen at `rect`, in pixels. */
export function paneRects(rect: Rect, grid: Grid, gap = PANE_GAP): Map<string, Rect> {
  return new Map([...placesOf(grid, gap)].map(([agent, place]) => [agent, rectIn(place, rect)]))
}

/** A length as CSS: a percent of what holds it, plus pixels, both rounded past what a screen shows. */
function cssLength(measure: Measure): string {
  const percent = Math.round(measure.part * 1e6) / 1e4
  const px = Math.round(measure.px * 1000) / 1000
  const sign = px < 0 ? '-' : '+'
  return `calc(${percent}% ${sign} ${Math.abs(px)}px)`
}

/** A place as the window draws it, by the size of what holds it. */
export function cssOf(place: Place): { left: string; top: string; width: string; height: string } {
  return { left: cssLength(place.left), top: cssLength(place.top), width: cssLength(place.width), height: cssLength(place.height) }
}

/** A line between two pages, which resizes them. */
export interface Divider {
  /** The pages it stands between: the grid's lines (null), or the pages of one line. */
  line: number | null
  /** It stands after this one of them. */
  after: number
  /** How the two pages it divides stand: side by side, so it stands upright, or one over the other. */
  axis: Axis
  place: Place
}

/** The lines between the pages: those between the grid's lines first, then those inside each line. */
export function dividersOf(grid: Grid, gap = PANE_GAP): Divider[] {
  const inner = otherAxis(grid.axis)
  const lines = spans(grid.lines.map((line) => line.size), gap)
  const dividers: Divider[] = lines.slice(0, -1).map((span, after) => ({ line: null, after, axis: grid.axis, place: placed(gapAfter(span, gap), WHOLE, grid.axis) }))
  grid.lines.forEach((line, index) => {
    const cells = spans(line.cells.map((cell) => cell.size), gap).slice(0, -1)
    cells.forEach((span, after) => dividers.push({ line: index, after, axis: inner, place: placed(gapAfter(span, gap), lines[index]!, inner) }))
  })
  return dividers
}

// Resizing.

/** The weights of the pages a divider stands between: the lines', or one line's pages'. */
function sizesAt(grid: Grid, line: number | null): number[] {
  if (line === null) return grid.lines.map((each) => each.size)
  return grid.lines[line]?.cells.map((cell) => cell.size) ?? []
}

function withSizes(grid: Grid, line: number | null, sizes: readonly number[]): Grid {
  if (line === null) return { ...grid, lines: grid.lines.map((each, index) => ({ ...each, size: sizes[index]! })) }
  return {
    ...grid,
    lines: grid.lines.map((each, index) => (index === line ? { ...each, cells: each.cells.map((cell, at) => ({ ...cell, size: sizes[at]! })) } : each)),
  }
}

/** How much of the room the two pages beside `divider` share is the first's, from 0 to 1. */
export function shareBefore(grid: Grid, divider: Divider): number {
  const sizes = sizesAt(grid, divider.line)
  const first = sizes[divider.after] ?? 1
  const second = sizes[divider.after + 1] ?? 1
  return first / (first + second)
}

/** Where `divider` stands now, in pixels along a screen `room` pixels long on its axis. */
function dividerAt(grid: Grid, divider: Divider, room: number): number {
  const sizes = sizesAt(grid, divider.line)
  const total = sum(sizes)
  const space = room - (sizes.length - 1) * PANE_GAP
  return (sum(sizes.slice(0, divider.after + 1)) / total) * space + divider.after * PANE_GAP + PANE_GAP / 2
}

/**
 * The grid with `divider` moved to `at` pixels along a screen `room` pixels long on its axis: the two pages beside it
 * share their room anew, each keeping at least its smallest (`SMALLEST`), and the others keep theirs. With too little
 * room for that, the two share it evenly.
 */
export function resized(grid: Grid, divider: Divider, at: number, room: number): Grid {
  const sizes = sizesAt(grid, divider.line)
  const k = divider.after
  const space = room - (sizes.length - 1) * PANE_GAP
  if (k + 1 >= sizes.length || !(space > 0)) return grid
  const total = sum(sizes)
  const parts = sizes.map((size) => size / total)
  const before = sum(parts.slice(0, k))
  const both = parts[k]! + parts[k + 1]!
  const least = SMALLEST[divider.axis] / space
  const wanted = (at - k * PANE_GAP - PANE_GAP / 2) / space - before
  const mine = both < least * 2 || !Number.isFinite(wanted) ? both / 2 : Math.min(both - least, Math.max(least, wanted))
  parts[k] = mine
  parts[k + 1] = both - mine
  return withSizes(grid, divider.line, parts)
}

/** The grid with `divider` moved by `by` of the room, as the arrow keys move it. */
export function nudged(grid: Grid, divider: Divider, by: number, room: number): Grid {
  const space = room - (sizesAt(grid, divider.line).length - 1) * PANE_GAP
  return resized(grid, divider, dividerAt(grid, divider, room) + by * space, room)
}

/** The grid with the pages `divider` stands between sharing their room evenly, as a double-click on it does. */
export function evened(grid: Grid, divider: Divider): Grid {
  return withSizes(grid, divider.line, sizesAt(grid, divider.line).map(() => 1))
}

// Dropping.

/** The side `rect` is nearest at a point inside it, by where the point falls in it. */
function sideAt(x: number, y: number): Side {
  const away: ReadonlyArray<readonly [Side, number]> = [
    ['left', x],
    ['right', 1 - x],
    ['top', y],
    ['bottom', 1 - y],
  ]
  return away.reduce((near, next) => (next[1] < near[1] ? next : near))[0]
}

/** Where `point` falls in `rect`, as a share of its width and of its height. */
const within = (point: Point, rect: Rect) => ({ x: (point.x - rect.left) / rect.width, y: (point.y - rect.top) / rect.height })
const inside = ({ x, y }: { x: number; y: number }) => x >= 0 && x <= 1 && y >= 0 && y <= 1

/**
 * The side of `rect` nearest `point`, measured against the rect's own proportions, so every side has room on a page of
 * any shape. Null off the rect.
 */
export function nearestSide(point: Point, rect: Rect): Side | null {
  const at = within(point, rect)
  return inside(at) ? sideAt(at.x, at.y) : null
}

/** The page under `point`, or the nearest when it falls in the gap between two. */
function pageAt(point: Point, rects: ReadonlyMap<string, Rect>): { agent: string; rect: Rect } | null {
  let found: { agent: string; rect: Rect } | null = null
  let nearest = Number.POSITIVE_INFINITY
  for (const [agent, rect] of rects) {
    const dx = Math.max(rect.left - point.x, 0, point.x - rect.left - rect.width)
    const dy = Math.max(rect.top - point.y, 0, point.y - rect.top - rect.height)
    const distance = Math.hypot(dx, dy)
    if (distance < nearest) {
      found = { agent, rect }
      nearest = distance
    }
  }
  return found
}

/**
 * Where letting go of `dragged` at `point` lands it, over the agent screen `screen` showing `page` alone or `grid`. On a
 * page alone, another agent takes the nearest side, and the page's own agent lands nowhere. On a grid, the middle of the
 * page under the pointer takes its place (a page of the grid swaps with it), and its sides put the dragged agent beside
 * it while the grid has room that way: otherwise the side takes the place too. A page of the grid lands nowhere on its own.
 */
export function dropTarget({ point, screen, page, grid, dragged }: { point: Point; screen: Rect; page: string | null; grid: Grid | null; dragged: string }): DropTarget | null {
  const at = within(point, screen)
  if (page === null || !inside(at)) return null
  if (!grid) return dragged === page ? null : { kind: 'side', agent: page, side: sideAt(at.x, at.y) }
  const under = pageAt(point, paneRects(screen, grid))
  if (!under || under.agent === dragged) return null

  // A point in the gap between two pages counts as on the nearer one's edge.
  const spot = within(point, under.rect)
  const x = Math.min(1, Math.max(0, spot.x))
  const y = Math.min(1, Math.max(0, spot.y))
  const inMiddle = Math.abs(x - 0.5) <= MIDDLE / 2 && Math.abs(y - 0.5) <= MIDDLE / 2
  if (!inMiddle) {
    const side = sideAt(x, y)
    const fits = inGrid(grid, dragged) ? moved(grid, dragged, under.agent, side) : beside(grid, under.agent, dragged, side)
    if (fits) return { kind: 'side', agent: under.agent, side }
  }
  return { kind: 'replace', agent: under.agent }
}

/** What letting go makes: every grid then, the grid on screen, and the open agent, which is the one dragged. */
export interface DropPlan {
  grids: Grid[]
  grid: Grid
  active: string
}

/** The grid in its one shape: a single line stands its pages as lines the other way, and one page alone is no grid. */
function settled(grid: Grid): Grid | null {
  if (grid.lines.length !== 1) return grid.lines.length ? grid : null
  const [line] = grid.lines
  if (line!.cells.length < 2) return null
  return { ...grid, axis: otherAxis(grid.axis), lines: line!.cells.map((cell) => one(cell.agent, cell.size)) }
}

/** The grid without `agent`: its line closes up, and the others keep their sizes. Null when one page is left. */
function without(grid: Grid, agent: string): Grid | null {
  const lines = grid.lines.map((line) => ({ ...line, cells: line.cells.filter((cell) => cell.agent !== agent) })).filter((line) => line.cells.length > 0)
  return settled({ ...grid, lines, joined: grid.joined.filter((each) => each !== agent) })
}

/** `page` and `dropped` on `side` of it, each with `sizes` of the room: half each, unless given. */
function formed(page: string, dropped: string, side: Side, sizes: { page: number; dropped: number } = { page: 1, dropped: 1 }): Grid {
  const lines = [one(page, sizes.page), one(dropped, sizes.dropped)]
  return { axis: axisOf(side), lines: leads(side) ? lines.reverse() : lines, joined: [page, dropped] }
}

/**
 * `agent` beside `at` on `side`: a line of its own when the side is across the grid's lines, a page in `at`'s line
 * otherwise. It takes `size`, or as much as its neighbors have on average. Null with no room that way.
 */
function beside(grid: Grid, at: string, agent: string, side: Side, size?: number): Grid | null {
  const where = locate(grid, at)
  if (!where) return null
  const before = leads(side)
  const joined = grid.joined.includes(agent) ? grid.joined : [...grid.joined, agent]
  if (axisOf(side) === grid.axis) {
    if (grid.lines.length >= linesMost(grid.axis)) return null
    const lines = [...grid.lines]
    lines.splice(before ? where.line : where.line + 1, 0, one(agent, size ?? mean(grid.lines.map((line) => line.size))))
    return { ...grid, lines, joined }
  }
  const line = grid.lines[where.line]!
  if (line.cells.length >= cellsMost(grid.axis)) return null
  const cells = [...line.cells]
  cells.splice(before ? where.cell : where.cell + 1, 0, { agent, size: mean(line.cells.map((cell) => cell.size)) })
  return { ...grid, lines: grid.lines.map((each, index) => (index === where.line ? { ...each, cells } : each)), joined }
}

/**
 * `agent`, a page of the grid, moved to `side` of `at`. A page alone in its line keeps its line's size when it lands as a
 * line of its own, so two pages trading sides each keep theirs. Null with no room that way.
 */
function moved(grid: Grid, agent: string, at: string, side: Side): Grid | null {
  const from = locate(grid, agent)
  if (!from || agent === at) return null
  const line = grid.lines[from.line]!
  const size = line.cells.length === 1 ? line.size : undefined
  const rest = without(grid, agent)
  if (rest === null) {
    const other = grid.lines.find((each) => each !== line)
    const made = formed(at, agent, side, { page: other?.size ?? 1, dropped: size ?? 1 })
    return { ...made, joined: grid.joined }
  }
  const made = beside(rest, at, agent, side, axisOf(side) === rest.axis ? size : undefined)
  return made && { ...made, joined: grid.joined }
}

/** Two pages of the grid trading places, each taking the other's room. */
function swapped(grid: Grid, agent: string, other: string): Grid {
  const swap = (each: string) => (each === agent ? other : each === other ? agent : each)
  return { ...grid, lines: grid.lines.map((line) => ({ ...line, cells: line.cells.map((cell) => ({ ...cell, agent: swap(cell.agent) })) })) }
}

/** `into` in the place of `out`, with its room. It joins last, and `out` leaves. */
function replaced(grid: Grid, out: string, into: string): Grid {
  return {
    ...grid,
    lines: grid.lines.map((line) => ({ ...line, cells: line.cells.map((cell) => (cell.agent === out ? { ...cell, agent: into } : cell)) })),
    joined: [...grid.joined.filter((each) => each !== out), into],
  }
}

/** An agent dropped on the page of an agent alone: beside it, on the side it was dropped. */
function dropOnPage(page: string, dragged: string, target: DropTarget): Grid | null {
  return target.kind === 'side' && target.agent === page ? formed(page, dragged, target.side) : null
}

/**
 * An agent dropped on a page of the grid on screen. One from outside goes beside the page or takes its place; a page of
 * the grid moves beside it or swaps with it. Null when that changes nothing or has no room.
 */
function dropOnGrid(shown: Grid, dragged: string, target: DropTarget): Grid | null {
  if (!inGrid(shown, target.agent)) return null
  if (!inGrid(shown, dragged)) {
    return target.kind === 'side' ? beside(shown, target.agent, dragged, target.side) : replaced(shown, target.agent, dragged)
  }
  const made = target.kind === 'side' ? moved(shown, dragged, target.agent, target.side) : swapped(shown, dragged, target.agent)
  return made && !sameLayout(made, shown) ? made : null
}

/**
 * What letting go of `dragged` on `target` makes, with `page` the open agent on the agent screen. Null when it changes
 * nothing. The dragged agent leaves any other grid it was in, which keeps its other pages, or comes apart with one left.
 */
export function planDrop({ grids, page, dragged, target }: { grids: readonly Grid[]; page: string | null; dragged: string; target: DropTarget }): DropPlan | null {
  if (page === null || target.agent === dragged) return null
  const shown = gridOf(grids, page)
  const made = shown ? dropOnGrid(shown, dragged, target) : dropOnPage(page, dragged, target)
  if (!made) return null

  const leaving = (grid: Grid) => (inGrid(grid, dragged) ? without(grid, dragged) : grid)
  const next = shown ? grids.map((grid) => (grid === shown ? made : leaving(grid))) : [...grids.map(leaving), made]
  return { grids: next.filter((grid): grid is Grid => grid !== null), grid: made, active: dragged }
}

/** Keyboard add: try the committed page first, then other panes, without replacing or moving a pane already shown. */
export function planAddAgent(grids: readonly Grid[], page: string | null, agent: string): DropPlan | null {
  if (!page || page === agent) return null
  const shown = gridOf(grids, page)
  if (shown && inGrid(shown, agent)) return null
  const pages = [page, ...(shown ? agentsOf(shown).filter((each) => each !== page) : [])]
  for (const at of pages) {
    for (const side of ['right', 'bottom'] as const) {
      const plan = planDrop({ grids, page, dragged: agent, target: { kind: 'side', agent: at, side } })
      if (plan) return plan
    }
  }
  return null
}

// Leaving.

/** The last of `joined` to join that is still `alive`, or the last of all. */
const latest = (joined: readonly string[], alive: (agent: string) => boolean) => [...joined].reverse().find(alive) ?? joined.at(-1)!

/**
 * Separate: `agent` leaves its grid, and the others stay on the screen, or the one left shows alone. `show` is the agent
 * the keyboard goes to when `agent` was the open one: the last of the others to join that is still `alive`. Null when
 * `agent` is in no grid.
 */
export function separate(grids: readonly Grid[], agent: string, alive: (agent: string) => boolean): { grids: Grid[]; show: string } | null {
  const grid = gridOf(grids, agent)
  if (!grid) return null
  const rest = without(grid, agent)
  return {
    grids: grids.flatMap((each) => (each !== grid ? [each] : rest ? [rest] : [])),
    show: latest(rest?.joined ?? grid.joined.filter((each) => each !== agent), alive),
  }
}

/** An agent that ended leaves its grid. `partner` is the page shown in its place when it was the open one. */
export function afterEnd(grids: readonly Grid[], agent: string): { grids: Grid[]; partner: string | null } {
  const apart = separate(grids, agent, () => true)
  return apart ? { grids: apart.grids, partner: apart.show } : { grids: [...grids], partner: null }
}

/**
 * The grids without the agents that left the list, except `keep`, the grid the user is on, whatever its agents do: a
 * page goes once the user leaves its grid, never under them. A grid left with one page comes apart. The same list when
 * nothing goes.
 */
export function pruneGrids(grids: readonly Grid[], listed: (agent: string) => boolean, keep: Grid | null): readonly Grid[] {
  let changed = false
  const next = grids.flatMap((grid) => {
    if (keep !== null && sameLayout(grid, keep)) return [grid]
    const gone = agentsOf(grid).filter((agent) => !listed(agent))
    if (!gone.length) return [grid]
    changed = true
    const rest = gone.reduce<Grid | null>((left, agent) => left && without(left, agent), grid)
    return rest ? [rest] : []
  })
  return changed ? next : grids
}

// Reading back.

const saneSize = (size: unknown) => (typeof size === 'number' && Number.isFinite(size) && size > 0 ? Math.min(20, Math.max(0.05, size)) : 1)

/** A grid saved on disk, if this window could have written it, with none of the agents in `taken`. */
function saneGrid(item: unknown, taken: ReadonlySet<string>): Grid | null {
  if (!item || typeof item !== 'object') return null
  const { axis, lines, joined } = item as Partial<Record<keyof Grid, unknown>>
  if ((axis !== 'row' && axis !== 'column') || !Array.isArray(lines)) return null
  const seen = new Set<string>()
  const kept: Line[] = []
  for (const line of lines as unknown[]) {
    const { size, cells } = (line ?? {}) as Partial<Record<keyof Line, unknown>>
    if (!Array.isArray(cells)) return null
    const sane: Cell[] = []
    for (const cell of cells as unknown[]) {
      const agent = (cell as Partial<Cell> | null)?.agent
      if (typeof agent !== 'string' || !agent || seen.has(agent) || taken.has(agent)) return null
      seen.add(agent)
      sane.push({ agent, size: saneSize((cell as Partial<Cell>).size) })
    }
    if (sane.length) kept.push({ size: saneSize(size), cells: sane })
  }
  if (kept.length > linesMost(axis) || kept.some((line) => line.cells.length > cellsMost(axis))) return null
  const order = kept.flatMap((line) => line.cells.map((cell) => cell.agent))
  const first = Array.isArray(joined) ? [...new Set((joined as unknown[]).filter((agent): agent is string => typeof agent === 'string' && seen.has(agent)))] : []
  return settled({ axis, lines: kept, joined: [...first, ...order.filter((agent) => !first.includes(agent))] })
}

/** The grids saved on disk that this window could have written: two different agents at least in each, every agent in one. */
export function saneGrids(value: unknown): Grid[] {
  if (!Array.isArray(value)) return []
  const taken = new Set<string>()
  const sane: Grid[] = []
  for (const item of value as unknown[]) {
    const grid = saneGrid(item, taken)
    if (!grid) continue
    for (const agent of agentsOf(grid)) taken.add(agent)
    sane.push(grid)
  }
  return sane
}

/** The pairs `090-agents-side-by-side` saved, as grids: each keeps its sides, its sizes, and the page it formed on first. */
export function gridsFromPairs(value: unknown): Grid[] {
  if (!Array.isArray(value)) return []
  return saneGrids(
    (value as unknown[]).map((item) => {
      if (!item || typeof item !== 'object') return null
      const { first, second, axis, share, anchor } = item as Record<string, unknown>
      const lead = typeof share === 'number' && Number.isFinite(share) ? Math.min(0.9, Math.max(0.1, share)) : 0.5
      return {
        axis,
        lines: [
          { size: lead, cells: [{ agent: first, size: 1 }] },
          { size: 1 - lead, cells: [{ agent: second, size: 1 }] },
        ],
        joined: anchor === second ? [second, first] : [first, second],
      }
    }),
  )
}

// The menu.

/** An item of the menu's agents row: an agent alone, or a grid drawn as one, its agents in their order on screen. */
export type MenuItem = { kind: 'one'; id: string } | { kind: 'grid'; grid: Grid; ids: readonly string[] }

/**
 * The menu's agents row with each grid drawn as one item, where the first of its agents in the row stands. An agent the
 * row does not have is left out of its grid's item, and a grid with one agent in the row is drawn as that agent alone.
 */
export function menuItems(ids: readonly string[], grids: readonly Grid[]): MenuItem[] {
  const here = new Set(ids)
  const drawn = new Set<string>()
  const items: MenuItem[] = []
  for (const id of ids) {
    if (drawn.has(id)) continue
    const grid = gridOf(grids, id)
    const together = grid ? agentsOf(grid).filter((agent) => here.has(agent)) : []
    if (grid && together.length >= 2) {
      items.push({ kind: 'grid', grid, ids: together })
      for (const agent of together) drawn.add(agent)
    } else items.push({ kind: 'one', id })
  }
  return items
}

/** The names of agents sharing the screen, as a person says them: "A and B", "A, B and C". */
export const namesOf = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/** Each agent of a grid drawn in `items`, with the others drawn with it. */
export function partnersIn(items: readonly MenuItem[]): ReadonlyMap<string, readonly string[]> {
  const partners = new Map<string, readonly string[]>()
  for (const item of items) {
    if (item.kind !== 'grid') continue
    for (const id of item.ids) partners.set(id, item.ids.filter((other) => other !== id))
  }
  return partners
}
