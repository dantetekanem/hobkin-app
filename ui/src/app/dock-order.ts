import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { menuItems, type Grid, type MenuItem } from './grids.ts'

/**
 * User-chosen ordering of agents and grid groups in the sidebar AgentsDock, persisted across reloads.
 * Pure ordering rules live alongside the store so they are tested without a window.
 */

export type MoveDirection = 'up' | 'down' | 'top'

const MAX_SAVED = 200

function saneOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
    if (out.length >= MAX_SAVED) break
  }
  return out
}

/**
 * Applies a saved user order to one dock section (`durable` or `others`).
 * Agents not yet in `order` (newly started) stay ahead of ordered agents in their host order;
 * ordered agents follow in their saved relative order.
 */
export function orderAgents<T extends { id: string }>(list: readonly T[], order: readonly string[]): T[] {
  if (!order.length || list.length < 2) return [...list]
  const rank = new Map<string, number>()
  for (const [index, id] of order.entries()) rank.set(id, index)
  const fresh: T[] = []
  const pinned: { item: T; index: number }[] = []
  for (const item of list) {
    const at = rank.get(item.id)
    if (at === undefined) fresh.push(item)
    else pinned.push({ item, index: at })
  }
  if (!pinned.length) return [...list]
  pinned.sort((a, b) => a.index - b.index)
  return [...fresh, ...pinned.map((entry) => entry.item)]
}

export interface UnitPlacement {
  unit: MenuItem
  index: number
  total: number
  ids: readonly string[]
  isGroup: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  canMoveTop: boolean
}

/** Where `agentId` (or its combined grid group) sits among the visual units of its dock section. */
export function unitPlacement(sectionIds: readonly string[], grids: readonly Grid[], agentId: string): UnitPlacement | null {
  const units = menuItems(sectionIds, grids)
  const index = units.findIndex((unit) => (unit.kind === 'grid' ? unit.ids.includes(agentId) : unit.id === agentId))
  if (index < 0) return null
  const unit = units[index]!
  const ids = unit.kind === 'grid' ? unit.ids : [unit.id]
  return {
    unit,
    index,
    total: units.length,
    ids,
    isGroup: unit.kind === 'grid',
    canMoveUp: index > 0,
    canMoveDown: index + 1 < units.length,
    canMoveTop: index > 0,
  }
}

/**
 * Moves the standalone agent or combined grid group containing `agentId` up, down, or to the top of its dock section,
 * returning the updated persisted order while preserving IDs from other sections.
 */
export function moveUnitInOrder(
  sectionIds: readonly string[],
  grids: readonly Grid[],
  agentId: string,
  direction: MoveDirection,
  savedOrder: readonly string[],
): string[] {
  const units = menuItems(sectionIds, grids)
  const index = units.findIndex((unit) => (unit.kind === 'grid' ? unit.ids.includes(agentId) : unit.id === agentId))
  if (index < 0) return [...savedOrder]

  const next = [...units]
  if (direction === 'up') {
    if (index === 0) return [...savedOrder]
    ;[next[index - 1], next[index]] = [next[index]!, next[index - 1]!]
  } else if (direction === 'down') {
    if (index + 1 >= next.length) return [...savedOrder]
    ;[next[index], next[index + 1]] = [next[index + 1]!, next[index]!]
  } else {
    if (index === 0) return [...savedOrder]
    const [moved] = next.splice(index, 1)
    next.unshift(moved!)
  }

  const reordered = next.flatMap((unit) => (unit.kind === 'grid' ? [...unit.ids] : [unit.id]))
  const inSection = new Set(reordered)
  const rest = savedOrder.filter((id) => !inSection.has(id))
  return [...reordered, ...rest].slice(0, MAX_SAVED)
}

interface DockOrderState {
  order: readonly string[]
}

function makeDockOrder() {
  return create<DockOrderState>()(
    persist(() => ({ order: [] as readonly string[] }), {
      name: 'hobkin-client-dock-order',
      version: 1,
      merge: (saved, current) => {
        const order = (saved as { order?: unknown } | undefined)?.order
        return { ...current, order: saneOrder(order) }
      },
    }),
  )
}

const held = globalThis as { __hobkinDockOrder?: ReturnType<typeof makeDockOrder> }

export const useDockOrder = (held.__hobkinDockOrder ??= makeDockOrder())

/** Moves `agentId` (or its combined grid group) within its dock section and persists the new order. */
export function moveDockUnit(sectionIds: readonly string[], grids: readonly Grid[], agentId: string, direction: MoveDirection): void {
  const current = useDockOrder.getState().order
  const next = moveUnitInOrder(sectionIds, grids, agentId, direction, current)
  if (next.length === current.length && next.every((id, index) => id === current[index])) return
  useDockOrder.setState({ order: next })
}
