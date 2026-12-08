import type { Gloss } from '#shared/protocol/replies.ts'

/**
 * An integration's glosses placed in a reply's Markdown tree (_specs/093-reply-glosses). Each gloss's words, found in
 * one run of plain text, become a `gloss` element that draws what the integration shows instead. Code, links, pictures
 * and raw HTML keep their words, so a path, a command or an address never changes. Glosses are placed in reading
 * order: each at the first place after the one before where its words stand whole, or else anywhere free. One whose
 * words are not found is left out, and the reply shows as written there.
 *
 * This file has no JSX so the tests can render it with Node alone.
 */

interface Node {
  type: string
  value?: string
  children?: Node[]
  data?: unknown
}

/** What a gloss never reaches into: what the reply means literally. */
const LEAVE_ALONE = new Set(['code', 'inlineCode', 'html', 'link', 'linkReference', 'image', 'imageReference', 'definition', 'footnoteDefinition', 'footnoteReference', 'math', 'inlineMath', 'yaml'])

/** A letter or a digit: what makes words in a run one word. */
const WORDISH = /[\p{L}\p{N}]/u

/** One run of plain text and where it is. */
interface Run {
  node: Node
  parent: Node
}

/** Where a gloss goes: its run, where it starts and ends there, and which gloss it is. */
interface Place {
  run: number
  from: number
  to: number
  gloss: number
}

function runsOf(tree: Node): Run[] {
  const runs: Run[] = []
  const walk = (parent: Node) => {
    for (const child of parent.children ?? []) {
      if (LEAVE_ALONE.has(child.type)) continue
      if (child.type === 'text' && child.value) runs.push({ node: child, parent })
      else if (child.children) walk(child)
    }
  }
  walk(tree)
  return runs
}

/** Where `words` stand whole in `text`, from `start`, or -1: not inside a longer word on either side. */
export function wholeAt(text: string, words: string, start: number): number {
  for (let at = text.indexOf(words, start); at !== -1; at = text.indexOf(words, at + 1)) {
    const before = text[at - 1]
    const after = text[at + words.length]
    const startsWord = WORDISH.test(words[0] ?? '')
    const endsWord = WORDISH.test(words.at(-1) ?? '')
    if ((!startsWord || !before || !WORDISH.test(before)) && (!endsWord || !after || !WORDISH.test(after))) return at
  }
  return -1
}

/** Where each gloss goes, in reading order, none over another. */
function placesOf(runs: readonly Run[], glosses: readonly Gloss[]): Place[] {
  const places: Place[] = []
  const free = (run: number, from: number, to: number) => !places.some((place) => place.run === run && from < place.to && place.from < to)
  const find = (gloss: number, fromRun: number, fromAt: number, toRun: number): Place | null => {
    const words = glosses[gloss]!.text
    for (let run = fromRun; run < toRun; run++) {
      const text = runs[run]!.node.value!
      for (let at = wholeAt(text, words, run === fromRun ? fromAt : 0); at !== -1; at = wholeAt(text, words, at + 1)) {
        if (free(run, at, at + words.length)) return { run, from: at, to: at + words.length, gloss }
      }
    }
    return null
  }
  let cursor = { run: 0, at: 0 }
  glosses.forEach((_, gloss) => {
    const place = find(gloss, cursor.run, cursor.at, runs.length) ?? find(gloss, 0, 0, runs.length)
    if (!place) return
    places.push(place)
    if (place.run > cursor.run || (place.run === cursor.run && place.to > cursor.at)) cursor = { run: place.run, at: place.to }
  })
  return places
}

/**
 * A gloss as a node the Markdown renderer draws with the window's `gloss` component, which reads its index. A fix keeps
 * the user's own words, to be marked; a gloss draws its shown words.
 */
const glossNode = (gloss: Gloss, index: number): Node => ({
  type: 'gloss',
  children: [{ type: 'text', value: gloss.kind === 'fix' ? gloss.text : gloss.shown }],
  data: { hName: 'gloss', hProperties: { dataGloss: String(index) } },
})

