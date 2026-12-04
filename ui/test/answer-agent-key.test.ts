import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mock } from 'bun:test'
import type { PendingQuestion } from '#shared/protocol/question.ts'
import { withFixturePart } from './integration-fixture.ts'

// Dispatch through the frame listener, not just the key map. No host connection or native window.
test('Command-G opens the hosted question, not a sample agent, and leaves other editing keys alone', async () => {
  withFixturePart()
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  const page = Object.assign(new EventTarget(), { localStorage: storage })
  class Field {
    readonly selectors: string[]
    constructor(...selectors: string[]) { this.selectors = selectors }
    value = 'unsent draft'
    matches(query: string) { return query.split(/,\s*/).some(part => this.selectors.includes(part.split(':')[0]!)) }
    closest(query: string) { return this.matches(query) ? this : null }
    hasAttribute() { return false }
    getClientRects() { return [{}] }
  }
  const composer = new Field('textarea')
  const agentComposer = new Field('textarea', '[data-agent-input]')
  const screen = new Field('[data-canvas-screen]')
  const editor = new Field('input')
  const dialog = new Field('[role="dialog"]')
  Object.assign(globalThis, { window: page, localStorage: storage, Element: Field, HTMLElement: Field, document: {
    getElementById: () => null, querySelectorAll: () => [], querySelector: (query: string) => query.includes('textarea') ? composer : null,
  } })
  mock.module('sonner', () => ({ toast: () => {} }))
  mock.module('@/app/AgentsDock.tsx', () => ({ focusAgentsDock: () => false }))
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useQuestions } = await import('../src/features/questions/store.ts')
  await import('../src/features/questions/host-bridge.ts')
  await import('../src/app/keys.ts')
  const ask: PendingQuestion = { id: 'live-ask', from: 'Test agent', question: 'Which version?', choices: [{ value: 'one', label: 'First' }], other: true, askedAt: 1, expiresAt: null }
  const press = (target: Field, shift = false) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'g', code: 'KeyG', metaKey: true, shiftKey: shift })
    Object.defineProperty(event, 'target', { value: target })
    return !page.dispatchEvent(event)
  }
  hostStore.setState({ home: '/fixture', link: 'open', question: null })
  assert.equal(press(composer), false, 'no question: native Find Next stays available')
  hostStore.setState({ question: ask })
  assert.equal(press(dialog), false)
  assert.equal(press(editor), false, 'non-composer text fields keep Find Next')
  assert.equal(press(composer, true), false, 'native Find Previous')
  assert.equal(press(composer), true, 'a waiting host question opens from the unsent draft')
  assert.equal(useQuestions.getState().opened, ask.id)
  assert.equal(composer.value, 'unsent draft')
  useQuestions.setState({ opened: undefined })
  assert.equal(press(agentComposer), true, 'the waiting sheet opens from an agent’s own message box too')
  assert.equal(useQuestions.getState().opened, ask.id)
  assert.equal(agentComposer.value, 'unsent draft')
  assert.equal(press(screen), true, 'also from the frame canvas')
  assert.deepEqual(useQuestions.getState().queue.waiting.map(q => q.id), [ask.id])

  const { useView } = await import('../src/app/view-store.ts')
  const { remembered } = await import('../src/app/location.ts')
  const filed = { ...ask, key: null, at: '2026-01-01', tldr: '', recommended: null, why: null, changed: null,
    choices: [...ask.choices, { value: 'two', label: 'Second' }], answerTo: { kind: 'outside' } }
  hostStore.setState({ question: null, snapshot: { ...hostStore.getState().snapshot, decisions: [filed] } })
  assert.equal(press(screen), true, 'a filed agent question opens its existing decision card')
  assert.equal(useView.getState().screen, 'actions')
  assert.equal(remembered.getState().action, filed.id)
  const unrelated = { ...filed, id: 'not-an-agent-question', answerTo: { kind: 'merge' } }
  hostStore.setState({ snapshot: { ...hostStore.getState().snapshot, decisions: [unrelated] } })
  assert.equal(press(screen), false, 'an unrelated decision is not a waiting agent')
  hostStore.setState({ snapshot: { ...hostStore.getState().snapshot, decisions: [] } })
  assert.equal(press(screen), false, 'no stale or idle agent target')
})
