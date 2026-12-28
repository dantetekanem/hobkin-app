import { MarkerType, type Edge, type XYPosition } from '@xyflow/react'

export const PROJECT_CARD = { width: 216, height: 188 }
export const PROJECT_STEP = { x: 288, y: 240 }
export type ProjectMapItem = { id: string; title: string; kind: string; position?: XYPosition }
export type ProjectMapLink = { from: string; to: string }

const gridPoint = (slot: number): XYPosition => ({
  x: (slot % 3) * PROJECT_STEP.x,
  y: Math.floor(slot / 3) * PROJECT_STEP.y,
})

/** Keep the original grid slots where possible, so dragging one card doesn't shuffle the board. */
export function mapPositions(items: readonly Pick<ProjectMapItem, 'id' | 'position'>[]): Map<string, XYPosition> {
  const saved = items.flatMap(({ position }) => position ? [position] : [])
  const clear = ({ x, y }: XYPosition) => !saved.some(point => Math.abs(point.x - x) < PROJECT_CARD.width + 16
    && Math.abs(point.y - y) < PROJECT_CARD.height + 16)
  const reserved = new Set<number>()
  items.forEach(({ position }, index) => {
    if (!position && clear(gridPoint(index))) reserved.add(index)
  })

  let slot = 0
  return new Map(items.map(({ id, position }, index) => {
    if (position || reserved.has(index)) return [id, position ?? gridPoint(index)]
    while (reserved.has(slot) || !clear(gridPoint(slot))) slot++
    return [id, gridPoint(slot++)]
  }))
}

export function mapEdges(links: readonly ProjectMapLink[], ids: ReadonlySet<string>): Edge[] {
  return links.filter(({ from, to }) => ids.has(from) && ids.has(to)).map(({ from, to }) => ({
    id: JSON.stringify([from, to]), source: from, target: to,
    focusable: false, selectable: false, reconnectable: false,
    markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color: 'var(--hb-wire)' },
  }))
}
