import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  captureMainChatBaseline,
  extractMainChatReply,
  formatVoiceModeMessage,
  normalizeSpokenCompanionAnswer,
  scrubVoiceCompanionText,
  VOICE_MODE_MESSAGE_PREFIX,
  type ObservedMainMessage,
} from '../src/voice/companion.ts'

test('formatVoiceModeMessage applies the [voice mode]: prefix once and rejects empty input', () => {
  assert.equal(VOICE_MODE_MESSAGE_PREFIX, '[voice mode]: ')
  assert.equal(formatVoiceModeMessage('  What is on my calendar today?  '), '[voice mode]: What is on my calendar today?')
  assert.equal(formatVoiceModeMessage('[voice mode]: Already prefixed'), '[voice mode]: Already prefixed')
  assert.equal(formatVoiceModeMessage('[Voice Mode]:   mixed case  '), '[voice mode]: mixed case')
  assert.equal(formatVoiceModeMessage('   '), '')
  assert.equal(formatVoiceModeMessage('[voice mode]:   '), '')
})

test('captureMainChatBaseline and extractMainChatReply match only the newly delegated message and its final reply', () => {
  const before: ObservedMainMessage[] = [
    { id: 'm1', role: 'user', content: '[voice mode]: Check status' },
    { id: 'm2', role: 'assistant', content: 'Old answer from earlier.' },
    { id: 'm3', role: 'notice', content: 'A routine finished.' },
  ]
  const target = '[voice mode]: Check status'
  const baseline = captureMainChatBaseline(before, target)

  assert.deepEqual(extractMainChatReply(before, target, baseline), {
    foundUser: false,
    reply: null,
    followedByUser: false,
  })

  const after: ObservedMainMessage[] = [
    ...before,
    { id: 'm4', role: 'user', content: target },
    { id: 'm5', role: 'assistant', content: 'Checking now…' },
    { id: 'm6', role: 'notice', content: 'Ignored notice in between' },
    { id: 'm7', role: 'assistant', content: 'Everything is green.' },
  ]
  assert.deepEqual(extractMainChatReply(after, target, baseline), {
    foundUser: true,
    reply: 'Everything is green.',
    followedByUser: false,
  })
})

test('extractMainChatReply isolates back-to-back follow-up replies and works with or without message ids', () => {
  const msg1 = '[voice mode]: Check calendar'
  const msg2 = '[voice mode]: Check email'
  const before: ObservedMainMessage[] = [
    { role: 'user', content: msg1 },
    { role: 'assistant', content: 'Earlier calendar.' },
  ]
  const baseline1 = captureMainChatBaseline(before, msg1)
  const baseline2 = captureMainChatBaseline(before, msg2)

  const after: ObservedMainMessage[] = [
    ...before,
    { role: 'user', content: msg1 },
    { role: 'assistant', content: 'Two meetings today.' },
    { role: 'user', content: msg2 },
    { role: 'assistant', content: 'No urgent emails.' },
  ]
  assert.deepEqual(extractMainChatReply(after, msg1, baseline1), {
    foundUser: true,
    reply: 'Two meetings today.',
    followedByUser: true,
  })
  assert.deepEqual(extractMainChatReply(after, msg2, baseline2), {
    foundUser: true,
    reply: 'No urgent emails.',
    followedByUser: false,
  })
})

test('extractMainChatReply skips cleared/dismissed rows and still matches when the baseline anchor rolled off', () => {
  const before: ObservedMainMessage[] = [
    { id: 'old-anchor', role: 'user', content: 'Earlier chat' },
    { id: 'old-reply', role: 'assistant', content: 'Earlier reply' },
  ]
  const target = '[voice mode]: Check repo'
  const baseline = captureMainChatBaseline(before, target)

  const rotated: ObservedMainMessage[] = [
    { id: 'old-reply', role: 'assistant', content: 'Earlier reply' },
    { id: 'cleared-u', role: 'user', content: target, cleared: true },
    { id: 'new-u', role: 'user', content: target },
    { id: 'new-a', role: 'assistant', content: 'Clean working tree.' },
  ]
  assert.deepEqual(extractMainChatReply(rotated, target, baseline), {
    foundUser: true,
    reply: 'Clean working tree.',
    followedByUser: false,
  })
})

test('spoken answer normalization strips markdown/links, scrubs credentials, and caps length cleanly', () => {
  const secrets = ['fixture-bearer', `AIza${'a'.repeat(25)}`, `glpat-${'b'.repeat(20)}`, 'short-private', 'phrase with spaces']
  const line = `Failure: token: Bearer ${secrets[0]} ${secrets[1]} ${secrets[2]} API_KEY=${secrets[3]} "password":"${secrets[4]}"`
  for (const cleaned of [normalizeSpokenCompanionAnswer(line), scrubVoiceCompanionText(line)]) {
    for (const value of secrets) assert.ok(!cleaned.includes(value))
    assert.match(cleaned, /Failure/)
  }

  const spoken = normalizeSpokenCompanionAnswer(
    '[COMPANION RESULT]\n# Status\n- **Ready.**\n```text\nnot spoken\n```\n| Plan | Status |\n| --- | :---: |\n| _Next_ | Go. |\n[Details](https://example.test/path) at https://example.test/test. <context>Complete.</context>',
  )
  assert.equal(spoken, 'Status Ready. Plan Status Next Go. Details at the linked page. Complete.')
  assert.equal(normalizeSpokenCompanionAnswer(`Ready. ${'long '.repeat(400)}`), 'Ready.')
  assert.ok(normalizeSpokenCompanionAnswer('word '.repeat(400)).length <= 1400)
})
