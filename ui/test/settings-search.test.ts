import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SETTINGS_BLOCKS, SETTINGS_CATEGORIES } from '../src/features/settings/settings-registry.ts'
import { searchSettings } from '../src/features/settings/settings-search.ts'
import { useSettingsNav } from '../src/features/settings/settings-nav-store.ts'

test('empty query shows all blocks across all categories without auto-expanding disclosures', () => {
  const result = searchSettings('   ')
  assert.equal(result.active, false)
  assert.equal(result.totalMatchedBlocks, SETTINGS_BLOCKS.length)
  assert.equal(result.totalMatchedCategories, SETTINGS_CATEGORIES.length)
  assert.equal(result.expandToolColors, false)
  assert.equal(result.expandSubscriptions, false)
})

test('Finder locates Conference Room by name, debate posture, or Experimental category', () => {
  for (const query of ['conference room', 'experimental', 'experimental feature', 'strong opinions', 'adversarial', 'counter-proposals']) {
    const result = searchSettings(query)
    assert.equal(result.orderedBlockIds[0], 'conference-room')
    assert.equal(result.categoryMatchCounts.experimental, 1)
  }
})

test('synonyms find the right blocks and sub-blocks across categories', () => {
  const mic = searchSettings('mic')
  assert.equal(mic.active, true)
  assert.ok(mic.matchedBlockIds.has('voice-mode'))
  assert.equal(mic.categoryMatchCounts.audio, 1)

  const hex = searchSettings('hex')
  assert.deepEqual(hex.matchedSubBlockIds.get('voice-mode'), ['hex-dictation'])

  const fps = searchSettings('fps')
  assert.ok(fps.matchedBlockIds.has('voice-mode'))
  assert.deepEqual(fps.matchedSubBlockIds.get('voice-mode'), ['dictation-capture'])

  const agy = searchSettings('antigravity sandbox')
  assert.ok(agy.matchedBlockIds.has('agent-providers'))
  assert.deepEqual(agy.matchedSubBlockIds.get('agent-providers'), ['antigravity'])

  const dnd = searchSettings('dnd')
  assert.ok(dnd.matchedBlockIds.has('sound'))
  assert.deepEqual(dnd.matchedSubBlockIds.get('sound'), ['quiet-hours'])

  const ssh = searchSettings('ssh')
  assert.ok(ssh.matchedBlockIds.has('external-compute'))
  assert.equal(ssh.categoryMatchCounts.agents, 1)
})

test('matching tool colors or subscriptions sets auto-expand hints cleanly', () => {
  const toolColors = searchSettings('tool colors')
  assert.ok(toolColors.matchedBlockIds.has('day-and-night'))
  assert.equal(toolColors.expandToolColors, true)
  assert.equal(toolColors.expandSubscriptions, false)

  const quota = searchSettings('quota')
  assert.ok(quota.matchedBlockIds.has('subscriptions'))
  assert.equal(quota.expandSubscriptions, true)
  assert.equal(quota.expandToolColors, false)
})

test('live runtime values match without requiring any extra RPCs', () => {
  const live = {
    models: ['gpt-6.2-sol', 'gemini-4-neon'],
    providers: ['OpenAI Codex'],
    themes: ['Solarized Parchment'],
    pets: ['Pixel Fox'],
    toolColors: ['kubectl'],
  }

  assert.ok(searchSettings('parchment', live).matchedBlockIds.has('day-and-night'))
  assert.ok(searchSettings('pixel fox', live).matchedBlockIds.has('pet'))
  assert.ok(searchSettings('gpt-6.2-sol', live).matchedBlockIds.has('models'))
  const toolMatch = searchSettings('kubectl', live)
  assert.ok(toolMatch.matchedBlockIds.has('day-and-night'))
  assert.equal(toolMatch.expandToolColors, true)
})

test('release update search only points to Setup when the native updater is available', () => {
  for (const query of ['check for updates', 'Hobkin updates']) {
    assert.equal(searchSettings(query, { releaseUpdates: true }).orderedBlockIds[0], 'setup')
    assert.equal(searchSettings(query).matchedBlockIds.has('setup'), false)
  }
})

test('unmatched query returns zero blocks and deep-link navigation clears active filters', () => {
  const none = searchSettings('zxqv-nonexistent-setting')
  assert.equal(none.active, true)
  assert.equal(none.totalMatchedBlocks, 0)
  assert.equal(none.totalMatchedCategories, 0)

  useSettingsNav.getState().setQuery('font')
  assert.equal(useSettingsNav.getState().query, 'font')

  useSettingsNav.getState().clearFilterIfNeeded('voice')
  assert.equal(useSettingsNav.getState().query, '')
  assert.equal(useSettingsNav.getState().activeCategory, 'audio')
})
