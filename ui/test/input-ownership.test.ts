import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveEscape, resolveKey, type KeyContext } from '../src/app/key-map.ts'

// InputOwnership: each observation starts on an unobstructed menu input.
const input: KeyContext = {
  zone: 'input', messageEmpty: true, screens: ['home', 'reports'], screen: 'home',
  inOverlay: false, veilOpen: false, asking: false, outOfMenu: [],
}

test('InputOwnership allows only empty Down to leave the input', () => {
  const allowed = (actual: unknown, key: string, empty: boolean) => {
    assert.deepEqual(actual, key === 'Down' && empty ? { do: 'focus-agents' } : null)
  }
  for (const empty of [false, true]) {
    const context = { ...input, messageEmpty: empty }
    for (const key of ['Left', 'Right', 'Down']) {
      allowed(resolveKey({ key: `Arrow${key}` }, context), key, empty)
    }
    for (const prevented of [false, true]) {
      allowed(resolveEscape(context, prevented), 'Escape', empty)
    }
  }
  assert.throws(() => allowed({ do: 'focus-agents' }, 'Right', true), assert.AssertionError)
})
