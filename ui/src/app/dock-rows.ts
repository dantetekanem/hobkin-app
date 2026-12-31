/**
 * Where each piece of the agents dock's list sits, and which rows are drawn. The list shows about four rows, or more
 * once the user drags it taller, and scrolls through the rest. So with a hundred agents it mounts only the rows nearest
 * the middle of its view, six at its usual height, and always the selected one, which the list names to a screen reader
 * and the keyboard walks from. Pure, so the rule is tested without a window.
 */

/** Four rows of the list, in pixels: how tall it grows by itself. Each group's header and the line between the groups add their own height. */
export const FOUR_ROWS = 188
/** The share of the window's height the user may drag the list to (the user, 2026-12-26: "max is 40% of height of the screen"). */
const TALLEST_SHARE = 0.4
export const GROUP_HEAD = 24
export const GROUP_LINE = 13
/**
 * One agent's row until the dock measures one: its padding (12 px), the name's line (13 px at 1.25) and the line of
 * words under it (11 px at the page's 1.5).
 */
export const ROW = 44.75
/** The most rows the list mounts at once at its usual height. */
export const MOST_ROWS = 6

/** The list's two groups and the height of a row: the durable Hobkins first, then the agents that come and go under their header. */
export interface DockShape {
  durable: number
  others: number
  row: number
  /** How tall the user dragged the list, in pixels, as far as the window allows now. 0 before they did. */
  tall: number
}

/** Where the agents that come and go start: past the durable Hobkins, the line and their header, when those show. */
const othersFrom = ({ durable, others, row }: DockShape) => durable * row + (others ? GROUP_HEAD + (durable ? GROUP_LINE : 0) : 0)

/** The tops of the line between the groups and of the others' header. Null for what does not show. */
export function headsOf(shape: DockShape): { line: number | null; head: number | null } {
  if (!shape.others) return { line: null, head: null }
  const line = shape.durable ? shape.durable * shape.row : null
  return { line, head: shape.durable * shape.row + (line === null ? 0 : GROUP_LINE) }
}

/** The top of row `index`, counting the durable Hobkins and then the others as one walk. */
export function rowTop(shape: DockShape, index: number): number {
  return index < shape.durable ? index * shape.row : othersFrom(shape) + (index - shape.durable) * shape.row
}

/** The height of the whole list, drawn or not. */
export function listHeight(shape: DockShape): number {
  return othersFrom(shape) + shape.others * shape.row
}

/** How tall the list grows by itself, and the least the user can drag it to: four rows, with room for the headers and the line between the groups. */
export function leastHeight(shape: DockShape): number {
  return FOUR_ROWS + (shape.others ? GROUP_HEAD : 0) + (shape.durable && shape.others ? GROUP_LINE : 0)
}

/** The tallest the user can drag the list in a window this tall. */
export const tallest = (windowHeight: number) => Math.round(windowHeight * TALLEST_SHARE)

/** The height the list takes when it is dragged to `height`: between its four rows and its share of the window. */
export function dragged(shape: DockShape, windowHeight: number, height: number): number {
  return Math.max(leastHeight(shape), Math.min(Math.round(height), tallest(windowHeight)))
}

/** Only a list without a handle hugs its rows. A resizable list keeps the chosen height past the last row. */
export function viewHeight(shape: DockShape): number {
  const whole = listHeight(shape)
  const least = leastHeight(shape)
  return whole <= least ? whole : Math.max(least, shape.tall)
}

/** A list scrolled to within this many pixels of an end is at that end. */
const AT_END = 2
/** The most an edge fades, in pixels. */
const FADE = 30

/**
 * How many pixels fade at the list's top and bottom edges, where it goes on past what is in view. An edge fades no more
 * than the list goes on past it, so a list a few pixels off its top does not hide its first agent. From the list's own
 * sizes, never the page's: a row still arriving or leaving is drawn past the list's end for a moment, and is not more list.
 */
export function fadesOf(shape: DockShape, scrollTop: number): { above: number; below: number } {
  // A list that grew while it was scrolled has less left to scroll, before the page says how far it is scrolled now.
  const left = listHeight(shape) - viewHeight(shape)
  const fade = (past: number) => (past > AT_END ? Math.min(past, FADE) : 0)

  return { above: fade(Math.min(scrollTop, left)), below: fade(left - scrollTop) }
}

/** The scroll that puts row `index` in the middle of the view, within the list's ends. */
export function centeredOn(shape: DockShape, index: number): number {
  const view = viewHeight(shape)
  return Math.max(0, Math.min(rowTop(shape, index) + shape.row / 2 - view / 2, listHeight(shape) - view))
}

/** How many rows the list mounts at once: six at its usual height, and one more for each row's height the user added. */
export function mostRows(shape: DockShape): number {
  return MOST_ROWS + Math.ceil(Math.max(0, shape.tall - leastHeight(shape)) / shape.row)
}

/**
 * The rows to mount, in order: the selected one wherever it is, then the ones nearest the middle of the view, which
 * are the ones in it and then the next ones past its edges, up to `mostRows` in all.
 */
export function rowsInView(shape: DockShape, scrollTop: number, selected: number | null): number[] {
  const count = shape.durable + shape.others
  const middle = scrollTop + viewHeight(shape) / 2
  const away = (index: number) => Math.abs(rowTop(shape, index) + shape.row / 2 - middle)
  const nearest = Array.from({ length: count }, (_, index) => index).sort((left, right) => away(left) - away(right))
  const rows = selected !== null && selected >= 0 && selected < count ? [selected] : []
  const most = mostRows(shape)
  for (const index of nearest) {
    if (rows.length >= most) break
    if (index !== selected) rows.push(index)
  }
  return rows.sort((left, right) => left - right)
}

/** Where Up or Down moves the selection: to the next agent, no further than the last, and from the first back to the input. */
export function stepped(current: number, key: 'ArrowUp' | 'ArrowDown', count: number): number | 'input' {
  if (key === 'ArrowDown') return Math.min(current + 1, count - 1)
  return current === 0 ? 'input' : current - 1
}

/**
 * The agent the list brings to the middle: the one on the canvas, once the list has it. An agent opened at once, as a
 * new Hobkin is, reaches the list a moment later, and is followed then. Its place changing is no reason to follow it again.
 */
export function followedAgent(onAgent: boolean, openAgent: string | null, agents: readonly { id: string }[]): string | null {
  return onAgent && openAgent !== null && agents.some((agent) => agent.id === openAgent) ? openAgent : null
}
