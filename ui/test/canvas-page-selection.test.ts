import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext, runInNewContext } from 'node:vm'

/**
 * The menu over a selection in a page in the canvas's browser (_specs/097-canvas-selection-comments): the very script
 * the shell puts into each page (src-tauri/src/browser/selection.js), evaluated here without WebKit.
 */

interface Box {
  top: number
  bottom: number
  left: number
  right: number
}
interface Slice {
  text: string
  box: Box
}
/** The script's pure rules, as it lends them to a test. */
interface Rules {
  MOST: number
  placeOf(box: Box, width: number): { left: number; top: number; below: boolean }
  cut(text: string): string
  selectedSlice(selection: unknown, active: unknown, host: unknown): Slice | null
}

const source = readFileSync(fileURLToPath(new URL('../../src-tauri/src/browser/selection.js', import.meta.url)), 'utf8')

/** With `__hbSelectionTest` and no document, the script only hands over its rules; a menu that started would throw. */
function rules(): Rules {
  const hook = {} as Rules
  runInNewContext(source, { __hbSelectionTest: hook }, { filename: 'selection.js' })
  return hook
}

/** A value made inside the evaluated script, as plain data: objects from another context never compare equal by prototype. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** Where the menu never opens, exactly as the shell's contract with the window names it. */
const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]'

interface Place {
  nodeType: number
  parentElement: Place | null
  matches(selector: string): boolean
  closest(selector: string): Place | null
}

/** An element, as much of one as the rules ask: whether words are typed there, and what holds it. */
function element(typing = false, parentElement: Place | null = null): Place {
  const self: Place = {
    nodeType: 1,
    parentElement,
    matches: (selector) => {
      assert.equal(selector, TYPING)
      return typing
    },
    closest: (selector) => {
      assert.equal(selector, TYPING)
      return typing ? self : (parentElement?.closest(selector) ?? null)
    },
  }
  return self
}

/** Words in an element, as a text node is to the rules. */
const words = (parentElement: Place) => ({ nodeType: 3, parentElement })

const AT = { top: 200, bottom: 220, left: 300, right: 500, width: 200, height: 20 }

/** A selection, as much of one as the rules ask. */
function selecting(text: string, within: unknown, rect: typeof AT = AT, collapsed = false) {
  return {
    isCollapsed: collapsed,
    rangeCount: 1,
    toString: () => text,
    getRangeAt: () => ({ commonAncestorContainer: within, getBoundingClientRect: () => rect }),
  }
}

test('under test the page script hands over its rules and starts nothing', () => {
  const hook = rules()
  for (const name of ['placeOf', 'cut', 'selectedSlice'] as const) assert.equal(typeof hook[name], 'function', name)
  assert.equal(hook.MOST, 20000)
})

test('the menu sits over the words, or under them at the top of the page, centered and kept from its edges', () => {
  const { placeOf } = rules()
  const at = (box: Box, width = 1000) => plain(placeOf(box, width))
  assert.deepEqual(at({ top: 200, bottom: 220, left: 300, right: 500 }), { left: 400, top: 192, below: false })
  assert.deepEqual(at({ top: 56, bottom: 76, left: 300, right: 500 }), { left: 400, top: 48, below: false })
  assert.deepEqual(at({ top: 55, bottom: 75, left: 300, right: 500 }), { left: 400, top: 83, below: true })
  assert.deepEqual(at({ top: 200, bottom: 220, left: 0, right: 20 }), { left: 96, top: 192, below: false })
  assert.deepEqual(at({ top: 200, bottom: 220, left: 960, right: 1000 }), { left: 904, top: 192, below: false })
})

