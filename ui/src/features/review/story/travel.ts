/**
 * What joins one focus to the next: the wire the pulse runs while the camera glides straight between them, or none.
 */
import { wirePins, type GraphFlow, type Point } from '#shared/review/layout.ts'
import { connectingEdge } from '#shared/review/story.ts'
import type { ReviewEdge, ReviewNode } from '#shared/review/types.ts'
import type { WireCurve } from '../graph/wire-path.ts'

export interface Travel {
  /** The id of the wire ridden. */
  wire: string
  /** True when it is ridden against its direction, from its right end to its left. */
  reversed: boolean
}

/**
 * The wire the pulse runs from one focus to another, or null when none joins them. `preferred` is the wire the review
 * file names for the step, used when it does join the two.
 */
export function pickTravel(edges: readonly ReviewEdge[], from: readonly string[], to: readonly string[], preferred?: string): Travel | null {
  if (from.length === 0 || to.length === 0) return null
  // Moving within the same focus is not a trip.
  if (from.length === to.length && from.every((id) => to.includes(id))) return null
  const named = preferred ? edges.find((edge) => edge.id === preferred) : undefined
  const ride = (named && connectingEdge([named], from, to)) ?? connectingEdge(edges, from, to)
  return ride ? { wire: ride.edge.id, reversed: ride.reversed } : null
}

type Placed = Pick<ReviewNode, 'id' | 'kind' | 'position'>

/**
 * The two pins of a wire: the middle of the right edge of its source and of the left edge of its target, or on a graph
 * that reads top to bottom, of the bottom edge of its source and of the top edge of its target.
 */
export function wireEnds(edge: Pick<ReviewEdge, 'from' | 'to'>, nodes: readonly Placed[], flow: GraphFlow = 'left-to-right'): { source: Point; target: Point } {
  const from = nodes.find((node) => node.id === edge.from)!
  const to = nodes.find((node) => node.id === edge.to)!
  return wirePins(from, to, flow)
}

/** Where the pulse is on the wire at progress `p` of a move: the camera glides straight, and the pulse runs the wire. */
export function pulsePoint(curve: WireCurve, reversed: boolean, p: number): Point {
  return curve.pointAt(reversed ? 1 - p : p)
}
