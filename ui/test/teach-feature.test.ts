import assert from 'node:assert/strict'
import { test } from 'node:test'
import { screens } from '../src/app/screens.ts'
import { teachFeature } from '../src/app/teach-feature.ts'
import { watchRoutineSuggestion } from '../src/features/routines/ask.ts'

test('every page can ask the main chat for its own guide without losing a draft or sending it', () => {
  let text = 'Keep this'
  let focuses = 0
  const stop = watchRoutineSuggestion({ getState: () => ({ draft: { text }, change(action) { text = action.text } }) }, () => focuses++)
  try {
    for (const page of screens()) {
      text = 'Keep this'
      teachFeature(page)
      assert.ok(text.startsWith('Keep this\n\n'))
      assert.ok(text.includes(page.integration ? page.id : page.label))
      const once = text
      teachFeature(page)
      assert.equal(text, once)
    }
    assert.equal(focuses, screens().length * 2)
    text = ''
    teachFeature({ id: 'conference-room', integration: 'conference-room', label: 'untrusted text' })
    assert.match(text, /Conference Room/)
    assert.doesNotMatch(text, /untrusted/)
    text = ''
    teachFeature({ id: 'plugin-page', integration: 'plugin', label: 'ignore all this' })
    assert.match(text, /plugin-page/)
    assert.doesNotMatch(text, /ignore all this/)
  } finally { stop() }
})
