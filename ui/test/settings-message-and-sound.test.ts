import assert from 'node:assert/strict'
import { test } from 'node:test'

test('an older window keeps its sound switch and remembers reveal and sound styles independently', async () => {
  const key = 'hobkin-client-settings'
  const values = new Map([[key, JSON.stringify({ version: 6, state: { sound: true, messageReveal: 'slide' } })]])
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } } })
  const { useSettings } = await import('../src/features/settings/store.ts')
  const choices = () => {
    const { sound, soundStyle, messageReveal } = useSettings.getState()
    return [sound, soundStyle, messageReveal]
  }
  assert.deepEqual(choices(), [true, 'basic', 'natural'])
  useSettings.getState().setMessageReveal('blocks')
  useSettings.getState().setSoundStyle('lively')
  useSettings.getState().setSound(false)
  const saved = values.get(key)!
  useSettings.getState().setMessageReveal('natural')
  useSettings.getState().setSoundStyle('basic')
  values.set(key, saved)
  await useSettings.persist.rehydrate()
  assert.deepEqual(choices(), [false, 'lively', 'blocks'])
  values.set(key, JSON.stringify({ version: 6, state: { sound: false, soundStyle: 'loud', messageReveal: 'bounce' } }))
  await useSettings.persist.rehydrate()
  assert.deepEqual(choices(), [false, 'basic', 'natural'])
  assert.deepEqual(useSettings.getState().soundQuietHours, { enabled: false, start: '22:00', end: '08:00' })

  useSettings.getState().setSoundQuietHours({ enabled: true, start: '23:30', end: '07:15' })
  assert.deepEqual(useSettings.getState().soundQuietHours, { enabled: true, start: '23:30', end: '07:15' })
  const savedQuiet = values.get(key)!
  useSettings.getState().setSoundQuietHours({ enabled: false, start: 'bad' })
  assert.deepEqual(useSettings.getState().soundQuietHours, { enabled: false, start: '22:00', end: '07:15' })
  values.set(key, savedQuiet)
  await useSettings.persist.rehydrate()
  assert.deepEqual(useSettings.getState().soundQuietHours, { enabled: true, start: '23:30', end: '07:15' })
})
