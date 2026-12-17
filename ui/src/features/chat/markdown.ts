import { createElement, Fragment, memo, type ReactElement } from 'react'
import type { Element, Root } from 'hast'
import ReactMarkdown, { defaultUrlTransform, type Components, type Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { reviewOfLink } from '#shared/review/ids.ts'
import { useView } from '../../app/view-store.ts'
import { foldRanges } from '../reports/folds.ts'
import { remarkFolds } from './remark-folds.ts'
import { CARD_ROW, LinkCard, cardName, onlyWebPictures, rehypeCardLines } from '../viewer/link-card.ts'
import { localPathOf, remarkFilePaths } from '../viewer/paths.ts'
import { ShownFile } from '../viewer/shown-file.ts'
import { keepSlackLinks } from '../viewer/slack-links.ts'
import { AgentReply, Fence } from './CopyBlock.ts'
import { drawnOnce } from './markdown-kept.ts'
import { blockScan, fenceTail, finishedAssistantText, type Definition } from './stream-buffer.ts'

/**
 * Markdown as the conversation and the prompt editor draw it. What a model writes is never markup of ours:
 * apart from native details/summary folds, raw HTML stays text. A link keeps only a safe address, and a picture is never fetched from an
 * address, because an address a message chose could tell someone the message was read. A picture of a file on
 * this Mac does draw: the host reads it, and nothing leaves the Mac (`viewer/shown-file.ts`).
 *
 * This file has no JSX so the tests can render it with Node alone.
 */

type Tag = keyof Components & keyof React.JSX.IntrinsicElements

const PARAGRAPH = 'mb-3 whitespace-pre-wrap last:mb-0'

/** Tags with no behavior of their own. Give them classes while building the tree, not on each React mount. */
const CLASSES = {
  strong: 'font-semibold',
  em: 'italic',
  code: 'rounded-md bg-surface-2 px-1 py-0.5 font-mono text-[0.87em]',
  th: 'border-b border-border-strong px-2.5 py-1.5 text-left font-semibold',
  td: 'border-b border-border px-2.5 py-1.5 align-top',
  details: 'mb-3 rounded-lg border border-border px-3 py-2 last:mb-0 [&[open]>summary]:mb-2',
  summary: 'cursor-pointer rounded-sm text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline',
  h1: 'mt-5 mb-2 text-[20px] leading-snug font-semibold first:mt-0',
  h2: 'mt-5 mb-2 text-[17px] leading-snug font-semibold first:mt-0',
  h3: 'mt-4 mb-1.5 text-[15px] leading-snug font-semibold first:mt-0',
  h4: 'mt-4 mb-1.5 text-[15px] leading-snug font-medium first:mt-0',
  ul: 'mb-3 list-disc pl-5 last:mb-0 [&_ul]:mb-0',
  ol: 'mb-3 list-decimal pl-5 last:mb-0 [&_ol]:mb-0',
  li: 'my-0.5 pl-0.5 marker:text-muted-foreground',
  blockquote: 'mb-3 border-l-2 border-border-strong pl-3 text-muted-foreground last:mb-0',
  hr: 'my-4 border-border',
} as const satisfies Partial<Record<Tag, string>>

const TABLE_WRAP = 'mb-3 overflow-x-auto last:mb-0'
// A reply's words set their numbers as text (`MessageList.tsx`). A table's still line up.
const TABLE = 'w-full border-collapse text-[14px] tabular-nums'

/** Keep the parser's own classes (tasks and code languages) first. Custom renderers handle their own tags. */
function styleTags(overrides?: Record<string, unknown>) {
  function walk(parent: Root | Element) {
    for (const node of parent.children) {
      if (node.type !== 'element') continue
      const tag = node.tagName
      if (Object.hasOwn(CLASSES, tag) && !(overrides && Object.hasOwn(overrides, tag))) {
        const { className, ...props } = node.properties
        const added = CLASSES[tag as keyof typeof CLASSES].split(' ')
        const given = Array.isArray(className) ? className : className ? [className] : []
        node.properties = { ...props, className: given.length ? [...given, ...added] : added }
      }
      walk(node)
    }
  }
  return walk
}

/** react-markdown's address rule, with a `slack://` link kept. */
const urlTransform = keepSlackLinks(defaultUrlTransform)

const LINK = 'underline decoration-border-strong underline-offset-2 transition-colors duration-[160ms] ease-[ease] hover:decoration-foreground'

const inline = {
  a: ({ node: _node, ...props }) => {
    const review = reviewOfLink(props.href)
    if (review) {
      return createElement('button', {
        type: 'button',
        className: LINK,
        title: props.title,
        'data-review-id': review,
        'data-ui-native-review': '',
        onClick: () => useView.getState().openReviewFor(review),
      }, props.children)
    }
    const file = localPathOf(props.href)
    // The shared link catcher decides how to open a local file; the anchor has no native navigation.
    if (file) return createElement('a', { ...props, href: '#', 'data-file': file, title: file, className: LINK })
    return createElement('a', {
      ...props,
      // Links open outside the app, and the page they open gets no handle on this window.
      target: '_blank',
      'data-ui-native-address': '',
      rel: 'noopener noreferrer',
      className: LINK,
    })
  },
  // A picture of a file on this Mac draws in the message, read by the host (`shown-file.ts`). One of a web page draws
  // as the card an agent kept for it with `hobkin link` (`link-card.ts`), and as its words, linked, with none: nothing
  // loads from the network until the user opens it.
  img: ({ alt, src }) => {
    const file = typeof src === 'string' ? localPathOf(src) : null
    if (file) return createElement(ShownFile, { path: file, words: alt })
    if (typeof src === 'string' && cardName(src)) return createElement(LinkCard, { href: src, words: alt })
    return createElement('a', { href: typeof src === 'string' ? src : undefined, target: '_blank', 'data-ui-native-address': '', rel: 'noopener noreferrer', className: 'underline decoration-border-strong underline-offset-2' }, alt || 'image')
  },
} satisfies Components

const components = {
  ...inline,
  // Pictures of web pages on lines of their own draw side by side, as a row of cards.
  p: ({ node, className: given, ...props }) =>
    onlyWebPictures(node)
      ? createElement('div', { className: CARD_ROW }, props.children)
      : createElement('p', { ...props, className: given ? `${given} ${PARAGRAPH}` : PARAGRAPH }),
  pre: Fence,
  // A wide table scrolls by itself and never widens the conversation.
  table: ({ node: _node, ...props }) => createElement('div', { className: TABLE_WRAP }, createElement('table', { ...props, className: TABLE })),
} satisfies Components

const corePlugins = [remarkFolds, remarkFilePaths]
const plugins = [remarkGfm, ...corePlugins]
// Tables, tasks, footnotes, strikethrough or bare links. Escapes and entities can spell a link too.
const mightUseGfm = /[|\[~:@&\\]|www\./i
const rehypePlugins = [rehypeCardLines, () => styleTags()]

/** CommonMark already handles explicit links. Ignore only complete, simple ones when looking for GFM syntax.
 * The original text still goes through Markdown, including the same URL and image handling. */
const inlineWebLink = /\[[a-z0-9][a-z0-9 .-]*\]\(https?:\/\/[a-z0-9./_-]+\)/gi
export function needsGfm(text: string): boolean {
  if (!mightUseGfm.test(text)) return false
  return !text.includes('](') || mightUseGfm.test(text.replace(inlineWebLink, ''))
}

/** Markdown text as its elements. They depend on the text alone, so a text drawn once is kept (`markdown-kept.ts`). */
function drawMarkdown(text: string): ReactElement {
  const words = plainParagraph(text)
  // Match the parser's paragraph component and key, so adding formatting keeps the first paragraph mounted.
  if (words !== null) return createElement(Fragment, null, createElement(components.p, { key: 'p-0' }, words))
  const prose = drawProse(text)
  if (prose) return prose
  const remarkPlugins = needsGfm(text) ? plugins : corePlugins
  return ReactMarkdown({ remarkPlugins, rehypePlugins, components, urlTransform, children: text })
}

// A colon is plain punctuation here: URLs and email addresses need a slash, @ or www., all excluded.
const plainLine = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ,.?!:;'’“”"()-]*$/u

/** A single line of ordinary prose, excluding ordered lists and GFM's bare www links. Any doubt goes to Markdown. */
export function plainParagraph(text: string): string | null {
  if (!plainLine.test(text) || /^\d+[.)]|www\./i.test(text)) return null
  return text.trimEnd()
}

/** Only isolated bold words, code names, relative paths with optional line numbers and explicit web links. The rest must be ordinary text, not markup. */
const isolated = /((?<!\S)(?:\*\*[\p{L}\p{N}]+(?:[ -][\p{L}\p{N}]+)*\*\*|`[\w.-]+(?:\/[\w.-]+)*(?::\d+)?`|\[[A-Za-z0-9][A-Za-z0-9 .-]*\]\(https?:\/\/[A-Za-z0-9][A-Za-z0-9./_-]*\))(?=[ ,.?!:;)]|$))/u

