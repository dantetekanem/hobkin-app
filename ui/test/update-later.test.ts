import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LATER_MS, putOff, remindLater } from '../src/features/update/later.ts'

/** The window's storage, as a plain map. */
function storage() {
  const kept = new Map<string, string>()
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => {
      kept.set(key, value)
    },
  }
}

const NOW = Date.UTC(2026, 11, 4, 15)
const HOUR = 60 * 60 * 1000

test('Later puts that version off for a day, and a newer version shows at once', () => {
  const window = storage()
  assert.equal(putOff('0.4.6', NOW, window), false, 'nothing is put off before Later')

  remindLater('0.4.6', NOW, window)

  assert.equal(putOff('0.4.6', NOW + HOUR, window), true)
  assert.equal(putOff('0.4.6', NOW + LATER_MS - 1, window), true)
  assert.equal(putOff('0.4.6', NOW + LATER_MS, window), false, 'after a day it shows again')
  assert.equal(putOff('0.4.7', NOW + HOUR, window), false, 'a newer version is not put off')
})

test('storage that cannot be read or written puts nothing off and breaks nothing', () => {
  const broken = {
    getItem: () => {
      throw new Error('The window keeps nothing.')
    },
    setItem: () => {
      throw new Error('The window keeps nothing.')
    },
  }
  assert.doesNotThrow(() => remindLater('0.4.6', NOW, broken))
  assert.equal(putOff('0.4.6', NOW, broken), false)
  assert.equal(putOff('0.4.6', NOW, undefined), false)

  const garbled = storage()
  garbled.setItem('hobkin:update-later', '{not json')
  assert.equal(putOff('0.4.6', NOW, garbled), false)
})
