/**
 * How much of a reply being written is shown: its finished lines, and the line still being written up to its last
 * whole word, so its first words show as soon as they arrive. What would draw as something else once more arrives
 * waits for what settles it. What shows is always the start of what arrived, and once the reply ends all of it
 * shows. Pure, so the rule is tested without a window.
 */

/** A line that opens or closes a code block: three or more backticks or tildes. */
const FENCE = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}(?![^\n]*`)|~{3,})/

/** When this many pieces wait, more than one shows at a time, so a fast reply is never left far behind. */
const BEHIND = 4

/** What begins a line before its words: indentation, quote marks, list and task markers, and a heading's hashes. */
const MARKERS = /^(?:\s*(?:>|[-*+](?=\s)|\d{1,9}[.)](?=\s)|#{1,6}(?=\s)|\[[ xX]\](?=\s)))*\s*/

const SPACE = /\s/
const PUNCTUATION = /[\p{P}\p{S}]/u

/** What hobkin draws as a card, not as code: its words are data, and drawn half-written they would be a broken card. */
const CARD_FENCE = /^\s*hobkin-(?:pet|files|project)(?:\s|$)/

/** Quote marks and indentation before a line's own text, as a code block in a quote has them. */
const QUOTED = /^[ \t]*(?:>[ \t]*)*/

/** Whether the line that opens a code block, as `FENCE` matched it, opens one that becomes a card. */
const opensCard = (line: string, opening: RegExpExecArray) => CARD_FENCE.test(line.slice(opening[0].length))

const closes = (line: string, fence: string) => {
  const body = line.replace(QUOTED, '').trimEnd()
  return body.length >= fence.length && [...body].every((char) => char === fence[0])
}

/** The unfinished fence starts here; a closed fence at the tail can be drawn as one block. */
export function fenceTail(text: string, done = false): { open: number | null; closed: boolean; special: boolean } {
  if (!text.includes('```') && !text.includes('~~~')) return { open: null, closed: false, special: false }
  let fence: string | null = null
  let open: number | null = null
  let closed = false
  let special = false
  for (let start = 0; start < text.length; ) {
    const newline = text.indexOf('\n', start)
    const end = newline < 0 ? text.length : newline
    const line = text.slice(start, end)
    if (fence) {
      if ((newline >= 0 || done) && closes(line, fence)) {
        fence = null
        open = null
        closed = true
        special = false
      }
    } else if (line.trim()) {
      const opening = FENCE.exec(line)
      fence = opening?.[1] ?? null
      open = fence ? start : null
      special = !!opening && opensCard(line, opening)
      closed = false
    }
    start = end + 1
  }
  return { open, closed, special }
}

/** On a stopped reply, do not turn a never-closed special fence into an action. */
export function finishedAssistantText(text: string): string {
  if (!text.includes('hobkin-')) return text
  const tail = fenceTail(text, true)
  return tail.special && tail.open !== null ? text.slice(0, tail.open) : text
}

/** The length of `words` up to the end of its last whole word, the last one with a space after it. Null with none. */
const wordEnd = (words: string): number | null => /^([\s\S]*\S)\s/.exec(words)?.[1]!.length ?? null

/** Where the run of `size` backticks that closes a code span ends, looking from `from`. Null while it is still open. */
function codeEnd(words: string, from: number, size: number): number | null {
  for (let at = from; at < words.length; ) {
    if (words[at] !== '`') {
      at += 1
      continue
    }
    let run = 1
    while (words[at + run] === '`') run += 1
    if (run === size) return at + run
    at += run
  }
  return null
}

/**
 * Where the first emphasis, code span or link still open in a line's words begins, or null when each one closed.
 * Shown open, it would draw as its marks and then change once it closes. Emphasis opens and closes by CommonMark's
 * flanking rules, so `2 * 3` and `snake_case` open nothing, and a single tilde, as in `~5 minutes`, is plain text.
 */
