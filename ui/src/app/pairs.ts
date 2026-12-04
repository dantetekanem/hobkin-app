/**
 * Two agents on one screen (090-agents-side-by-side). An agent dragged from the screen menu's agents row, or from the
 * agents list under the chat, onto an agent's page joins it there: side by side, or one over the other. These are the
 * rules, with no window: where a drop lands, what it makes, how a pair comes apart, and how the menu draws one.
 */

/** A side of the agent screen, where a page of a pair stands. */
export type Side = 'left' | 'right' | 'top' | 'bottom'
/** Side by side, or one over the other. */
export type Axis = 'row' | 'column'

/** Two agents on one screen, by the window's ids for them. */
export interface Pair {
  /** The page at the left, or at the top. */
  first: string
  /** The page at the right, or at the bottom. */
  second: string
  axis: Axis
  /** The first page's share of the room, the gap between the pages left out. */
  share: number
  /** The agent shown alone when the pair formed: Separate goes back to it. */
  anchor: string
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

/** Where letting go puts the dragged agent: on a side of the screen, or in the place of a page of the pair. */
export type DropTarget = { kind: 'side'; side: Side } | { kind: 'replace'; agent: string }

/** The gap between the two pages, in pixels, where the line between them is. */
export const PANE_GAP = 10
/** The least room a page of a pair keeps, in pixels: across when side by side, down when one is over the other. */
export const SMALLEST = { row: 300, column: 220 } as const
/** How a pair starts: half of the room each. */
export const EVEN = 0.5

export const axisOf = (side: Side): Axis => (side === 'left' || side === 'right' ? 'row' : 'column')
/** The sides the first page of a pair stands on. */
const leads = (side: Side) => side === 'left' || side === 'top'

export const inPair = (pair: Pair, agent: string): boolean => pair.first === agent || pair.second === agent
export const partnerOf = (pair: Pair, agent: string): string => (pair.first === agent ? pair.second : pair.first)
/** The side `agent`'s page stands on. */
export const sideOf = (pair: Pair, agent: string): Side =>
  pair.axis === 'row' ? (pair.first === agent ? 'left' : 'right') : pair.first === agent ? 'top' : 'bottom'
/** How much of the room `agent`'s page takes. */
const sizeOf = (pair: Pair, agent: string) => (pair.first === agent ? pair.share : 1 - pair.share)
const samePair = (left: Pair, right: Pair) => left.first === right.first && left.second === right.second

/** The pair `agent` is in, if any. */
export function pairOf(pairs: readonly Pair[], agent: string | null): Pair | null {
  if (agent === null) return null
  return pairs.find((pair) => inPair(pair, agent)) ?? null
}

/**
 * The side of `rect` nearest `point`, measured against the rect's own proportions, so every side has room on a page of
 * any shape. Null off the rect.
 */
export function nearestSide(point: Point, rect: Rect): Side | null {
  const x = (point.x - rect.left) / rect.width
  const y = (point.y - rect.top) / rect.height
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null
  const away: ReadonlyArray<readonly [Side, number]> = [
    ['left', x],
    ['right', 1 - x],
    ['top', y],
    ['bottom', 1 - y],
  ]
  return away.reduce((near, next) => (next[1] < near[1] ? next : near))[0]
}

/** Where each page of a pair stands in `rect`, with the gap between them. */
export function paneRects(rect: Rect, pair: Pick<Pair, 'axis' | 'share'>): { first: Rect; second: Rect } {
  const row = pair.axis === 'row'
  const room = Math.max(0, (row ? rect.width : rect.height) - PANE_GAP)
  const lead = Math.round(room * pair.share)
  const rest = room - lead
  return row
    ? { first: { ...rect, width: lead }, second: { left: rect.left + lead + PANE_GAP, top: rect.top, width: rest, height: rect.height } }
    : { first: { ...rect, height: lead }, second: { left: rect.left, top: rect.top + lead + PANE_GAP, width: rect.width, height: rest } }
}

/**
 * Where letting go of `dragged` at `point` lands it, over the agent screen `screen` showing `page` alone or `pair`. On a
 * page alone, another agent takes the nearest side, and the page's own agent lands nowhere. On a pair, one of its own
 * takes a side of the whole screen, and any other agent the place of the page under the pointer.
 */
export function dropTarget({ point, screen, page, pair, dragged }: { point: Point; screen: Rect; page: string | null; pair: Pair | null; dragged: string }): DropTarget | null {
  const side = nearestSide(point, screen)
  if (side === null || page === null) return null
  if (!pair) return dragged === page ? null : { kind: 'side', side }
  if (inPair(pair, dragged)) return { kind: 'side', side }
  const { first } = paneRects(screen, pair)
  const row = pair.axis === 'row'
  const divide = (row ? first.left + first.width : first.top + first.height) + PANE_GAP / 2
  return { kind: 'replace', agent: (row ? point.x : point.y) < divide ? pair.first : pair.second }
}

/** What letting go makes: every pair then, the pair on screen, and the open agent, which is the one dragged. */
export interface DropPlan {
  pairs: Pair[]
  pair: Pair
  active: string
}

/** `page` and `dropped` on `side` of it, half of the room each. */
function placed(page: string, dropped: string, side: Side): Pair {
  const [first, second] = leads(side) ? [dropped, page] : [page, dropped]
  return { first, second, axis: axisOf(side), share: EVEN, anchor: page }
}

/** `agent`'s page moved to `side`, keeping its size. */
function moved(pair: Pair, agent: string, side: Side): Pair {
  const other = partnerOf(pair, agent)
  const size = sizeOf(pair, agent)
  return leads(side)
    ? { ...pair, first: agent, second: other, axis: axisOf(side), share: size }
    : { ...pair, first: other, second: agent, axis: axisOf(side), share: 1 - size }
}

/** `into` in the place of `out`. When `out` was the page the pair formed on, Separate goes back to the page that stays. */
function replaced(pair: Pair, out: string, into: string): Pair {
  const anchor = pair.anchor === out ? partnerOf(pair, out) : pair.anchor
  return pair.first === out ? { ...pair, first: into, anchor } : { ...pair, second: into, anchor }
}

/**
 * What letting go of `dragged` on `target` makes, with `page` the open agent on the agent screen. Null when it changes
 * nothing. The dragged agent leaves any other pair it was in, and that pair comes apart.
 */
export function planDrop({ pairs, page, dragged, target }: { pairs: readonly Pair[]; page: string | null; dragged: string; target: DropTarget }): DropPlan | null {
  if (page === null) return null
  const shown = pairOf(pairs, page)
  let made: Pair
  if (!shown) {
    if (target.kind !== 'side' || dragged === page) return null
    made = placed(page, dragged, target.side)
  } else if (inPair(shown, dragged)) {
    if (target.kind !== 'side') return null
    made = moved(shown, dragged, target.side)
    if (made.first === shown.first && made.axis === shown.axis) return null
  } else {
    if (target.kind !== 'replace' || !inPair(shown, target.agent)) return null
    made = replaced(shown, target.agent, dragged)
  }
  const next = shown
    ? pairs.filter((pair) => pair === shown || !inPair(pair, dragged)).map((pair) => (pair === shown ? made : pair))
    : [...pairs.filter((pair) => !inPair(pair, dragged) && !inPair(pair, page)), made]
  return { pairs: next, pair: made, active: dragged }
}

/**
 * Separate: the pair `page` is in comes apart, and the page that was open before it formed shows alone, or the other
 * one when that agent is not `alive`. Null when `page` is not in a pair.
 */
export function separate(pairs: readonly Pair[], page: string | null, alive: (agent: string) => boolean): { pairs: Pair[]; show: string } | null {
  const shown = pairOf(pairs, page)
  if (!shown) return null
  const show = alive(shown.anchor) ? shown.anchor : partnerOf(shown, shown.anchor)
  return { pairs: pairs.filter((pair) => pair !== shown), show }
}

/** An agent that ended leaves its pair, and its partner, if it had one, is shown alone. */
export function afterEnd(pairs: readonly Pair[], agent: string): { pairs: Pair[]; partner: string | null } {
  const pair = pairOf(pairs, agent)
  if (!pair) return { pairs: [...pairs], partner: null }
  return { pairs: pairs.filter((each) => each !== pair), partner: partnerOf(pair, agent) }
}

/**
 * The first page's share, kept so that both pages have at least their smallest room (`SMALLEST`) in `room` pixels
 * along the axis. With too little room for that, they share it evenly.
 */
export function clampShare(share: number, room: number, axis: Axis): number {
  const least = SMALLEST[axis] / (room - PANE_GAP)
  if (!Number.isFinite(share) || !(least > 0 && least < EVEN)) return EVEN
  return Math.min(1 - least, Math.max(least, share))
}

/**
 * The pairs whose agents are both still `listed`, and `keep`, the pair the user is on, whatever its agents do: a pair
 * comes apart once the user leaves it, never under them. The same list when nothing goes.
 */
export function prunePairs(pairs: readonly Pair[], listed: (agent: string) => boolean, keep: Pair | null): readonly Pair[] {
  const kept = pairs.filter((pair) => (keep !== null && samePair(pair, keep)) || (listed(pair.first) && listed(pair.second)))
  return kept.length === pairs.length ? pairs : kept
}

/** The pairs saved on disk that this window could have written: two different agents in each, every agent in one. */
export function sanePairs(value: unknown): Pair[] {
  if (!Array.isArray(value)) return []
  const taken = new Set<string>()
  const sane: Pair[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const { first, second, axis, share, anchor } = item as Partial<Record<keyof Pair, unknown>>
    if (typeof first !== 'string' || typeof second !== 'string' || !first || !second || first === second) continue
    if (axis !== 'row' && axis !== 'column') continue
    if (taken.has(first) || taken.has(second)) continue
    taken.add(first)
    taken.add(second)
    const kept = typeof share === 'number' && Number.isFinite(share) ? Math.min(0.9, Math.max(0.1, share)) : EVEN
    sane.push({ first, second, axis, share: kept, anchor: anchor === second ? second : first })
  }
  return sane
}

/** An item of the menu's agents row: an agent alone, or a pair drawn as one, its agents in their order on screen. */
export type MenuItem = { kind: 'one'; id: string } | { kind: 'pair'; pair: Pair; ids: readonly [string, string] }

/**
 * The menu's agents row with each pair drawn as one item, where the first of its agents in the row stands. A pair with an
 * agent the row does not have is drawn as its agents alone.
 */
export function menuItems(ids: readonly string[], pairs: readonly Pair[]): MenuItem[] {
  const here = new Set(ids)
  const drawn = new Set<string>()
  const items: MenuItem[] = []
  for (const id of ids) {
    if (drawn.has(id)) continue
    const pair = pairOf(pairs, id)
    if (pair && here.has(partnerOf(pair, id))) {
      items.push({ kind: 'pair', pair, ids: [pair.first, pair.second] })
      drawn.add(pair.first)
      drawn.add(pair.second)
    } else items.push({ kind: 'one', id })
  }
  return items
}

/** Each agent of a pair drawn in `items`, with its partner. */
export function partnersIn(items: readonly MenuItem[]): ReadonlyMap<string, string> {
  const partners = new Map<string, string>()
  for (const item of items) {
    if (item.kind !== 'pair') continue
    partners.set(item.ids[0], item.ids[1])
    partners.set(item.ids[1], item.ids[0])
  }
  return partners
}
