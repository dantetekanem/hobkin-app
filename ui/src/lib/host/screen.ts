import type { StoreApi } from 'zustand/vanilla'
import { hostStore } from './client.ts'
import { mirrorStore, type Mirror, type Pace } from './mirror.ts'
import type { HostState } from './state.ts'

/**
 * What the screen reads of the host (spec 052, A26). `hostStore` takes every socket message at once, and every listener
 * outside React (notifications, completion, the first word, the chat store) hears each one there. React reads these
 * mirrors instead: the screen's takes the host's state at most 30 times a second, whatever the display's refresh rate
 * (once per frame drew up to 180 times a second on a 180 Hz display), and the first change after a quiet spell at once.
 * The lists of agents take the screen's at most five times a second. A hidden page takes nothing, and takes the latest
 * the moment it shows. A hot update keeps the pair made before it, so a new pace takes hold when the window reloads.
 */

/** How often a list of agents takes new words and steps: five times a second. */
export const LIST_EVERY_MS = 200
/** How often the screen takes the host's state while active: 30 times a second. */
export const SCREEN_EVERY_MS = 33
/** How often the screen takes the host's state while resting (`data-resting`): five times a second. */
export const RESTING_SCREEN_EVERY_MS = 200

/** The screen's mirror (`frame`, the name an older copy of this file kept it under) and the lists' mirror of it. */
interface Screen<State = HostState> {
  frame: Mirror<State>
  list: Mirror<State>
}

/** The screen's mirror of `source` and the lists' mirror of the screen's, on `page`'s clock. */
export function screenMirrors<State>(source: Pick<StoreApi<State>, 'getState' | 'subscribe'>, page: Pace): Screen<State> {
  const frame = mirrorStore(source, page, () => (page.resting?.() ? RESTING_SCREEN_EVERY_MS : SCREEN_EVERY_MS))
  const list = mirrorStore(frame.store, page, LIST_EVERY_MS)
  return { frame, list }
}

function mirrors(): Screen | null {
  // Without frames (node, the tests) React reads the host store itself, one draw per message as before.
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return null
  const isResting = () => typeof document !== 'undefined' && document.documentElement?.hasAttribute?.('data-resting') === true
  const page: Pace = {
    frame: (then) => void window.requestAnimationFrame(() => then()),
    timer: (then, ms) => void setTimeout(then, ms),
    now: () => Date.now(),
    hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    resting: isResting,
  }
  const { frame, list } = screenMirrors(hostStore, page)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      frame.show()
      list.show()
    })
    if (typeof MutationObserver === 'function' && document.documentElement) {
      let wasResting = isResting()
      new MutationObserver(() => {
        const nowResting = isResting()
        if (wasResting && !nowResting) {
          frame.show()
          list.show()
        }
        wasResting = nowResting
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-resting'] })
    }
  }
  return { frame, list }
}

// The mirrors live on globalThis, so a hot update that runs this file again keeps the running pair and its page
// listener instead of making a second pair. The window keeps the mirror code it made them with until it reloads.
const holder = globalThis as { __hobkinScreen?: Screen | null }
if (holder.__hobkinScreen === undefined) holder.__hobkinScreen = mirrors()
const kept = holder.__hobkinScreen

/** The host's state as the screen draws it: once per animation frame. */
export const screenStore: StoreApi<HostState> = kept?.frame.store ?? hostStore

/** The host's state as a list of agents draws it: at most once every `LIST_EVERY_MS`. */
export const listStore: StoreApi<HostState> = kept?.list.store ?? hostStore
