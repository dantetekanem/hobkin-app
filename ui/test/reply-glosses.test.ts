import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Gloss } from '#shared/protocol/replies.ts'
import { newestToDress as newestInChat, type DayGroup } from '../src/features/chat/conversation.ts'
import { cardAnchor, lockCardAnchor, placeGlosses, resolveCardAnchor, wholeAt } from '../src/features/chat/glosses.ts'
import { newestToDress as newestOnPage, type PageRow } from '../src/features/hobkins/conversation.ts'
import { GlossedText } from '../src/features/chat/ReplyText.ts'

const gloss = (text: string, shown: string, more: Partial<Gloss> = {}): Gloss => ({ text, shown, note: text, lang: 'fr-CA', by: 'learn-french-canada', from: 'Francês do Canadá', say: true, kind: 'gloss', ...more })

const drawn = (text: string, glosses: Gloss[]) => renderToStaticMarkup(createElement(GlossedText, { text, glosses }))

/** The words a gloss draws, in order, as the page shows them. */
const shownWords = (html: string) => [...html.matchAll(/data-part="gloss"[^>]*>([^<]*)</g)].map(([, words]) => words)

test('a gloss draws its shown words in the reply, marked with their language, and the reply keeps its other words', () => {
  const html = drawn('Now the tests pass, so we can merge.', [gloss('the tests pass', 'les tests passent'), gloss('merge', 'fusionner')])
  assert.deepEqual(shownWords(html), ['les tests passent', 'fusionner'])
  assert.match(html, /Now <span[^>]*lang="fr-CA"[^>]*>les tests passent<\/span>, so we can <span/)
  assert.match(html, /aria-label="les tests passent, for the tests pass"/)
})

test('code, links and paths keep their words: a gloss only reaches plain prose', () => {
  const text = 'Run `merge now` and read [merge notes](https://example.com/merge). See /tmp/merge.txt, then merge.'
  const html = drawn(text, [gloss('merge', 'fusionner')])
  assert.deepEqual(shownWords(html), ['fusionner'])
  assert.match(html, /<code[^>]*>merge now<\/code>/)
  assert.match(html, />merge notes<\/a>/)
  assert.match(html, /then <span[^>]*>fusionner<\/span>\./)
})

test('words stand whole: a gloss never lands inside a longer word', () => {
  assert.equal(wholeAt('categories and cat', 'cat', 0), 15)
  assert.equal(wholeAt("don't do it", 'do', 0), 6)
  assert.equal(wholeAt('l’été', 'été', 0), 2)
  const html = drawn('The category has a cat.', [gloss('cat', 'chat')])
  assert.match(html, /The category has a <span[^>]*>chat<\/span>\./)
})

test('glosses are placed in reading order, each after the one before, and one whose words are missing is left out', () => {
  const tree = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: 'one two one two' }] }] }
  const placed = placeGlosses(tree, [gloss('two', 'deux'), gloss('one', 'un'), gloss('three', 'trois')])
  assert.equal(placed, 2)
  const words = (tree.children[0]!.children as { type: string; value?: string; children?: { value: string }[] }[]).map((node) => node.type === 'gloss' ? `[${node.children![0]!.value}]` : node.value)
  assert.deepEqual(words, ['one ', '[deux]', ' ', '[un]', ' two'])
})

test('a gloss inside bold or a list item still draws, and one across formatting is left out', () => {
  const html = drawn('- **Deploy** the app\n- the tests **pass now**', [gloss('Deploy', 'Déployez'), gloss('the tests pass', 'les tests passent')])
  assert.deepEqual(shownWords(html), ['Déployez'])
  assert.match(html, /<strong[^>]*><span[^>]*>Déployez<\/span><\/strong>/)
})

test('with no glosses the reply draws as written', () => {
  const plain = drawn('Merge it.', [])
  assert.doesNotMatch(plain, /data-part="gloss"/)
  assert.match(plain, /Merge it\./)
})

