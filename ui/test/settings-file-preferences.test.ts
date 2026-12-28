import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFilePreferences, pickFilePreferences } from '../src/features/settings/file-preferences.ts'
import { useSettings } from '../src/features/settings/store.ts'

test('a fresh menu hides GitHub but honors a saved decision to show it', () => {
  assert.deepEqual(readFilePreferences({}).screensOutOfMenu, ['github'])
  assert.deepEqual(readFilePreferences({ screensOutOfMenu: [] }).screensOutOfMenu, [])
})

test('editable preferences contain choices, never appearance receipts, host state, store actions or credentials', () => {
  const clean = readFilePreferences({ sound: 'yes', fontSize: 'large', agents: 'many', movement: {},
    screensOutOfMenu: 42, openByDefault: { shell: true, change: 'yes' }, workingVerbs: { thinking: 'Hatching' },
    toolColors: { Bash: '#AABBCC', read: 'url(x)' }, setSound: null, token: 'secret', appearanceId: 9 })
  assert.equal(clean.sound, false)
  assert.equal(clean.fontSize, 'large')
  assert.equal(clean.agents, 2)
  assert.equal(clean.movement, 'system')
  assert.deepEqual(clean.screensOutOfMenu, ['github'])
  assert.deepEqual(clean.openByDefault, { shell: true, change: false, looks: false, other: false })
  assert.equal(clean.workingVerbs.thinking, 'Hatching')
  assert.deepEqual(clean.toolColors, { bash: '#aabbcc' })
  for (const key of ['setSound','token','appearanceId','appearanceHome','themeSending','themeStyle','palette']) assert.equal(Object.hasOwn(clean,key),false,key)
  assert.deepEqual(pickFilePreferences(useSettings.getState()), readFilePreferences({}))
})


test('the window monitor starts on and keeps an explicit off across reloads', () => {
  assert.equal(readFilePreferences({}).systemMonitor, true)
  assert.equal(readFilePreferences({ systemMonitor: 'false' }).systemMonitor, true)
  const original = useSettings.getState().systemMonitor
  try {
    for (const on of [false, true]) {
      useSettings.getState().setSystemMonitor(on)
      const saved = pickFilePreferences(useSettings.getState())
      assert.equal(saved.systemMonitor, on)
      assert.equal(readFilePreferences(saved).systemMonitor, on)
    }
  } finally {
    useSettings.getState().setSystemMonitor(original)
  }
})

test('animation idle delay defaults to 30 seconds, persists, and only accepts whole seconds from 1 to 300', () => {
  assert.equal(readFilePreferences({}).animationIdleSeconds, 30)
  for (const seconds of [1, 15, 30, 120, 300]) {
    assert.equal(readFilePreferences({ animationIdleSeconds: seconds }).animationIdleSeconds, seconds)
  }
  for (const invalid of [null, 0, -1, 301, 1.5, NaN, Infinity, '30', true, {}]) {
    assert.equal(readFilePreferences({ animationIdleSeconds: invalid }).animationIdleSeconds, 30)
  }
  try {
    useSettings.getState().setAnimationIdleSeconds(120)
    assert.equal(pickFilePreferences(useSettings.getState()).animationIdleSeconds, 120)
    useSettings.getState().setAnimationIdleSeconds(301)
    assert.equal(useSettings.getState().animationIdleSeconds, 120, 'an invalid UI update does not overwrite a saved choice')
  } finally {
    useSettings.getState().setAnimationIdleSeconds(30)
  }
})
