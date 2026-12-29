import { useRef, type ComponentPropsWithoutRef, type CSSProperties } from 'react'
import { browserConversation, CONVERSATION_WIDTH, DIVIDER_WIDTH, gridCanvasBounds, useView, type BrowserSide } from './view-store.ts'

const KEY_STEP = 16
const CANVAS_KEY_STEP = 24

/** Only a press on a resize handle owns the gesture; ordinary drags in the panes still select text. */
export function ResizeHandle({ onPointerDown, onPointerMove, onPointerUp, onLostPointerCapture, ...props }: ComponentPropsWithoutRef<'div'>) {
  return (
    <div
      {...props}
      role="separator"
      tabIndex={0}
      data-pane-divider=""
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        const handle = event.currentTarget
        handle.focus({ preventScroll: true })
        handle.ownerDocument.getSelection()?.removeAllRanges()
        handle.setPointerCapture(event.pointerId)
        onPointerDown?.(event)
      }}
      onGotPointerCapture={(event) => { event.currentTarget.dataset.resizing = '' }}
      onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) onPointerMove?.(event) }}
      onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) onPointerUp?.(event) }}
      onLostPointerCapture={(event) => {
        delete event.currentTarget.dataset.resizing
        onLostPointerCapture?.(event)
      }}
    />
  )
}

/** The gap between the chat and the canvas. Drag it, or focus it and use the arrow keys, to resize the conversation. */
export function Divider({ style, browser }: { style: CSSProperties; browser?: { side: BrowserSide; total: number; width: number } }) {
  const saved = useView((view) => view.conversationWidth)
  const width = browser?.width ?? saved
  const bounds = browser ? browserConversation(browser.total, width) : CONVERSATION_WIDTH
  const resize = (next: number | null) => {
    const view = useView.getState()
    if (!browser) return view.resizeConversation(next ?? CONVERSATION_WIDTH.initial)
    const chat = next === null ? null : Math.min(bounds.max, Math.max(bounds.min, next))
    view.resizeBrowser(browser.side, chat === null ? null : browser.total - DIVIDER_WIDTH - chat)
  }
  const drag = useRef<{ startX: number; startWidth: number } | null>(null)

  return (
    <ResizeHandle
      style={style}
      aria-orientation="vertical"
      aria-label="Resize the conversation"
      data-layout-conversation-divider=""
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={width}
      className="group absolute inset-y-0 z-20 w-2.5 touch-none outline-none"
      onPointerDown={(event) => {
        drag.current = { startX: event.clientX, startWidth: width }
      }}
      onPointerMove={(event) => {
        if (drag.current) resize(drag.current.startWidth + event.clientX - drag.current.startX)
      }}
      onPointerUp={() => (drag.current = null)}
      onLostPointerCapture={() => (drag.current = null)}
      onDoubleClick={() => resize(null)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') resize(width - KEY_STEP)
        else if (event.key === 'ArrowRight') resize(width + KEY_STEP)
        else if (event.key === 'Home') resize(bounds.min)
        else if (event.key === 'End') resize(bounds.max)
        else return
        event.preventDefault()
      }}
    >
      {/* No line at rest: the chat and the floating canvas need none between them. A grip shows on hover and focus. */}
      <span className="absolute top-1/2 left-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-border-strong opacity-0 transition-opacity duration-[160ms] ease-[ease] group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100" />
    </ResizeHandle>
  )
}

/**
 * The seam between a multi-column agent grid and the split canvas on its right (e.g. 2 verticals + canvas = 3 screens).
 * Dragging left widens the canvas, dragging right widens the agents; double-clicking shares the window evenly again.
 */
export function GridCanvasDivider({ columns, canvasWidth, availableWidth, browser }: { columns: number; canvasWidth: number; availableWidth: number; browser: boolean }) {
  const resize = useView((view) => view.resizeGridCanvas)
  const drag = useRef<{ startX: number; startCanvas: number; windowWidth: number } | null>(null)
  const bounds = gridCanvasBounds(availableWidth, columns, browser)

  const setPx = (nextCanvas: number, total: number) => {
    if (total <= 0) return
    const { min, max } = gridCanvasBounds(total, columns, browser)
    const clamped = Math.min(max, Math.max(min, nextCanvas))
    resize(clamped / total)
  }

  return (
    <ResizeHandle
      style={{ right: canvasWidth }}
      aria-orientation="vertical"
      aria-label="Resize the canvas beside the agents"
      data-grid-canvas-divider=""
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={canvasWidth}
      className="group absolute inset-y-0 z-20 w-2.5 touch-none outline-none"
      onPointerDown={(event) => {
        drag.current = { startX: event.clientX, startCanvas: canvasWidth, windowWidth: availableWidth }
      }}
      onPointerMove={(event) => {
        const held = drag.current
        if (!held) return
        setPx(held.startCanvas - (event.clientX - held.startX), held.windowWidth)
      }}
      onPointerUp={() => (drag.current = null)}
      onLostPointerCapture={() => (drag.current = null)}
      onDoubleClick={() => resize(null)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') setPx(canvasWidth + CANVAS_KEY_STEP, availableWidth)
        else if (event.key === 'ArrowRight') setPx(canvasWidth - CANVAS_KEY_STEP, availableWidth)
        else if (event.key === 'Home') setPx(bounds.max, availableWidth)
        else if (event.key === 'End') setPx(bounds.min, availableWidth)
        else return
        event.preventDefault()
      }}
    >
      <span className="absolute top-1/2 left-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-border-strong opacity-0 transition-opacity duration-[160ms] ease-[ease] group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100" />
    </ResizeHandle>
  )
}
