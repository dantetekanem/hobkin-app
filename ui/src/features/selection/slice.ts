import { screens } from '@/app/screens.ts'
import type { QuoteTarget } from './quotes.ts'

/**
 * The text the user selected in the window, as the selection menu reads it (_specs/094-selection-comments): its words,
 * the box they sit in, the message box a comment on them goes to, and where they were picked.
 */

export interface Slice {
  text: string
  target: QuoteTarget
  from: string | null
  /** Where the selection is on screen, in the window's coordinates. */
  box: { top: number; bottom: number; left: number; right: number }
}

/** Where the menu never opens: words being typed, and anything that asks not to. */
const NOT_HERE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-no-selection-menu]'

/**
 * The talk box a comment on `element` goes to: the one of the agent page the words are on, found from the words up to
 * their page, so with agents side by side each takes its own. `main` anywhere else, and on a page whose box takes no
 * quotes.
 */
export function targetOf(element: Element): QuoteTarget {
  const page = element.closest('[data-canvas-screen]')
  if (!page) return 'main'
  for (let at: Element | null = element; at; at = at.parentElement) {
    const box = at.querySelector<HTMLElement>('[data-quote-box]')
    if (box?.dataset.quoteBox) return box.dataset.quoteBox
    if (at === page) break
  }
  return 'main'
}

/** Where the words were picked, said for the agent, or null when they are in the conversation they go to. */
export function sourceOf(element: Element, target: QuoteTarget): string | null {
  const marked = element.closest<HTMLElement>('[data-quote-source]')?.dataset.quoteSource
  if (marked) return marked
  if (element.closest('[data-chat-side]')) return target === 'main' ? null : "From hobkin's main conversation"
  const key = element.closest<HTMLElement>('[data-canvas-screen]')?.dataset.canvasScreen
  if (!key) return null
  if (key.startsWith('agent:')) return target === 'main' ? "From an agent's page" : null
  const label = screens().find((screen) => screen.id === key.split(':')[0])?.label
  return label ? `On the ${label} screen` : null
}

/** What is selected that the menu can act on, or null: nothing, only space, words being typed, or the menu's own. */
export function selectedSlice(menu: Element | null): Slice | null {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const active = document.activeElement
  if (active instanceof HTMLElement && active.matches(NOT_HERE)) return null
  const text = selection.toString()
  if (!text.trim()) return null
  const range = selection.getRangeAt(0)
  const within = range.commonAncestorContainer
  const element = within instanceof Element ? within : within.parentElement
  if (!element || element.closest(NOT_HERE) || menu?.contains(element)) return null
  const rect = range.getBoundingClientRect()
  if (!rect.width && !rect.height) return null
  const target = targetOf(element)
  return { text, target, from: sourceOf(element, target), box: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } }
}
