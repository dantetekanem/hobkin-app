import { createElement, useEffect, useRef, useState, type ReactElement } from 'react'
import type { Element, ElementContent, Root } from 'hast'
import { LINKS_FOLDER, PICTURE_FILE, linkAddress } from 'hobkin/src/cli/link-key.mjs'
import type { FileContent } from '#shared/protocol/files.ts'
import { sha256 } from '#shared/review/sha256.ts'
import { hostStore, runCommand } from '../../lib/host/client.ts'
import { whenNearView } from './shown-file.ts'

/**
 * A web page an agent shows the user, drawn as a card: its picture, its title, its price and a line about it
 * (`_specs/089-link-cards`). The agent kept the card with `hobkin link`, which read the page in its own turn. The window
 * reads only that kept card from Hobkin's home, through the host's `file.read`, and never the page: an address a
 * message chose could tell someone the message was read. With no card kept, the picture is its words, linked, as before.
 *
 * This file has no JSX so the tests can render it with Node alone.
 */

/** A kept card as the window draws it. Its picture is a `data:` address the host made from the picture's own bytes. */
export interface Card {
  site: string
  title: string | null
  price: string | null
  note: string | null
  picture: string | null
}

type Read = (path: string) => Promise<FileContent>

/** How long a card is drawn again without reading it: `hobkin link` may keep a newer one. */
const KEPT_MS = 60_000
/** A card that is not there is looked for again sooner: the agent may be keeping it now. */
const MISSED_MS = 10_000
const MOST = { site: 60, title: 160, price: 40, note: 280 } as const

const kept = new Map<string, { card: Card | null; until: number }>()
const reading = new Map<string, Promise<Card | null>>()

/** The name a card is kept under, as `hobkin link` gives it. Null for an address that has no card. */
export function cardName(href: unknown): string | null {
  const address = linkAddress(href)
  return address ? sha256(address) : null
}

const wordsOf = (value: unknown, most: number): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, most) : null)

/** A card file's words, and the name of its picture. Anything else in the file is left alone. */
function cardOf(text: string): { card: Card; picture: string | null } | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const fields = value as Record<string, unknown>
  const site = wordsOf(fields.site, MOST.site)
  if (!site) return null
  const picture = typeof fields.picture === 'string' && PICTURE_FILE.test(fields.picture) ? fields.picture : null
  return {
    card: { site, title: wordsOf(fields.title, MOST.title), price: wordsOf(fields.price, MOST.price), note: wordsOf(fields.note, MOST.note), picture: null },
    picture,
  }
}

async function readCard(folder: string, name: string, read: Read): Promise<Card | null> {
  const file = await read(`${folder}/${name}.json`)
  const found = file.kind === 'text' ? cardOf(file.text) : null
  if (!found) return null
  if (!found.picture) return found.card
  try {
    const picture = await read(`${folder}/${found.picture}`)
    return { ...found.card, picture: picture.kind === 'image' && picture.url.startsWith('data:image/') ? picture.url : null }
  } catch {
    return found.card
  }
}

/** What is kept for an address, while it still is. */
export function keptCard(href: unknown, now = Date.now()): { card: Card | null } | null {
  const name = cardName(href)
  const entry = name ? kept.get(name) : undefined
  if (!name || !entry) return null
  if (now < entry.until) return entry
  kept.delete(name)
  return null
}

const readFile: Read = async (path) => {
  const file = await runCommand('file.read', { path })
  if (file.kind === 'unchanged') throw Error('A link card needs the full file.')
  return file
}

/** The card kept for an address, read once however many pictures of it ask. None when there is no card or no host. */
export function loadCard(href: unknown, read: Read = readFile, home: string | null = hostStore.getState().home, now = Date.now()): Promise<Card | null> {
  const name = cardName(href)
  if (!name || !home) return Promise.resolve(null)
  const held = keptCard(href, now)
  if (held) return Promise.resolve(held.card)

  const out = reading.get(name)
  if (out) return out
  const asked = readCard(`${home.replace(/\/+$/, '')}/${LINKS_FOLDER}`, name, read)
    .catch(() => null)
    .then((card) => {
      kept.set(name, { card, until: now + (card ? KEPT_MS : MISSED_MS) })
      return card
    })
    .finally(() => reading.delete(name))
  reading.set(name, asked)
  return asked
}

const WORDS_LINK = 'underline decoration-border-strong underline-offset-2'
const CARD =
  'my-1 inline-flex w-[15.5rem] max-w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-surface-2/40 align-top whitespace-normal no-underline transition-colors duration-[160ms] ease-[ease] hover:border-border-strong'
// Shop photos are drawn on white, as the shop draws them, in light and dark alike.
const PICTURE_PLACE = 'block aspect-[4/3] w-full border-b border-border bg-white'
const PICTURE = 'block h-full w-full object-contain p-2'
const TEXT = 'flex min-w-0 flex-col gap-0.5 px-3 pt-2 pb-2.5'
const SITE = 'truncate text-[12px] text-muted-foreground'
const TITLE = 'line-clamp-2 text-[14px] leading-snug font-semibold text-foreground'
const PRICE = 'mt-0.5 text-[15px] font-semibold tabular-nums text-foreground'
const NOTE = 'line-clamp-2 text-[13px] leading-snug text-muted-foreground'

