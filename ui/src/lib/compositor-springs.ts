/**
 * Springs that do not stumble. Motion hands a spring to the browser as the points of a `linear(…)` easing, and WebKit
 * keeps a movement with such an easing on the page's own thread: while the page is busy drawing the screen that comes,
 * the one that leaves stands still. The same points as keyframes on a straight line go to the Mac's compositor, which
 * moves them at the display's own pace whatever the page is doing.
 *
 * Every animation of the page passes through here. One that is not a spring between two values the compositor can move
 * goes on as it came. Motion works out an interrupted movement from its own numbers, so it never notices.
 */

/** The springs Motion writes: its values at even times, and nothing else. */
const POINTS = /^linear\(([\d.,\s-]+)\)$/
/** A spring longer than this many points, four seconds, is left alone: it costs more to write out than it saves. */
const MOST_POINTS = 400
/** What the compositor moves by itself, of what the app's springs move. */
const MOVED = ['transform', 'opacity'] as const
/** Functions whose numbers go straight from one value to the other. A matrix does not, and neither does `calc()`. */
const PLAIN = /^(?:(?:translate(?:3d|[XYZ])?|scale(?:3d|[XYZ])?|rotate[XYZ]?|skew[XY]?|perspective)\([^()]*\)\s*)+$/
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi

type Value = string | number
type Given = Parameters<Element['animate']>
type Animate = (this: Element, ...given: Given) => Animation

const rounded = (value: number) => Math.round(value * 10_000) / 10_000
const numbersIn = (text: string) => (text.match(NUMBER) ?? []).map(Number)

/** The value a share of the way between two, or null when their numbers cannot be paired. */
function between(from: Value, to: Value): ((share: number) => string) | null {
  const [start, end] = [String(from), String(to)]
  if (start === end || start.replace(NUMBER, '#') !== end.replace(NUMBER, '#')) return null
  const [starts, ends] = [numbersIn(start), numbersIn(end)]
  return (share) => {
    let at = -1
    return start.replace(NUMBER, () => String(rounded(starts[++at]! + (ends[at]! - starts[at]!) * share)))
  }
}

/** The same movement for the compositor, or null when it is not a spring between two values it can move. */
export function onCompositor(keyframes: Given[0], options: Given[1]): Given | null {
  if (!keyframes || Array.isArray(keyframes) || typeof options !== 'object' || typeof options.easing !== 'string') return null
  const points = POINTS.exec(options.easing)?.[1]?.split(',').map(Number)
  if (!points || points.length < 2 || points.length > MOST_POINTS || points.some(Number.isNaN)) return null

  const [name, ...others] = Object.keys(keyframes)
  if (others.length || !MOVED.some((moved) => moved === name)) return null
  const values = (keyframes as Record<string, unknown>)[name!]
  if (!Array.isArray(values) || values.length !== 2) return null
  const [from, to] = values as [Value, Value]
  if (name === 'transform' && !(PLAIN.test(String(from)) && PLAIN.test(String(to)))) return null

  const at = between(from, to)
  if (!at) return null
  const written: PropertyIndexedKeyframes = { [name!]: points.map(at) }
  return [written, { ...options, easing: 'linear' }]
}

/** The page's own `animate`, kept on the one that stands before it, so a second copy of this module adds nothing. */
const OWN = Symbol.for('hobkin.own-animate')

/** Sends every animation of the page through `onCompositor`. Returns what puts the page's own `animate` back. */
export function compositorSprings(elements: { animate: Animate }): () => void {
  const own = elements.animate as Animate & { [OWN]?: Animate }
  if (own[OWN]) return () => {}
  const through: Animate = function (...given) {
    return own.apply(this, onCompositor(...given) ?? given)
  }
  elements.animate = Object.assign(through, { [OWN]: own })
  return () => {
    elements.animate = own
  }
}