test('the menu takes words selected in the page, never words being typed, only space, or its own', () => {
  const { selectedSlice } = rules()
  const article = element()
  const paragraph = element(false, article)
  const slice = selectedSlice(selecting('the words', words(paragraph)), article, null)
  assert.deepEqual(plain(slice), { text: 'the words', box: { top: 200, bottom: 220, left: 300, right: 500 } })
  assert.equal(selectedSlice(selecting('across', paragraph), null, null)?.text, 'across', 'an element holding them all')

  assert.equal(selectedSlice(null, null, null), null)
  assert.equal(selectedSlice(selecting('the words', words(paragraph), AT, true), null, null), null, 'collapsed')
  assert.equal(selectedSlice({ ...selecting('the words', words(paragraph)), rangeCount: 0 }, null, null), null)
  assert.equal(selectedSlice(selecting(' \n\t ', words(paragraph)), null, null), null, 'only space')
  assert.equal(selectedSlice(selecting('the words', words(paragraph)), element(true), null), null, 'typing in a field')
  const editor = element(true, article)
  assert.equal(selectedSlice(selecting('draft', words(element(false, editor))), null, null), null, 'in an editor')
  const inside = element()
  const host = { ...element(), contains: (node: unknown) => node === inside }
  assert.equal(selectedSlice(selecting('Comment', host), null, host), null, 'the menu itself')
  assert.equal(selectedSlice(selecting('Copy', inside), null, host), null, 'inside the menu')
  const none = { ...AT, width: 0, height: 0 }
  assert.equal(selectedSlice(selecting('hidden', words(paragraph), none), null, null), null, 'nothing on screen')
  assert.equal(selectedSlice(selecting('the page', { nodeType: 9, parentElement: null }), null, null), null)
})

test('a comment takes at most 20,000 characters and never cuts one in two', () => {
  const { cut } = rules()
  assert.equal(cut('the words'), 'the words')
  assert.equal(cut('x'.repeat(30000)).length, 20000)
  const emoji = '🙂'.repeat(15000)
  assert.equal(cut(emoji), emoji.slice(0, 20000))
  const shifted = cut(`a${emoji}`)
  assert.equal(shifted.length, 19999, 'the pair at the limit stays out whole')
  assert.ok(shifted.endsWith('🙂'))
  assert.equal(cut('a\ud83db'), 'a�b', 'a lone half of a pair, which JSON cannot carry to the shell')
})

/** A page as the script sees it at the start: a window and a document to listen on, and the shell's handler. */
function page() {
  const said: unknown[] = []
  const listeners: { on: string; type: string; first: boolean; handle: (event: object) => void }[] = []
  const target = (on: string) => ({
    addEventListener: (type: string, handle: (event: object) => void, first?: boolean) =>
      listeners.push({ on, type, first: first === true, handle }),
  })
  const postMessage = (body: string) => said.push(JSON.parse(body))
  const window = { ...target('window'), webkit: { messageHandlers: { hobkinSelection: { postMessage } } } }
  const hook = {}
  const context = createContext({
    window,
    document: target('document'),
    __hbSelectionTest: hook,
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  })
  const run = () => runInContext(source, context, { filename: 'selection.js' })
  const press = (type: string, event: object) => {
    for (const listener of listeners) if (listener.on === 'window' && listener.type === type) listener.handle(event)
  }
  return { said, listeners, hook, run, press }
}

test('in a page the script starts once a document, however often the shell runs it, and hands its rules to no one', () => {
  const { listeners, hook, run } = page()
  run()
  assert.deepEqual(hook, {}, 'a page always has a document, so it cannot stop the menu by asking for the rules')
  const heard = listeners.map(({ on, type, first }) => `${on} ${type}${first ? ' first' : ''}`)
  assert.deepEqual(heard.sort(), [
    'document selectionchange',
    'document visibilitychange',
    'window blur',
    'window keydown first',
    'window keyup first',
    'window pagehide',
    'window pointerdown first',
    'window pointerup first',
    'window resize',
    'window scroll first',
  ])
  run()
  assert.equal(listeners.length, heard.length)
})

test('Escape tells the shell the menu is gone, and a page cannot press it for the user', () => {
  const { said, run, press } = page()
  run()
  press('keydown', { key: 'Escape', isTrusted: false })
  press('pointerdown', { isTrusted: true, target: {} })
  assert.deepEqual(said, [], 'a made-up Escape, and a press with no menu up')
  press('keydown', { key: 'Escape', isTrusted: true })
  assert.deepEqual(said, [{ type: 'menu', shown: false }], 'so a word from a page already gone never keeps Escape')
  press('keydown', { key: 'Enter', isTrusted: true })
  assert.equal(said.length, 1)
})