interface LinkCardProps {
  /** The page's address, as the message wrote it. */
  href: string
  /** The picture's own words: its alt text. */
  words?: string
}

/** A card drawn: a link to the page that opens outside the app, like any other link in a message. */
export function drawnCard(href: string, words: string, card: Card): ReactElement {
  const picture = card.picture
    ? createElement('span', { className: PICTURE_PLACE }, createElement('img', { src: card.picture, alt: '', draggable: false, className: PICTURE }))
    : null
  const text = createElement(
    'span',
    { className: TEXT },
    createElement('span', { className: SITE }, card.site),
    createElement('span', { className: TITLE }, card.title ?? (words || card.site)),
    card.price ? createElement('span', { className: PRICE }, card.price) : null,
    card.note ? createElement('span', { className: NOTE }, card.note) : null,
  )

  return createElement('a', { href, target: '_blank', rel: 'noopener noreferrer', title: href, className: CARD, 'data-link-card': '', 'data-ui-native-address': '' }, picture, text)
}

/**
 * A picture of a web address in a message. It is its words, linked, until its card is read, which waits for it to come
 * near the view; then the card draws in its place. With no card kept it stays its words.
 */
export function LinkCard({ href, words = '' }: LinkCardProps): ReactElement {
  const [read, setRead] = useState<{ href: string; card: Card | null } | null>(null)
  const held = read?.href === href ? read : keptCard(href)
  const card = held?.card ?? null
  const looked = held !== null
  const link = useRef<HTMLAnchorElement | null>(null)

  useEffect(() => {
    const element = link.current
    if (looked || !element) return

    let current = true
    const stopWaiting = whenNearView(element, () => {
      void loadCard(href).then((loaded) => {
        if (current) setRead({ href, card: loaded })
      })
    })
    return () => {
      current = false
      stopWaiting()
    }
  }, [href, looked])

  if (card) return drawnCard(href, words, card)
  return createElement('a', { ref: link, href, target: '_blank', rel: 'noopener noreferrer', 'data-ui-native-address': '', className: WORDS_LINK }, words || 'image')
}

/** Whether a Markdown paragraph holds only pictures of web addresses, which then draw side by side as a row of cards. */
export function onlyWebPictures(node: unknown): boolean {
  const children = (node as { children?: unknown[] } | undefined)?.children
  if (!Array.isArray(children)) return false
  let pictures = 0
  for (const child of children as { type?: string; tagName?: string; value?: string; properties?: { src?: unknown } }[]) {
    if (child.type === 'text' && !child.value?.trim()) continue
    if (child.type !== 'element' || child.tagName !== 'img' || !cardName(child.properties?.src)) return false
    pictures += 1
  }
  return pictures > 0
}

/** Markdown treats prose and image lines without a blank line between them as one paragraph.
 * Split only where a line of cards meets prose, so the paragraph renderer gets the whole row. */
export function rehypeCardLines() {
  function split(p: Element): Element[] {
    const lines: ElementContent[][] = [[]]
    for (const child of p.children) {
      if (child.type !== 'text' || !child.value.includes('\n')) {
        lines.at(-1)!.push(child)
        continue
      }
      for (const [index, value] of child.value.split('\n').entries()) {
        if (index) lines.push([])
        if (value) lines.at(-1)!.push({ type: 'text', value })
      }
    }
    if (lines.length === 1) return [p]

    const parts: Element[] = []
    let previous: boolean | undefined
    for (const line of lines) {
      // A Markdown hard break emits both a <br> and a newline.
      const last = line.at(-1)
      const content = last?.type === 'element' && last.tagName === 'br' ? line.slice(0, -1) : line
      const cards = onlyWebPictures({ children: content })
      const prior = parts.at(-1)
      if (!prior || cards !== previous) {
        // The paragraph boundary already breaks the line after the introduction.
        const tail = prior?.children.at(-1)
        if (tail?.type === 'element' && tail.tagName === 'br') prior!.children.pop()
        parts.push({ ...p, children: [] })
      } else if (!cards) prior.children.push({ type: 'text', value: '\n' })
      for (const child of cards ? content : line) parts.at(-1)!.children.push(child)
      previous = cards
    }
    return parts
  }
  function walk(parent: Root | Element) {
    for (let i = 0; i < parent.children.length; i++) {
      const node = parent.children[i]!
      if (node.type !== 'element') continue
      if (node.tagName !== 'p') walk(node)
      else if (node.children.some(child => child.type === 'element' && child.tagName === 'img')) {
        const parts = split(node)
        parent.children.splice(i, 1, ...parts)
        i += parts.length - 1
      }
    }
  }
  return walk
}

/** A row of cards: they sit side by side and wrap, and never widen the conversation. */
export const CARD_ROW = 'mb-3 flex flex-wrap items-start gap-2.5 last:mb-0'
