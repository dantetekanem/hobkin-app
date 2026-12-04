import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { linkAddress } from 'hobkin/src/cli/link-key.mjs'
import type { FileContent } from '../../shared/protocol/files.ts'
import { Markdown, MessageText } from '../src/features/chat/markdown.ts'
import { cardName, keptCard, loadCard } from '../src/features/viewer/link-card.ts'

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))

const HOME = '/Users/someone/.hobkin'
const PIXEL = 'data:image/png;base64,iVBORw0KGgo='

/** hobkin's home as `hobkin link` left it: a card for each address, and the files the host was asked for. */
function home(cards: Record<string, object>, pictures: Record<string, string> = {}) {
  const asked: string[] = []
  const files = new Map<string, FileContent>()
  for (const [href, card] of Object.entries(cards)) {
    const text = JSON.stringify(card)
    files.set(`${HOME}/links/${cardName(href)}.json`, { kind: 'text', path: '', name: '', bytes: text.length, text, markdown: false })
  }
  for (const [name, url] of Object.entries(pictures)) {
    files.set(`${HOME}/links/${name}`, { kind: 'image', path: '', name, bytes: 8, type: 'image/png', url })
  }
  const read = async (path: string): Promise<FileContent> => {
    asked.push(path)
    const file = files.get(path)
    if (!file) throw new Error(`There is no file at ${path}.`)
    return file
  }
  return { read, asked }
}

test('the window finds a card under the very name hobkin link keeps it under: the SHA-256 of its address', () => {
  for (const href of ['https://shop.example/p/1', 'https://Shop.example/a|b?q=café#top', 'http://example.com/a%7Cb']) {
    const address = linkAddress(href)!
    assert.equal(cardName(href), createHash('sha256').update(address).digest('hex'), href)
  }
  for (const href of ['/Users/x/a.png', 'file:///etc/passwd', 'javascript:alert(1)', 'nonsense', undefined]) assert.equal(cardName(href), null)
})

test('a picture of a web page with a kept card draws the card: picture, site, title, price and note, linked to the page', async () => {
  const href = 'https://www.mercadolivre.com.br/lego/p/MLB18581975'
  const picture = `${cardName(href)}.png`
  const { read, asked } = home({ [href]: { site: 'Mercado Livre', title: 'LEGO Classic 10696', price: 'R$ 242,90', note: 'For Theo · ages 4+', picture } }, { [picture]: PIXEL })

  const card = await loadCard(href, read, HOME)
  assert.deepEqual(card, { site: 'Mercado Livre', title: 'LEGO Classic 10696', price: 'R$ 242,90', note: 'For Theo · ages 4+', picture: PIXEL })
  assert.deepEqual(asked, [`${HOME}/links/${cardName(href)}.json`, `${HOME}/links/${picture}`], 'only the kept card is read, never the page')

  const drawn = render(`![LEGO](${href})`)
  const opening = drawn.match(/<a [^>]*data-link-card[^>]*>/)?.[0] ?? ''
  assert.match(opening, new RegExp(`href="${href.replace(/[.?]/g, '\\$&')}"`))
  assert.match(opening, /target="_blank"/)
  assert.match(opening, /rel="noopener noreferrer"/)
  assert.match(drawn, new RegExp(`<img [^>]*src="${PIXEL.replace(/[+/.]/g, '\\$&')}"`))
  for (const words of ['Mercado Livre', 'LEGO Classic 10696', 'R$ 242,90', 'For Theo · ages 4+']) assert.ok(drawn.includes(words), words)
  assert.doesNotMatch(drawn, /<p[ >]/, 'a card on its own line is a row of one, not a paragraph')
})

test('a picture of a web page with no card is its words, linked, and only its card file was looked for', async () => {
  const href = 'https://tracker.example/pixel.png?who=me'
  const { read, asked } = home({})

  assert.equal(await loadCard(href, read, HOME), null)
  assert.deepEqual(asked, [`${HOME}/links/${cardName(href)}.json`])
  assert.deepEqual(keptCard(href)?.card, null, 'a missing card is not looked for again at once')
  assert.notEqual(keptCard(href), null)

  const drawn = render(`![a pixel](${href})`)
  assert.doesNotMatch(drawn, /<img|<iframe|data-link-card/)
  assert.match(drawn, /<a [^>]*href="https:\/\/tracker\.example\/pixel\.png\?who=me"[^>]*>a pixel<\/a>/)
})

test('a card file that is not a card shows the words, and a bad picture name is never read', async () => {
  const broken = 'https://shop.example/broken'
  const sneaky = 'https://shop.example/sneaky'
  const { read, asked } = home({ [broken]: { title: 'No site' }, [sneaky]: { site: 'Shop', title: 'Sneaky', picture: '../../.ssh/id_ed25519' } })

  assert.equal(await loadCard(broken, read, HOME), null)
  assert.deepEqual(await loadCard(sneaky, read, HOME), { site: 'Shop', title: 'Sneaky', price: null, note: null, picture: null })
  assert.equal(asked.some((path) => path.includes('.ssh')), false)
  assert.equal(await loadCard('https://shop.example/no-host', read, null), null, 'with no host there is no home to read')
})

test('adjacent gift cards share a row even when the introduction has no blank line after it', async () => {
  const one = 'https://shop.example/dragon'
  const two = 'https://shop.example/cabin'
  const { read } = home({ [one]: { site: 'Shop', title: 'Dragon' }, [two]: { site: 'Shop', title: 'Cabin' } })
  await Promise.all([loadCard(one, read, HOME), loadCard(two, read, HOME)])

  const text = `Here they are side by side:\n![Dragon](${one})\n![Cabin](${two})\nPrices may change.`
  const drawn = renderToStaticMarkup(createElement(MessageText, { role: 'assistant', text }))
  assert.match(drawn, /Here they are side by side:<\/p>\s*<div class="[^"]*flex flex-wrap[^"]*">/)
  assert.equal(drawn.split('</div>')[0]!.match(/data-link-card=/g)?.length, 2)
  assert.match(drawn, /<\/div>\s*<p [^>]*>Prices may change\.<\/p>/)
})

test('pictures of web pages on lines of their own draw side by side; among other words they stay where they are', () => {
  const row = render('![One](https://a.example/1)\n![Two](https://b.example/2)')
  assert.match(row, /^<div class="[^"]*flex flex-wrap[^"]*">/)
  assert.equal(row.match(/href="https:\/\/[ab]\.example\/[12]"/g)?.length, 2)

  const prose = render('See ![One](https://a.example/1) for more.')
  assert.match(prose, /^<p /)

  const local = render('![Shot](/Users/someone/shot.png)')
  assert.match(local, /^<p /, 'a picture of a file on this Mac keeps its paragraph')
})