function openAt(words: string): number | null {
  if (!/[`*_~\[]/.test(words)) return null
  const open: { mark: string; at: number }[] = []
  for (let at = 0; at < words.length; ) {
    const char = words[at]!
    let size = 1
    while (words[at + size] === char) size += 1
    if (char === '\\') {
      at += 2
    } else if (char === '`') {
      const end = codeEnd(words, at + size, size)
      if (end === null) return open[0]?.at ?? at
      at = end
    } else if (char === '*' || char === '_' || (char === '~' && size === 2)) {
      // What is past the words is a space: they end at a whole word.
      const before = words[at - 1] ?? ' '
      const after = words[at + size] ?? ' '
      const left = !SPACE.test(after) && (!PUNCTUATION.test(after) || SPACE.test(before) || PUNCTUATION.test(before))
      const right = !SPACE.test(before) && (!PUNCTUATION.test(before) || SPACE.test(after) || PUNCTUATION.test(after))
      const opens = char === '_' ? left && (!right || PUNCTUATION.test(before)) : left
      const shuts = char === '_' ? right && (!left || PUNCTUATION.test(after)) : right
      const mark = char.repeat(size)
      const match = shuts ? open.findLastIndex((item) => item.mark === mark) : -1
      if (match !== -1) open.length = match
      else if (opens) open.push({ mark, at })
      at += size
    } else if (char === '[' || (char === '!' && words[at + 1] === '[')) {
      open.push({ mark: '[', at })
      at += char === '!' ? 2 : 1
    } else if (char === ']') {
      const match = open.findLastIndex((item) => item.mark === '[')
      if (match !== -1 && words[at + 1] === '(') {
        // A link: it is open until its address closes, and what opened inside its words ends with it.
        const end = words.indexOf(')', at + 2)
        if (end === -1) return open[0]!.at
        open.length = match
        at = end + 1
      } else {
        // Brackets with no address after them are only text.
        if (match !== -1) open.splice(match, 1)
        at += 1
      }
    } else {
      at += size
    }
  }
  return open[0]?.at ?? null
}

/**
 * How much of the line still being written may show: up to its last whole word. Inside a code block that is all, but
 * a block that becomes a card waits for its closing fence. Elsewhere a code block's opening and a table's lines wait
 * for the whole line, a heading, list item or quote waits for its first word, and emphasis, code or a link still open
 * holds back the rest of the line from where it opens. Null when nothing of the line may show yet.
 */
function lineEnd(line: string, fence: string | null, card: boolean): number | null {
  if (fence) {
    if (card) return null
    // A quote's marks alone are no word of the code.
    const from = QUOTED.exec(line)![0].length
    const end = wordEnd(line.slice(from))
    return end === null ? null : from + end
  }
  if (FENCE.test(line) || line.includes('|')) return null
  const from = MARKERS.exec(line)![0].length
  const words = line.slice(from)
  const end = wordEnd(words)
  if (end === null) return null
  const open = openAt(words.slice(0, end))
  const safe = open === null ? end : wordEnd(words.slice(0, open))
  return safe === null ? null : from + safe
}

/**
 * The places the shown text may end, in order: after each finished line, except a line that would draw
 * differently once the next one arrives, and last inside the line still being written (`lineEnd`). A blank line,
 * the opening of a code block and a table's header row each wait and show with what comes after them. A block that
 * becomes a card (`CARD_FENCE`) shows only whole, with its closing fence.
 */
function revealPoints(text: string): number[] {
  const points: number[] = []
  let fence: string | null = null
  let card = false
  let previous = ''
  let start = 0
  for (let end = text.indexOf('\n'); end >= 0; start = end + 1, end = text.indexOf('\n', start)) {
    const line = text.slice(start, end)
    let waits: boolean
    if (fence) {
      const closing = closes(line, fence)
      waits = card && !closing
      if (closing) fence = null
    } else {
      const opening = FENCE.exec(line)
      fence = opening?.[1] ?? null
      card = !!opening && opensCard(line, opening)
      // Without its divider, a table's header is a paragraph with bars in it.
      waits = fence !== null || !line.trim() || (line.includes('|') && !previous.includes('|'))
    }
    if (!waits) points.push(end + 1)
    previous = line
  }
  const tail = start < text.length ? lineEnd(text.slice(start), fence, card) : null
  if (tail !== null) points.push(start + tail)
  return points
}

/** A line that starts a list item, which a blank line does not end when the list above carries on with it. */
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/

/**
 * Raw HTML that runs on across blank lines until its own end (CommonMark's HTML blocks 1 to 5), with what ends it: a
 * script, pre, style or textarea, a comment, a processing instruction, a declaration, a CDATA section.
 */
