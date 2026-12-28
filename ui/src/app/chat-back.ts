import type { CanvasState } from '#shared/protocol/canvas.ts'
import { isOpen } from '@/features/canvas-panel/rules.ts'
import type { ScreenId } from './screens.ts'
import type { Stop } from './trail.ts'
import { canvasGrowth, DIVIDER_WIDTH } from './view-store.ts'

/** A full split hides the chat. A review leaves a dim strip that brings it back. */
export function chatBack({ reviewing, split, needsModel }: { reviewing: boolean; split: boolean; needsModel: boolean }): 'dim' | 'gone' | null {
  if (split && !needsModel) return 'gone'
  return reviewing ? 'dim' : null
}

interface SidebarInput {
  screen: ScreenId
  canvas: CanvasState | null
  canvasEngaged: boolean
  conversationWidth: number
  windowWidth: number
  trail: readonly Stop[]
  needsModel: boolean
  besideReview: boolean
  voiceOpen: boolean
}

/** Project both sides from the same render. A background tab must never move the chat. */
export function sidebarLayout(input: SidebarInput) {
  const { screen, canvas, conversationWidth, windowWidth, needsModel, besideReview, voiceOpen } = input
  const active = !needsModel && isOpen(canvas)
  const agent = screen === 'agent' && active
  const split = agent || (besideReview && !needsModel)
  const engaged = input.canvasEngaged && !voiceOpen && !needsModel
  const browser = active && canvas.kind !== 'drawing' && (agent || (screen === 'canvas' && engaged))
  const grow = canvasGrowth({
    screen, conversationWidth, windowWidth, trail: input.trail,
    canvasEngaged: engaged, split, browser,
  })
  const back = chatBack({ reviewing: grow > 0, split: split && !browser, needsModel })
  const edge = conversationWidth + DIVIDER_WIDTH - grow
  const strip = back === 'dim' ? edge : null
  return { grow, back, strip, availableWidth: windowWidth - edge, underPage: split ? (browser ? 'browser' : '') : undefined }
}
