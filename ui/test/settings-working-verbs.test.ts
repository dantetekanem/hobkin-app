import assert from 'node:assert/strict'
import { test } from 'node:test'

test('the working verbs start as the default lists, one list changes and resets on its own, and storage holding anything else reads as the defaults', async () => {
  // A window saved before the setting existed, at the store's version.
  const values = new Map<string, string>([['hobkin-client-settings', JSON.stringify({ version: 6, state: { movement: 'still' } })]])
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    },
  })
  const { useSettings } = await import('../src/features/settings/store.ts')
  const { DEFAULT_WORKING_VERBS } = await import('../src/features/settings/working-verbs.ts')
  assert.equal(useSettings.getState().movement, 'still', 'what it saved stays')
  assert.deepEqual(useSettings.getState().workingVerbs, DEFAULT_WORKING_VERBS)

  useSettings.getState().setWorkingVerbs('running', 'Sprinting\nDashing')
  assert.deepEqual(JSON.parse(values.get('hobkin-client-settings')!).state.workingVerbs, { ...DEFAULT_WORKING_VERBS, running: 'Sprinting\nDashing' }, 'kept with the other settings, one list changed')
  useSettings.getState().resetWorkingVerbs()
  assert.deepEqual(useSettings.getState().workingVerbs, DEFAULT_WORKING_VERBS)

  values.set('hobkin-client-settings', JSON.stringify({ version: 6, state: { workingVerbs: { evil: true } } }))
  await useSettings.persist.rehydrate()
  assert.deepEqual(useSettings.getState().workingVerbs, DEFAULT_WORKING_VERBS)
})
