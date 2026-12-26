/**
 * The life of a theme's scene (084-theme-styles), apart from the page so it can be tested and proven alone
 * (`_specs/tla/theme/ThemeScene.tla`, the same names). A scene is a page of the host's with the theme's code running in
 * it. It opens, is given the code, draws a first picture, then moves while somebody can see it. Code that hangs answers
 * no more, and its page is taken away; the window never waits for it.
 */

/** How often the window looks after a scene. */
export const TICK_MS = 4000
/** How many looks a page has until its first picture: 12 seconds. */
export const STARTING_LOOKS = 3
/** How many questions in a row a moving scene may leave without an answer. */
export const UNANSWERED = 2
/** How often a scene the Mac's graphics dropped is started again. */
export const RESTARTS = 3

export type ScenePhase = 'closed' | 'opening' | 'starting' | 'running' | 'stopped'

export interface SceneLife {
  phase: ScenePhase
  /** Somebody can see it, and movement is not Still. */
  moving: boolean
  /** Looks without a sign of life. */
  missed: number
  restarts: number
  /** Why it stopped, in words, and whether that was only that the page could not be reached. */
  why: string | null
  unreachable: boolean
}

export type SceneEvent =
  | { type: 'open' }
  | { type: 'ready' }
  | { type: 'picture' }
  | { type: 'answer' }
  | { type: 'failed'; words: string }
  | { type: 'lost' }
  | { type: 'look' }
  | { type: 'moving'; moving: boolean }
  /** The host is there again after a break. */
  | { type: 'host' }
  | { type: 'close' }

/** What the window does about it, in order. */
export type SceneEffect = 'add page' | 'remove page' | 'start' | 'move' | 'hold' | 'ask' | 'show' | 'report'

export const CLOSED: SceneLife = { phase: 'closed', moving: true, missed: 0, restarts: 0, why: null, unreachable: false }

const alive = (phase: ScenePhase) => phase === 'opening' || phase === 'starting' || phase === 'running'

type Next = [SceneLife, SceneEffect[]]
const stay = (life: SceneLife): Next => [life, []]
const stop = (life: SceneLife, why: string, unreachable = false): Next => [{ ...life, phase: 'stopped', missed: 0, why, unreachable }, ['remove page', 'report']]
const open = (life: SceneLife): Next => [{ ...life, phase: 'opening', missed: 0, restarts: 0, why: null, unreachable: false }, ['add page']]

/** What becomes of a scene after an event, and what the window does. An event its phase does not know changes nothing. */
export function sceneNext(life: SceneLife, event: SceneEvent): Next {
  switch (event.type) {
    case 'open':
      return alive(life.phase) ? stay(life) : open(life)
    case 'ready':
      return life.phase === 'opening' ? [{ ...life, phase: 'starting', missed: 0 }, ['start']] : stay(life)
    case 'picture':
      return life.phase === 'starting' ? [{ ...life, phase: 'running', missed: 0 }, ['show', 'report']] : stay(life)
    case 'answer':
      return life.phase === 'running' ? stay({ ...life, missed: 0 }) : stay(life)
    case 'failed':
      return life.phase === 'starting' || life.phase === 'running' ? stop(life, event.words) : stay(life)
    case 'lost':
      if (life.phase !== 'starting' && life.phase !== 'running') return stay(life)
      if (life.restarts >= RESTARTS) return stop(life, `The Mac's graphics dropped it ${RESTARTS + 1} times.`)
      return [{ ...life, phase: 'opening', missed: 0, restarts: life.restarts + 1 }, ['remove page', 'add page']]
    case 'look':
      return look(life)
    case 'moving':
      if (life.moving === event.moving) return stay(life)
      return [{ ...life, moving: event.moving, missed: life.phase === 'running' ? 0 : life.missed }, life.phase === 'running' ? [event.moving ? 'move' : 'hold'] : []]
    case 'host':
      return life.phase === 'stopped' && life.unreachable ? open(life) : stay(life)
    case 'close':
      return [{ ...life, phase: 'closed', missed: 0, restarts: 0, why: null, unreachable: false }, alive(life.phase) ? ['remove page'] : []]
  }
}

function look(life: SceneLife): Next {
  if (life.phase === 'opening' || life.phase === 'starting') {
    if (life.missed < STARTING_LOOKS) return stay({ ...life, missed: life.missed + 1 })
    const opening = life.phase === 'opening'
    return stop(life, opening ? 'Its page did not open.' : `It drew nothing in ${(STARTING_LOOKS * TICK_MS) / 1000} seconds.`, opening)
  }
  // One that holds is not asked: it has nothing to do, and may be behind a window nobody sees.
  if (life.phase !== 'running' || !life.moving) return stay(life)
  if (life.missed < UNANSWERED) return [{ ...life, missed: life.missed + 1 }, ['ask']]
  return stop(life, 'It stopped answering, as code in an endless loop does.')
}
