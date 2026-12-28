import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstVisit, welcomeStillFits, showWelcome, setupSuggestion } from '../src/features/onboarding/welcome.ts'

const first = { home: '/a', epoch: 1, messages: [{ role: 'user' as const, content: 'Set up a routine', id: 'setup' }] }

test('the welcome belongs to the first setup, not a manual tour, later question, reconnect or another home', () => {
  assert.equal(firstVisit('again', first), null)
  assert.equal(firstVisit('first-run', { ...first, home: null }), null)
  assert.equal(firstVisit('first-run', first), null, 'history wins even if the local setup mark was lost')
  assert.equal(firstVisit('first-run', first, 'another request'), null)
  const visit = firstVisit('first-run', first, 'Set up a routine')
  assert.equal(welcomeStillFits(visit, first), true)
  assert.equal(welcomeStillFits(visit, { ...first, messages: [...first.messages, { id: 'notice', role: 'notice', content: '' }] }), true)
  assert.equal(welcomeStillFits(visit, { ...first, messages: [...first.messages, { id: 'next', role: 'user', content: 'Hi' }] }), false)
  assert.equal(welcomeStillFits(visit, { ...first, epoch: 2 }), false)
  assert.equal(welcomeStillFits(visit, { ...first, home: '/b' }), false)
  assert.equal(welcomeStillFits(null, first), false)
})

test('the setup suggestion is an editable draft and cannot replace writing, attachments or a different conversation', () => {
  const visit = firstVisit('first-run', first, 'Set up a routine')
  const empty = { text: '', attachments: [] }
  const draft = setupSuggestion(visit, first, empty)
  assert.equal(draft?.type, 'typed')
  assert.match(draft?.text ?? '', /models.*default settings.*theme/)
  assert.equal(setupSuggestion(null, first, empty), null)
  assert.equal(setupSuggestion(visit, first, { ...empty, text: 'my question' }), null)
  assert.equal(setupSuggestion(visit, first, { ...empty, attachments: [{}] }), null)
  assert.equal(setupSuggestion(visit, { ...first, home: '/b' }, empty), null)
})

test('the welcome never covers an unavailable home, a live card or a pending decision', () => {
  assert.ok(showWelcome(true, false, 0, 0))
  assert.ok(!showWelcome(false, false, 0, 0))
  assert.ok(!showWelcome(true, true, 0, 0))
  assert.ok(!showWelcome(true, false, 1, 0))
  assert.ok(!showWelcome(true, false, 0, 1))
})