function proseLine(words: string) {
  if (!/^[\p{L}\p{N}*`\[]/u.test(words) || /^\d+[.)]/.test(words)) return null
  // No inline markup: pass a single text child, just as the Markdown renderer does.
  if (plainLine.test(words)) return words
  const children = []
  let bold = 0
  let code = 0
  let links = 0
  for (const [i, part] of words.split(isolated).entries()) {
    if (i % 2 === 0) {
      if (!/^[\p{L}\p{N}\p{M} ,.?!:;'’“”"()-]*$/u.test(part)) return null
      if (part) children.push(part)
    } else if (part.startsWith('[')) {
      const end = part.indexOf(']')
      const href = urlTransform(part.slice(end + 2, -1))
      if (!href) return null
      children.push(createElement(inline.a, { key: `a-${links++}`, href }, part.slice(1, end)))
    } else if (part.startsWith('`')) children.push(createElement('code', { className: CLASSES.code, key: `code-${code++}` }, part.slice(1, -1)))
    else children.push(createElement('strong', { className: CLASSES.strong, key: `strong-${bold++}` }, part.slice(2, -2)))
  }
  return children
}

const headings = ['p', 'h1', 'h2', 'h3', 'h4'] as const
const marker = /^(?:([-*+])|([1-9]\d{0,8})([.)])) /
// A complete code sample only. Metadata, app cards, nested fences and empty blocks need the parser.
const sample = /^```(?!hobkin-)([\w-]*)\n([^`\0]+\n)```$/

/** A tight list ends when its marker changes. The first number alone supplies an ordered list's start. */
function tightLists(block: string, previous: string | undefined, counts: { ul: number; ol: number }, blocks: (string | ReactElement)[]): string | null {
  let last: string | undefined
  let items: (string | ReactElement)[] = []
  let first = 1
  let index = 0
  const flush = () => {
    const tag = last === '.' || last === ')' ? 'ol' : 'ul'
    const key = `${tag}-${counts[tag]++}`
    blocks.push(createElement(tag, { ...(first === 1 ? {} : { start: first }), className: CLASSES[tag], key }, items))
  }
  for (const line of block.split('\n')) {
    const match = marker.exec(line)
    if (!match) return null
    const mark = match[1] ?? match[3]!
    if (last !== mark) {
      if (!last && previous === mark) return null // blank line inside one list
      if (last) {
        flush()
        blocks.push('\n')
      }
      last = mark
      first = Number(match[2] ?? 1)
      index = 0
      items = ['\n']
    }
    const words = proseLine(line.slice(match[0].length).trimEnd())
    if (!words) return null
    items.push(createElement('li', { className: CLASSES.li, key: `li-${index++}` }, words), '\n')
  }
  flush()
  return last ?? null
}

/** A complete grid with outer pipes, no alignment, and one non-empty prose cell per column. */
function simpleTable(block: string, key: string): ReactElement | null {
  const lines = block.split('\n')
  if (lines.length < 3 || !/^\|(?: *-{3,} *\|)+$/.test(lines[1]!)) return null
  const width = lines[1]!.split('|').length - 2
  const rows = []
  for (const [index, line] of lines.entries()) {
    if (index === 1) continue
    if (!line.startsWith('|') || !line.endsWith('|')) return null
    const fields = line.slice(1, -1).split('|')
    if (fields.length !== width) return null
    const tag = index === 0 ? 'th' : 'td'
    const cells = []
    for (const [column, field] of fields.entries()) {
      const words = proseLine(field.trim())
      if (!words) return null
      cells.push(createElement(tag, { className: CLASSES[tag], key: `${tag}-${column}` }, words))
    }
    rows.push(createElement('tr', { key: `tr-${index ? index - 2 : 0}` }, cells))
  }
  return createElement(components.table, { key },
    createElement('thead', { key: 'thead-0' }, rows[0]),
    createElement('tbody', { key: 'tbody-0' }, rows.slice(1)),
  )
}

/** Flat, blank-separated blocks only. Preserve the parser's per-tag keys, including during a live reply.
 * Any ambiguity (including a loose list, indentation, a soft break or an unfinished mark) parses the whole document. */
export function drawProse(text: string): ReactElement | null {
  if (/www\.|[^\S \n]/i.test(text)) return null
  const blocks: (string | ReactElement)[] = []
  const counts = { p: 0, h1: 0, h2: 0, h3: 0, h4: 0, ul: 0, ol: 0, pre: 0, table: 0 }
  let lastBullet: string | undefined
  for (const block of text.trimEnd().split('\n\n')) {
    if (blocks.length) blocks.push('\n')
    if (marker.test(block)) {
      const last = tightLists(block, lastBullet, counts, blocks)
      if (!last) return null
      lastBullet = last
      continue
    }
    if (block.startsWith('|')) {
      const table = simpleTable(block, `table-${counts.table++}`)
      if (!table) return null
      blocks.push(table)
    } else if (block.startsWith('```')) {
      const match = sample.exec(block)
      if (!match) return null
      const className = match[1] ? `language-${match[1]} ${CLASSES.code}` : CLASSES.code
      const code = createElement('code', { className, key: 'code-0' }, match[2])
      blocks.push(createElement(Fence, { key: `pre-${counts.pre++}` }, code))
    } else {
      if (block.includes('\n') || block.startsWith('    ') || (lastBullet && block.startsWith(' '))) return null
      const heading = /^#{1,4} /.exec(block)?.[0]
      const tag = headings[heading ? heading.length - 1 : 0]!
      const words = proseLine(heading ? block.slice(heading.length).trimEnd() : block.trim())
      if (!words) return null
      const key = `${tag}-${counts[tag]++}`
      blocks.push(tag === 'p' ? createElement(components.p, { key }, words) : createElement(tag, { className: CLASSES[tag], key }, words))
    }
    lastBullet = undefined
  }
  return createElement(Fragment, null, blocks)
}

