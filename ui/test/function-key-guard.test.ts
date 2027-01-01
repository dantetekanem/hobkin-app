import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installFunctionKeyGuard, typesFunctionKey } from '../src/app/function-key-guard.ts'

test('an arrow or another function key typed as text is caught, and real text is not', () => {
  assert.equal(typesFunctionKey({ inputType: 'insertText', data: '' }), true, 'Left')
  assert.equal(typesFunctionKey({ inputType: 'insertText', data: '' }), true, 'Right')
  assert.equal(typesFunctionKey({ inputType: 'insertCompositionText', data: '' }), true, 'Up, while composing')
  assert.equal(typesFunctionKey({ inputType: 'insertText', data: '' }), true, 'the last of them')
  assert.equal(typesFunctionKey({ inputType: 'insertText', data: 'a' }), false)
  assert.equal(typesFunctionKey({ inputType: 'insertText', data: 'é' }), false)
  assert.equal(typesFunctionKey({ inputType: 'insertText', data: '' }), false, 'past the function keys')
  assert.equal(typesFunctionKey({ inputType: 'insertText', data: null }), false)
  assert.equal(typesFunctionKey({ inputType: 'insertFromPaste', data: '' }), false, 'a paste is the user’s own')
  assert.equal(typesFunctionKey({ inputType: 'deleteContentBackward', data: null }), false)
})

function page() {
  const listeners = new Map<string, Set<(event: Event) => void>>()
  const target = {
    addEventListener(name: string, listener: (event: Event) => void, capture: boolean) {
      const key = name + ':' + capture
      if (!listeners.has(key)) listeners.set(key, new Set())
      listeners.get(key)!.add(listener)
    },
    removeEventListener(name: string, listener: (event: Event) => void, capture: boolean) {
      listeners.get(name + ':' + capture)?.delete(listener)
    },
  }
  installFunctionKeyGuard(target)
  installFunctionKeyGuard(target)
  for (const set of listeners.values()) assert.equal(set.size, 1, 'a hot update replaces each listener')
  return (type: string, fields: object, capture = true) => {
    const event = Object.defineProperties(new Event(type, { cancelable: true }), Object.getOwnPropertyDescriptors(fields))
    for (const listener of listeners.get(type + ':' + capture) ?? []) listener(event)
    return event.defaultPrevented
  }
}

function field(tagName: string, value: string, caret: number) {
  return {
    tagName, value, selectionStart: caret, selectionEnd: caret, matches: () => false,
    setRangeText(text: string, start: number, end: number, mode: string) {
      assert.equal(mode, 'end')
      this.value = this.value.slice(0, start) + text + this.value.slice(end)
      this.selectionStart = this.selectionEnd = start + text.length
    },
  }
}

test('Left and Right stop at either edge after the control has handled the key, even on repeat', () => {
  const fire = page()
  for (const tag of ['INPUT', 'TEXTAREA']) {
    for (const [key, at] of [['ArrowLeft', 0], ['ArrowRight', 3]] as const) {
      for (const target of [field(tag, 'olá', at), field(tag, '', 0)]) {
        assert.equal(fire('keydown', { key, target, repeat: true }, false), true)
        for (const modifier of ['isComposing', 'shiftKey', 'metaKey', 'altKey', 'ctrlKey']) {
          assert.equal(fire('keydown', { key, target, [modifier]: true }, false), false)
        }
      }
      for (const target of [field(tag, 'olá', 1), field(tag, 'olá', 3 - at), { ...field(tag, 'olá', 0), selectionEnd: 3 }]) {
        assert.equal(fire('keydown', { key, target }, false), false, 'native selection and caret travel')
      }
    }
    assert.equal(fire('keydown', { key: 'ArrowDown', target: field(tag, '', 0) }, false), false)
    const rtl = { ...field(tag, 'אב', 2), matches: (selector: string) => selector === ':dir(rtl)' }
    assert.equal(fire('keydown', { key: 'ArrowRight', target: rtl }, false), false)
    assert.equal(fire('keydown', { key: 'ArrowLeft', target: rtl }, false), true)
  }
  assert.equal(fire('keydown', { key: 'ArrowRight', target: field('BUTTON', '', 0) }, false), false)
})

test('beforeinput blocks a typed key even without an input type; ordinary input and pastes pass', () => {
  const fire = page()
  for (const inputType of ['insertText', '', undefined]) {
    assert.equal(fire('beforeinput', { inputType, data: '\uF703' }), true)
    assert.equal(fire('beforeinput', { inputType, data: 'x' }), false)
  }
  assert.equal(fire('beforeinput', { inputType: 'insertFromPaste', data: '\uF703' }), false)
  assert.equal(fire('beforeinput', { inputType: 'insertCompositionText', data: '漢\uF702字' }), false, 'keep real letters in a mixed insert')
})

test('email fields have no selection API; stray keys at the edges are still removed', () => {
  const fire = page()
  for (const value of ['\uF702a@b.com', 'a@b.com\uF703']) {
    const target = { tagName: 'INPUT', type: 'email', selectionStart: null, selectionEnd: null, value }
    fire('input', { target, data: null, inputType: 'insertText' })
    assert.equal(target.value, 'a@b.com')
  }
})

test('even without a cancellable beforeinput, capture repairs the field before any draft sees it', () => {
  const fire = page()
  for (const tag of ['INPUT', 'TEXTAREA']) {
    for (const [value, caret, data, expected, position] of [
      ['\uF703', 1, null, '', 0],
      ['\uF702abc', 1, '\uF702', 'abc', 0],
      ['abc\uF703\uF703', 5, '\uF703\uF703', 'abc', 3],
      ['🥇\uF702ação', 3, null, '🥇ação', 2],
      ['a\uF700b', 2, '\uF700', 'ab', 1],
      ['a漢\uF702字b', 4, '漢\uF702字', 'a漢字b', 3],
    ] as const) {
      const target = field(tag, value, caret)
      fire('input', { target, data, inputType: data ? 'insertText' : '' })
      assert.deepEqual([target.value, target.selectionStart, target.selectionEnd], [expected, position, position])
    }
    for (const inputType of ['insertFromPaste', 'insertFromDrop', 'deleteContentBackward', 'historyUndo']) {
      const target = field(tag, 'a\uF703', 2)
      fire('input', { target, inputType, data: null })
      assert.equal(target.value, 'a\uF703')
    }
    const afterPaste = field(tag, '\uF703á', 2)
    fire('input', { target: afterPaste, inputType: 'insertText', data: 'á' })
    assert.equal(afterPaste.value, '\uF703á')
  }
})
