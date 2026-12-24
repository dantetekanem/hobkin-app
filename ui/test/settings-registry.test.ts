import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SETTINGS_SECTION_LABELS, type SettingsSection } from '#shared/protocol/ui-drive-settings.ts'
import {
  REGISTERED_SECTION_KEYS,
  SETTINGS_BLOCKS,
  SETTINGS_CATEGORIES,
  blockForLabel,
  blockForSection,
  blocksInCategory,
  spotlightKeywordsForLabel,
} from '../src/features/settings/settings-registry.ts'

test('every SETTINGS_SECTION_LABELS key resolves to a unique block and valid category', () => {
  const categoryIds = new Set(SETTINGS_CATEGORIES.map((cat) => cat.id))
  assert.equal(SETTINGS_CATEGORIES.length, 9)
  assert.ok(categoryIds.has('experimental'))

  const seenBlockIds = new Set<string>()
  const seenLabels = new Set<string>()
  for (const block of SETTINGS_BLOCKS) {
    assert.ok(!seenBlockIds.has(block.id), `duplicate block id: ${block.id}`)
    assert.ok(!seenLabels.has(block.label), `duplicate block label: ${block.label}`)
    assert.ok(categoryIds.has(block.category), `invalid category for ${block.id}: ${block.category}`)
    seenBlockIds.add(block.id)
    seenLabels.add(block.label)
  }

  for (const key of REGISTERED_SECTION_KEYS) {
    const block = blockForSection(key as SettingsSection)
    assert.ok(block, `SETTINGS_SECTION_LABELS key "${key}" is missing from SETTINGS_BLOCKS`)
    const expectedLabel = SETTINGS_SECTION_LABELS[key]
    assert.ok(blockForLabel(expectedLabel), `section label "${expectedLabel}" must resolve via blockForLabel`)
    assert.ok((spotlightKeywordsForLabel(expectedLabel)?.length ?? 0) > 0, `section "${expectedLabel}" should expose Spotlight keywords`)
  }

  assert.ok(blockForLabel('Setup'), 'Setup block is registered for Spotlight and Settings')
})

test('every category contains organized blocks with zero orphans', () => {
  let total = 0
  for (const cat of SETTINGS_CATEGORIES) {
    const blocks = blocksInCategory(cat.id)
    const minimum = cat.id === 'experimental' ? 1 : 2
    assert.ok(blocks.length >= minimum, `category "${cat.id}" should hold at least ${minimum} blocks`)
    total += blocks.length
  }
  assert.equal(total, SETTINGS_BLOCKS.length)
  assert.equal(blockForLabel('Conference Room')?.category, 'experimental')
})