/** Renders Markdown text: a message in the conversation, a file in the viewer, a review's words. A text drawn before is not parsed again. */
export const Markdown = memo(function Markdown({ text }: { text: string }): ReactElement {
  return drawnOnce(text, drawMarkdown)
})

/** A message's words. hobkin's replies and the user's own messages are both Markdown. */
export const MessageText = memo(function MessageText({ text, role }: { text: string; role: 'user' | 'assistant' | 'note' }): ReactElement {
  const reply = role === 'assistant'
  const words = reply ? finishedAssistantText(text) : text
  // Share the text's tree with Markdown, but always supply the role of this particular message.
  return createElement(AgentReply.Provider, { value: reply }, drawnOnce(words, drawMarkdown))
})

/**
 * A finished reply, or the user's own message, as `MessageText` draws it, with more remark plugins after the app's own
 * and more components, such as an integration's glosses (_specs/093-reply-glosses). Drawn each time and not kept: what
 * it draws depends on more than the text.
 */
export function drawReplyWith(text: string, more: { remarkPlugins: NonNullable<Options['remarkPlugins']>; components: Record<string, unknown> }, role: 'assistant' | 'user' = 'assistant'): ReactElement {
  const reply = role === 'assistant'
  return createElement(
    AgentReply.Provider,
    { value: reply },
    ReactMarkdown({ remarkPlugins: [...plugins, ...more.remarkPlugins], rehypePlugins: [rehypeCardLines, () => styleTags(more.components)], components: { ...components, ...more.components } as Components, urlTransform, children: reply ? finishedAssistantText(text) : text }),
  )
}

