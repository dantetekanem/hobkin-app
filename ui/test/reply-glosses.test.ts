import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Gloss } from '#shared/protocol/replies.ts'
import { placeGlosses, wholeAt } from '../src/features/chat/glosses.ts'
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
