import { canvasUrl, MAIN_CANVAS } from '#shared/protocol/canvas.ts'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import type { QuoteTarget } from '@/features/selection/quotes.ts'
import type { SelectionBox } from './live-frame.ts'

/**
 * Comments on a canvas (_specs/097-canvas-selection-comments). Words selected in a drawing or a page on a hobkin's
 * canvas go to the message box of the hobkin whose canvas it is, the one that drew it or showed the page, with a line
 * that says where they were picked. Pure, so the rules are tested without a window.
 */

/** A session's canvas owner, `session-<name>` (`hobkin/src/cli/canvas-owner.mjs`), names the session run `session:<name>`. */
const SESSION_OWNER = 'session-'

/**
 * The box a comment on `owner`'s canvas goes to: the main conversation's for the main canvas, a durable hobkin's own
 * talk box for its canvas, and a session's talk box on its page for a session's canvas.
 */
export function quoteTargetOf(owner: string): QuoteTarget {
  if (owner === MAIN_CANVAS) return 'main'
  if (owner.startsWith(SESSION_OWNER)) return `session:${owner.slice(SESSION_OWNER.length)}`
  return hobkinAgentId(owner)
}

/** The most of a drawing's title, and of a page's address, said in where words were picked. */
const LONGEST_TITLE = 80
const LONGEST_ADDRESS = 300

const cut = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most).trimEnd()}…` : text)

/** A page's address as said to the hobkin, or null when it is not one the canvas shows. */
function pageAddress(address: string | null | undefined): string | null {
  if (!address) return null
  try {
    return cut(canvasUrl(address).href, LONGEST_ADDRESS)
  } catch {
    return null
  }
}

/** Where words were picked on a canvas, said for the hobkin: a drawing by its title, a page by the address it is on. */
export function canvasSource(kind: 'drawing' | 'page', title: string | null, address: string | null): string {
  if (kind === 'page') {
    const page = pageAddress(address)
    return page ? `On the canvas page ${page}` : 'On the canvas page'
  }
  const name = title?.replace(/\s+/g, ' ').trim()
  return name ? `On the canvas drawing “${cut(name, LONGEST_TITLE)}”` : 'On the canvas drawing'
}

/**
 * Where words selected in a drawing sit in the window: the frame's place plus their box in its viewport. Null when they
 * are out of the frame's view, where the menu goes as it does for words scrolled out of the window.
 */
export function placeInWindow(frame: { top: number; left: number; width: number; height: number }, box: SelectionBox): SelectionBox | null {
  if (box.bottom <= 0 || box.top >= frame.height || box.right <= 0 || box.left >= frame.width) return null
  return { top: frame.top + box.top, bottom: frame.top + box.bottom, left: frame.left + box.left, right: frame.left + box.right }
}