/** A block of Markdown that may still grow: its text and where it starts in the whole. */
export interface Block {
  key: number
  text: string
  offset: number
  /** The definitions of the rest of the text, which the block parses with and does not draw (`ownText`). */
  prefix: string
}

/** A block shorter than this takes in the ones after it, so a long reply is a few dozen blocks to draw, not hundreds. */
const BLOCK_CHARS = 500

/** How CommonMark matches a label: case and runs of white space do not count. */
const labelKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Whether the text parses only whole. A footnote is numbered and listed for the whole text, and a label defined twice
 * takes its first definition, wherever the reference is.
 */
function parsesWhole(definitions: readonly Definition[]): boolean {
  const labels = new Set<string>()
  for (const { label } of definitions) {
    const key = labelKey(label)
    if (key.startsWith('^') || labels.has(key)) return true
    labels.add(key)
  }
  return false
}

/** Whether a stretch of the text holds only definitions and blank lines. */
function onlyDefines(text: string, from: number, to: number, definitions: readonly Definition[]): boolean {
  let at = from
  for (const line of text.slice(from, to).split('\n')) {
    if (line.trim() && !definitions.some((definition) => definition.at === at)) return false
    at += line.length + 1
  }
  return true
}

/** What ends whatever the definitions above it left open, before the block that reads them. */
const AFTER_DEFINITIONS = '\n\n***\n\n'

