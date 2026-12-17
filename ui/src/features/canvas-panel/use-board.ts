import { useEffect, useMemo, useState } from 'react'
import { CANVAS_CLOSED, MAIN_CANVAS, type CanvasState } from '#shared/protocol/canvas.ts'
import { useGrids } from '@/app/grid-store.ts'
import { agentsOf, columnsOf, gridOf } from '@/app/grids.ts'
import { useStill } from '@/app/still.ts'
import { splitSizes, useView } from '@/app/view-store.ts'
import { useHasHost, useHost } from '@/lib/host/index.ts'
import { splitCandidates, splitOwner, windowCanvas, type SplitCandidate } from './rules.ts'
import { useCanvasBoards, type Board } from './store.ts'

/**
 * What the views read of each canvas: straight from the host's state, with the window's own part (`store.ts`) over it.
 * Each canvas is its owner's: `main` for the main hobkin's, a durable hobkin's id for its own.
 */

const EMPTY_BOARDS: Record<string, Board> = {}

/** `owner`'s canvas as the window shows it (`windowCanvas`), or null while the host has not said. A window with no host at all knows it is closed. */
export function useBoard(owner: string | null): CanvasState | null {
  const host = useHost((state) => {
    if (owner === null) return null
    if (owner === MAIN_CANVAS) return state.canvas
    // A host that tells the canvases and has none for this hobkin has its canvas closed.
    return state.canvases ? (state.canvases[owner] ?? CANVAS_CLOSED) : null
  })
  const closed = useCanvasBoards((state) => (owner === null ? null : (state.boards[owner]?.closed ?? null)))
  const dev = useCanvasBoards((state) => (owner === MAIN_CANVAS ? state.dev : null))
  const hasHost = useHasHost()
  return useMemo(() => {
    if (owner === null) return null
    return windowCanvas(host, { closed, dev }) ?? (hasHost ? null : CANVAS_CLOSED)
  }, [owner, host, closed, dev, hasHost])
}

/** The active agent split beside the agent screen (alone or sharing a grid). */
export interface ActiveSplit {
  /** Canvas owner (`hobkin` id or `session-...` owner). */
  owner: string
  /** Window agent id (`hobkin:<id>` or `session:<name>`) currently using this canvas. */
  agent: string
  /** Open canvas state for `owner`. */
  canvas: CanvasState & { url: string }
  /** All on-screen agents that currently have an open canvas, in grid order. */
  candidates: readonly SplitCandidate[]
  /** True while the agent screen is displaying a multi-agent grid. */
  inGrid: boolean
}

/**
 * The agent split currently open beside the agent screen, whether one agent shows alone or several share a grid.
 * Notes which agent owns the canvas and lists all grid agents with open canvases so the user can see and switch them.
 */
export function useSplit(): ActiveSplit | null {
  const screen = useView((view) => view.screen)
  const openAgent = useView((view) => view.openAgent)
  const grid = useGrids((state) => (screen === 'agent' ? gridOf(state.grids, openAgent) : null))
  const canvases = useHost((state) => (screen === 'agent' ? state.canvases : null))
  const boards = useCanvasBoards((state) => (screen === 'agent' ? state.boards : EMPTY_BOARDS))
  const preferredOwner = useCanvasBoards((state) => state.preferredSplitOwner)
  const hasHost = useHasHost()

  return useMemo(() => {
    if (screen !== 'agent') return null
    const gridAgents = grid ? agentsOf(grid) : null
    const canvasOf = (owner: string): CanvasState | null => {
      const host = canvases ? (canvases[owner] ?? CANVAS_CLOSED) : null
      return windowCanvas(host, { closed: boards[owner]?.closed ?? null, dev: null }) ?? (hasHost ? null : CANVAS_CLOSED)
    }
    const view = { screen, openAgent, gridAgents, preferredOwner }
    const candidates = splitCandidates(view, canvasOf)
    const owner = splitOwner(view, canvasOf)
    if (!owner) return null
    const active = candidates.find((candidate) => candidate.owner === owner)
    if (!active) return null
    return {
      owner: active.owner,
      agent: active.agent,
      canvas: active.canvas,
      candidates,
      inGrid: grid !== null,
    }
  }, [screen, openAgent, grid, canvases, boards, preferredOwner, hasHost])
}

/** The split's sizes now, from the window's width, the chat's width, and the active grid's column count. */
export function useSplitSizes(): ReturnType<typeof splitSizes> {
  const conversationWidth = useView((view) => view.conversationWidth)
  const gridCanvasShare = useView((view) => view.gridCanvasShare)
  const screen = useView((view) => view.screen)
  const openAgent = useView((view) => view.openAgent)
  const columns = useGrids((state) => columnsOf(screen === 'agent' ? gridOf(state.grids, openAgent) : null))
  const [width, setWidth] = useState(() => (typeof innerWidth === 'number' ? innerWidth : 0))
  useEffect(() => {
    const resize = () => setWidth(innerWidth)
    addEventListener('resize', resize)
    return () => removeEventListener('resize', resize)
  }, [])
  return useMemo(
    () => splitSizes(width, conversationWidth, columns, gridCanvasShare),
    [width, conversationWidth, columns, gridCanvasShare],
  )
}

/**
 * True once the canvas has arrived where it shows: `seconds` after it mounted, the time its travel takes, or at once
 * under Still. A drawing plays its first entrance only then.
 */
export function useArrival(seconds: number): boolean {
  const still = useStill()
  const [arrived, setArrived] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setArrived(true), seconds * 1000)
    return () => clearTimeout(timer)
  }, [seconds])
  return arrived || still
}
