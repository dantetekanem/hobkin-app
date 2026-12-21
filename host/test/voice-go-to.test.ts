import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { VoiceActiveContext, VoiceScreenRow } from '#shared/protocol/voice.ts'
import { resolveVoicePlace } from '../src/voice/go-to.ts'
import { voiceScreenNamed } from '../src/voice/tools.ts'

const rows: VoiceScreenRow[] = [
  { kind: 'review', id: 'pr:acme/app/411', title: 'Fix the login page' },
  { kind: 'review', id: 'pr:acme/app/412', title: 'Queue exports in the background' },
  { kind: 'review', id: 'change:app:cache', title: 'Fix the cache' },
  { kind: 'action', id: 'a1', title: 'Pick a database' },
  { kind: 'action', id: 'a2', title: 'Renew the domain' },
  { kind: 'agent', id: 'hobkin:aabb0001', title: 'Voice mode' },
  { kind: 'agent', id: 'hobkin:aabb0002', title: 'Compare prices' },
]
const on = (screen: string): VoiceActiveContext => ({ screen, openAgent: null, rows })
const go = (args: Record<string, unknown>, screen = 'reviews') => resolveVoicePlace(args, on(screen), voiceScreenNamed)?.args

test('a screen opens by name, however the user puts it', () => {
  assert.deepEqual(go({ what: 'change review' }), { screen: 'reviews' })
  assert.deepEqual(go({ what: 'open the change review' }), { screen: 'reviews' })
  assert.deepEqual(go({ what: 'my action items' }), { screen: 'actions' })
  assert.deepEqual([go({ what: 'go back' }), go({ what: 'close this' })], [{ action: 'back' }, { action: 'close' }])
})

test('"the second one" is the second row the user sees, on the list they mean', () => {
  const second = { review_id: 'pr:acme/app/412' }
  assert.deepEqual(go({ number: '2' }), second)
  assert.deepEqual(go({ what: 'the second one' }), second)
  assert.deepEqual(go({ what: 'review the second one', number: 2, list: 'reviews' }), second)
  assert.deepEqual(go({ what: 'the second one' }, 'actions'), { action_id: 'a2' })
  assert.deepEqual(go({ what: 'the second agent' }), { agent_id: 'hobkin:aabb0002' })
  assert.deepEqual(go({ what: 'the last review' }, 'home'), { review_id: 'change:app:cache' })
  assert.deepEqual(go({ what: 'review number 3' }), { review_id: 'change:app:cache' })
})

test('a row opens by the words of its title or its number', () => {
  assert.deepEqual(go({ what: 'the exports review' }), { review_id: 'pr:acme/app/412' })
  assert.deepEqual(go({ what: 'PR 411' }), { review_id: 'pr:acme/app/411' })
  assert.deepEqual(go({ what: 'the compare prices agent' }), { agent_id: 'hobkin:aabb0002' })
})

test('words that do not settle one place are never guessed', () => {
  assert.equal(go({ what: 'the fix' }), undefined, 'two rows match')
  assert.equal(go({ what: 'the ninth one' }), undefined, 'the list is shorter')
  assert.equal(go({ number: '2' }, 'home'), undefined, 'no list is in front of the user')
  assert.equal(go({ what: 'the one we talked about yesterday' }), undefined)
  assert.equal(go({}), undefined)
  assert.equal(resolveVoicePlace({ number: 1 }, undefined, voiceScreenNamed), null)
})