/**
 * Markdown that may still grow, in blocks it parses the same in alone (`blockScan`), each at least BLOCK_CHARS long
 * but the last. A finished block keeps its text, so it is not drawn or parsed again: only the block
 * still being written is. A link's definition reaches every block, so each block parses with the definitions of the
 * others, and one that arrives parses the blocks again once, where they are.
 */
export function blocksOf(text: string, minimum = BLOCK_CHARS): Block[] {
  // A second block needs at least one character after the minimum. With no split,
  // all definitions are already in the block that needs them.
  if (text.length <= minimum) return [{ key: 0, text, offset: 0, prefix: '' }]
  const { starts: candidates, definitions } = blockScan(text)
  const folds = foldRanges(text)
  const found = folds.length ? candidates.filter(at => !folds.some(({ from, to }) => from.start < at && at < to.end)) : candidates
  const whole = parsesWhole(definitions)
  const starts: number[] = []
  for (const [at, start] of (whole ? [0] : found).entries()) {
    const last = starts.at(-1)
    // Definitions alone draw nothing, so they stay with the block before them, as the whole text draws no break there.
    if (last === undefined || (start - last >= minimum && !onlyDefines(text, start, found[at + 1] ?? text.length, definitions))) starts.push(start)
  }

  return starts.map((offset, key) => {
    const end = starts[key + 1] ?? text.length
    const elsewhere = whole ? [] : definitions.filter(({ at }) => at < offset || at >= end)
    return {
      key,
      text: text.slice(offset, end),
      offset,
      prefix: elsewhere.length ? `${elsewhere.map(({ line }) => line).join('\n')}${AFTER_DEFINITIONS}` : '',
    }
  })
}

