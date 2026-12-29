import type { CanvasState } from '#shared/protocol/canvas.ts'
import { isOpen } from '@/features/canvas-panel/rules.ts'
import type { ScreenId } from './screens.ts'
import type { Stop } from './trail.ts'
import { browserConversation, canvasGrowth, CONVERSATION_WIDTH, DIVIDER_WIDTH, type BrowserSide } from './view-store.ts'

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
  browserWidths?: Partial<Record<BrowserSide, number | null>>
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
  const page = active && canvas.kind !== 'drawing'
  const mainBrowser = page && screen === 'canvas'
  const preferred = input.browserWidths?.main
  const expand = mainBrowser && engaged && preferred == null
  const chatWidth = mainBrowser
    ? browserConversation(windowWidth, expand ? CONVERSATION_WIDTH.min : conversationWidth, preferred).width
    : conversationWidth
  const grow = canvasGrowth({
    screen, conversationWidth: chatWidth, windowWidth, trail: input.trail,
    canvasEngaged: engaged, split, browser: (agent && page) || expand,
  })
  const back = chatBack({ reviewing: grow > 0, split: split && !page, needsModel })
  const edge = chatWidth + DIVIDER_WIDTH - grow
  const strip = back === 'dim' ? edge : null
  return { grow, back, strip, chatWidth, mainBrowser, availableWidth: windowWidth - edge, underPage: split ? (agent && page ? 'browser' : '') : undefined }
}