/** Places the glosses in a Markdown tree, in place. Answers how many were placed. */
export function placeGlosses(tree: Node, glosses: readonly Gloss[]): number {
  if (!glosses.length) return 0
  const runs = runsOf(tree)
  const places = placesOf(runs, glosses)
  const byRun = new Map<number, Place[]>()
  for (const place of places) byRun.set(place.run, [...(byRun.get(place.run) ?? []), place])
  const replaced = new Map<Node, Node[]>()
  for (const [run, here] of byRun) {
    const text = runs[run]!.node.value!
    const pieces: Node[] = []
    let at = 0
    for (const place of here.sort((left, right) => left.from - right.from)) {
      if (place.from > at) pieces.push({ type: 'text', value: text.slice(at, place.from) })
      pieces.push(glossNode(glosses[place.gloss]!, place.gloss))
      at = place.to
    }
    if (at < text.length) pieces.push({ type: 'text', value: text.slice(at) })
    replaced.set(runs[run]!.node, pieces)
  }
  for (const parent of new Set([...byRun.keys()].map((run) => runs[run]!.parent))) {
    parent.children = parent.children!.flatMap((child) => replaced.get(child) ?? [child])
  }
  return places.length
}

/** A remark plugin that places the glosses. It runs after the app's own, so a path already became a link. */
export const remarkGlosses = (glosses: readonly Gloss[]) => () => (tree: Node) => {
  placeGlosses(tree, glosses)
}

/** A box on the page, as `getClientRects` gives each line of a gloss's words. */
export interface Line {
  left: number
  top: number
  right: number
  bottom: number
}

/** A card anchor locked to one line of a gloss's words, so scrolling or layout shifts keep it on that line. */
export interface LockedCardAnchor {
  line: number
  offsetX: number
}

function nearestLineIndex(lines: readonly Line[], pointer: { x: number; y: number } | null): number {
  const away = (line: Line) => (pointer ? Math.max(line.top - pointer.y, pointer.y - line.bottom, 0) : 0)
  let best = 0
  let bestAway = away(lines[0]!)
  for (let index = 1; index < lines.length; index++) {
    const distance = away(lines[index]!)
    if (distance < bestAway) {
      best = index
      bestAway = distance
    }
  }
  return best
}

/**
 * Where a gloss's card opens: just above the line of its words nearest the pointer, at the pointer, so it opens where
 * the user looks and not over the middle of words that wrap. From the keyboard, over the middle of the first line.
 */
export function cardAnchor(lines: readonly Line[], pointer: { x: number; y: number } | null): { x: number; y: number; width: number; height: number } | null {
  if (!lines.length) return null
  const line = lines[nearestLineIndex(lines, pointer)]!
  const x = pointer ? Math.min(Math.max(pointer.x, line.left), line.right) : (line.left + line.right) / 2
  return { x, y: line.top, width: 0, height: line.bottom - line.top }
}

/** Captures which line and horizontal offset `cardAnchor` picks when a card opens. */
export function lockCardAnchor(lines: readonly Line[], pointer: { x: number; y: number } | null): LockedCardAnchor | null {
  if (!lines.length) return null
  const line = nearestLineIndex(lines, pointer)
  const chosen = lines[line]!
  const x = pointer ? Math.min(Math.max(pointer.x, chosen.left), chosen.right) : (chosen.left + chosen.right) / 2
  return { line, offsetX: x - chosen.left }
}

/** Resolves a locked anchor against the words' current line boxes, or falls back to `cardAnchor`. */
export function resolveCardAnchor(
  lines: readonly Line[],
  locked: LockedCardAnchor | null,
  pointer: { x: number; y: number } | null,
): { x: number; y: number; width: number; height: number } | null {
  if (locked) {
    const chosen = lines[locked.line]
    if (chosen) {
      const x = Math.min(Math.max(chosen.left + locked.offsetX, chosen.left), chosen.right)
      return { x, y: chosen.top, width: 0, height: chosen.bottom - chosen.top }
    }
  }
  return cardAnchor(lines, pointer)
}