interface TreeRoot {
  type: string
  children?: TreeRoot[]
  position?: { start: { offset?: number } }
}

/**
 * Keeps of a block parsed after its prefix only what the block itself says, and the prefix's definitions, which draw
 * nothing and make the block's references links.
 */
function ownText(prefix: number) {
  return () => (tree: TreeRoot) => {
    const definitions: TreeRoot[] = []
    const collect = (node: TreeRoot) => {
      if (node.type === 'definition') definitions.push(node)
      else node.children?.forEach(collect)
    }
    const own = (tree.children ?? []).filter((child) => {
      if ((child.position?.start.offset ?? 0) >= prefix) return true
      collect(child)
      return false
    })
    tree.children = [...definitions, ...own]
  }
}

/** The remark plugins of a block parsed after a prefix of definitions. */
const pluginsAfter = (prefix: string) => (prefix ? [ownText(prefix.length), ...plugins] : plugins)

/** Blocks one after another, with the line break that Markdown parsed whole puts between its blocks. */
const joined = (blocks: ReactElement[]): ReactElement => createElement(Fragment, null, blocks.flatMap((block, at) => (at ? ['\n', block] : [block])))

/**
 * One block of Markdown that may still grow, parsed after the definitions of the rest. The whole text draws as a stored
 * message does, and is kept. A block is not: the one still being written changes with every piece.
 */
const BlockMarkdown = memo(function BlockMarkdown({ text, prefix, whole }: { text: string; prefix: string; whole: boolean }): ReactElement {
  if (whole) return drawnOnce(text, drawMarkdown)
  if (!prefix) return drawMarkdown(text)
  return ReactMarkdown({ remarkPlugins: pluginsAfter(prefix), rehypePlugins, components, urlTransform, children: prefix + text })
})

/** Buffered blocks appear whole, with the trailing block released when the reply finishes. */
export function bufferedBlocksOf(text: string, writing: boolean): Block[] {
  const blocks = blocksOf(writing ? text : finishedAssistantText(text), 0)
  if (writing && !fenceTail(text).closed) blocks.pop()
  return blocks
}

export function BufferedMarkdown({ text, writing }: { text: string; writing: boolean }): ReactElement {
  return createElement(AgentReply.Provider, { value: true }, bufferedBlocksOf(text, writing).map(({ offset, text, prefix }) =>
    createElement('div', { key: offset, className: 'mb-3 last:mb-0' },
      createElement(BlockMarkdown, { text, prefix, whole: !prefix })),
  ))
}

/**
 * Markdown that may still grow, such as a reply being written, drawn as it arrives: code that is still being written is
 * code already, closed as any code in a reply. Only a block that becomes a card waits until it closes, so a card is
 * never drawn half-written. While it grows only its last block parses again. `whole` parses it as one, as a stored
 * message is, once it stops growing. Both are drawn by the same blocks, so the page keeps its elements when it goes
 * from one to the other.
 */
export function GrowingMarkdown({ text, whole = false }: { text: string; whole?: boolean }): ReactElement {
  const tail = whole ? null : fenceTail(text)
  const visible = tail ? text.slice(0, tail.special ? (tail.open ?? text.length) : text.length) : finishedAssistantText(text)
  const blocks = whole ? [{ key: 0, text: visible, prefix: '' }] : blocksOf(visible)
  return createElement(AgentReply.Provider, { value: true }, joined(blocks.map(({ key, text: block, prefix }) => createElement(BlockMarkdown, { key, text: block, prefix, whole }))))
}