const HTML_BLOCKS: readonly (readonly [opens: RegExp, ends: RegExp])[] = [
  [/^[ \t>]*<(?:script|pre|style|textarea)(?=[\s>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^[ \t>]*<!--/, /-->/],
  [/^[ \t>]*<\?/, /\?>/],
  [/^[ \t>]*<![A-Za-z]/, />/],
  [/^[ \t>]*<!\[CDATA\[/, /\]\]>/],
]

/** What ends the raw HTML a line opens and does not close itself, or null. */
function htmlOpened(line: string): RegExp | null {
  if (!line.includes('<')) return null
  for (const [opens, ends] of HTML_BLOCKS) {
    const opened = opens.exec(line)
    if (opened) return ends.test(line.slice(opened[0].length)) ? null : ends
  }
  return null
}

/** A line that defines a link's reference or a footnote, at the margin, indented, or in a quote. It captures its label. */
const DEFINITION = /^[ \t>]*\[((?:[^\]\\\n]|\\.)+)\]:/

/** A definition found in Markdown: where its line starts, its label, and the line as it reads at the margin. */
export interface Definition {
  at: number
  label: string
  line: string
}

/** Where the blocks of Markdown start, and the definitions that reach across them. */
export interface BlockScan {
  starts: number[]
  definitions: Definition[]
}

/**
 * Where Markdown splits into blocks that parse alone as they parse together, so the blocks of a reply that is still
 * growing are not parsed again: at a blank line outside a code block or raw HTML, before a line at the margin that does
 * not carry on the list above it. The first start is 0. A link's definition reaches across blocks, so the definitions
 * are found too: after a blank line or another definition, outside code and raw HTML.
 */
export function blockScan(text: string): BlockScan {
  const starts = [0]
  const definitions: Definition[] = []
  let fence: string | null = null
  let fenceAtMargin = false
  let html: RegExp | null = null
  let blank = true
  let defined = false
  let listAbove = false
  for (let start = 0; start < text.length; ) {
    const end = text.indexOf('\n', start)
    const stop = end < 0 ? text.length : end
    const line = text.slice(start, stop)
    if (fence) {
      if (closes(line, fence)) {
        fence = null
        if (fenceAtMargin) blank = true
      }
    } else if (html) {
      if (html.test(line)) html = null
    } else if (!line.trim()) {
      blank = true
      defined = false
    } else {
      const atMargin = !/^\s/.test(line)
      const opening = FENCE.exec(line)
      fenceAtMargin = !!opening && /^(`{3,}|~{3,})/.test(line)
      if ((blank || fenceAtMargin) && atMargin && start > 0 && !(listAbove && LIST_ITEM.test(line))) starts.push(start)
      // Indented four or more under no list, it is code.
      const code = /^(?: {4}|\t)/.test(line) && !listAbove
      const definition: RegExpExecArray | null = (blank || defined) && !code ? DEFINITION.exec(line) : null
      if (definition) definitions.push({ at: start, label: definition[1]!, line: line.replace(/^[ \t>]*/, '') })
      defined = definition !== null
      blank = false
      if (atMargin) listAbove = LIST_ITEM.test(line)
      fence = opening?.[1] ?? null
      html = fence ? null : htmlOpened(line)
    }
    start = stop + 1
  }
  return { starts, definitions }
}

/** Everything of an in-progress reply that is already safe to show at once, with no half-word or unclosed Markdown. */
export function revealedNow(text: string): string {
  const end = revealPoints(text).at(-1)
  return end === undefined ? '' : text.slice(0, end)
}

/**
 * What to show next of a reply, given what is shown now. `done`: the reply ended, or failed, and all of it shows.
 * Otherwise the next piece shows, or a few when many wait. Text the model rewrote goes back to the last place
 * both versions agree on.
 */
export function nextReveal(text: string, shown: string, done: boolean): string {
  if (done) return finishedAssistantText(text)
  const points = revealPoints(text)
  let from = shown.length
  if (!text.startsWith(shown)) {
    let same = 0
    while (text[same] === shown[same]) same += 1
    from = points.findLast((point) => point <= same) ?? 0
  }
  const ahead = points.filter((point) => point > from)
  return text.slice(0, ahead.length ? ahead[Math.ceil(ahead.length / BEHIND) - 1] : from)
}
