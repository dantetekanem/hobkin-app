import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyLabel, swapCommand } from '../src/lib/platform.ts'

test('shortcuts are written for the keyboard', () => {
  const labels = { '⌘K': 'Ctrl+K', '⌘': 'Ctrl', '⌘←  ⌘→': 'Ctrl+←  Ctrl+→', '⇧⌃⌘V': 'Shift+Super+Ctrl+V', '⌃⌥W': 'Ctrl+Alt+W', '⌃↵': 'Ctrl+↵', '⌃C': 'Super+C', esc: 'esc' }
  for (const [keys, label] of Object.entries(labels)) {
    assert.equal(keyLabel(keys, false), label)
    assert.equal(keyLabel(keys, true), keys)
  }
})

test('Control is Command, except with Alt, Tab, or Enter in a text box', () => {
  const press = (key: string, held: object, inText = false) => {
    const event = { key, ctrlKey: false, metaKey: false, altKey: false, isTrusted: true, target: { matches: () => inText }, ...held }
    swapCommand(event as unknown as KeyboardEvent)
    return [event.ctrlKey && 'ctrl', event.metaKey && 'meta'].filter(Boolean).join()
  }
  assert.equal(press('k', { ctrlKey: true }), 'meta')
  assert.equal(press('c', { metaKey: true }), 'ctrl')
  assert.equal(press('v', { ctrlKey: true, metaKey: true }), 'ctrl,meta')
  assert.equal(press('w', { ctrlKey: true, altKey: true }), 'ctrl')
  assert.equal(press('Tab', { ctrlKey: true }), 'ctrl')
  assert.equal(press('Enter', { ctrlKey: true }, true), 'ctrl')
  assert.equal(press('Enter', { ctrlKey: true }), 'meta')
  assert.equal(press('k', { ctrlKey: true, isTrusted: false }), 'ctrl')
})
