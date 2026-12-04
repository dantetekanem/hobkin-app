import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFilePreferences, pickFilePreferences } from '../src/features/settings/file-preferences.ts'
import { useSettings } from '../src/features/settings/store.ts'

test('editable preferences contain choices, never appearance receipts, host state, store actions or credentials', () => {
  const clean = readFilePreferences({ sound: 'yes', fontSize: 'large', agents: 'many', movement: {},
    screensOutOfMenu: 42, openByDefault: { shell: true, change: 'yes' }, workingVerbs: { thinking: 'Hatching' },
    toolColors: { Bash: '#AABBCC', read: 'url(x)' }, setSound: null, token: 'secret', appearanceId: 9 })
  assert.equal(clean.sound, false)
  assert.equal(clean.fontSize, 'large')
  assert.equal(clean.agents, 2)
  assert.equal(clean.movement, 'system')
  assert.deepEqual(clean.screensOutOfMenu, [])
  assert.deepEqual(clean.openByDefault, { shell: true, change: false, looks: false, other: false })
  assert.equal(clean.workingVerbs.thinking, 'Hatching')
  assert.deepEqual(clean.toolColors, { bash: '#aabbcc' })
  for (const key of ['setSound','token','appearanceId','appearanceHome','themeSending','themeStyle','palette']) assert.equal(Object.hasOwn(clean,key),false,key)
  assert.deepEqual(pickFilePreferences(useSettings.getState()), readFilePreferences({}))
})