test("a fix keeps the user's own words in their message, marked, and names the better words", () => {
  const html = renderToStaticMarkup(createElement(GlossedText, {
    text: 'Je veux que tu fait le **deploy** demain.',
    glosses: [gloss('tu fait', 'tu fasses', { kind: 'fix', note: 'Subjonctif après « vouloir que ».' })],
    role: 'user',
  }))
  assert.deepEqual(shownWords(html), ['tu fait'])
  assert.match(html, /data-kind="fix"/)
  assert.match(html, /aria-label="tu fait, better: tu fasses"/)
  assert.doesNotMatch(html, /lang="fr-CA"/)
  assert.match(html, /Je veux que <span[^>]*>tu fait<\/span> le <strong[^>]*>deploy<\/strong> demain\./)
})

test("in Chat only the newest finished reply and the user's newest message ask, so older ones cost nothing", () => {
  const message = (key: string, role: 'user' | 'assistant' | 'note', state?: 'writing' | 'queued') => ({ kind: 'message' as const, key, role, text: key, at: null, ...(state ? { state } : {}) })
  const days: DayGroup[] = [
    { key: 'd1', label: 'Yesterday', entries: [message('u1', 'user'), message('a1', 'assistant')] },
    { key: 'd2', label: 'Today', entries: [message('u2', 'user'), message('a2', 'assistant'), message('n1', 'note'), message('a3', 'assistant', 'writing')] },
  ]
  assert.deepEqual([...newestInChat(days)].sort(), ['a2', 'u2'])
  assert.deepEqual([...newestInChat([])], [])
})

test("on a durable hobkin's page the newest finished words ask, a mid-turn message or the answer, and the user's newest message", () => {
  const said = (key: string, from: string | null = null) => ({ kind: 'said', key, text: key, delivery: null, from, at: null })
  const says = (key: string, writing = false) => ({ kind: 'step', key, run: 'r', ended: !writing, step: { kind: 'says', key, entries: [], text: key, writing } })
  const shell = (key: string) => ({ kind: 'step', key, run: 'r', ended: true, step: { kind: 'shell', key, entries: [] } })
  const answer = (key: string, reply: string | null) => ({ kind: 'answer', key, at: null, run: 'r', turn: { reply } })
  const rows = (...each: object[]) => each as unknown as PageRow[]
  const midTurn = rows(said('u1'), says('s1'), shell('t1'), answer('a1', 'Done.'), said('u2'), says('s2'), shell('t2'), said('m1', 'main'), says('s3', true), { kind: 'thinking', key: 'working' })
  assert.deepEqual([...newestOnPage(midTurn)].sort(), ['s2', 'u2'])
  assert.deepEqual([...newestOnPage(rows(said('u1'), says('s1'), answer('a1', 'Done.'), answer('a2', null)))].sort(), ['a1', 'u1'])
})

test('the card opens just above the line under the pointer, at the pointer, and over the middle of the first line from the keyboard', () => {
  const lines = [{ left: 100, top: 10, right: 400, bottom: 30 }, { left: 0, top: 30, right: 120, bottom: 50 }]
  assert.deepEqual(cardAnchor(lines, { x: 60, y: 40 }), { x: 60, y: 30, width: 0, height: 20 })
  assert.deepEqual(cardAnchor(lines, { x: 500, y: 20 }), { x: 400, y: 10, width: 0, height: 20 })
  assert.deepEqual(cardAnchor(lines, { x: 50, y: 70 }), { x: 50, y: 30, width: 0, height: 20 })
  assert.deepEqual(cardAnchor(lines, null), { x: 250, y: 10, width: 0, height: 20 })
  assert.equal(cardAnchor([], { x: 1, y: 1 }), null)

  // Once opened on line 1, a locked anchor stays on line 1 even after scrolling moves both lines up.
  const locked = lockCardAnchor(lines, { x: 180, y: 20 })
  assert.deepEqual(locked, { line: 0, offsetX: 80 })
  const scrolled = [{ left: 100, top: -25, right: 400, bottom: -5 }, { left: 0, top: 5, right: 120, bottom: 25 }]
  assert.deepEqual(resolveCardAnchor(scrolled, locked, { x: 180, y: 20 }), { x: 180, y: -25, width: 0, height: 20 })
})
