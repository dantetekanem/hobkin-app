import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ANTIGRAVITY_DEFAULTS } from '#shared/protocol/antigravity.ts'
import { AntigravitySettingsFile } from '../src/antigravity/settings.ts'

test('AntigravitySettingsFile reads defaults, applies atomic updates, and survives corrupt JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-agy-settings-'))
  try {
    const store = new AntigravitySettingsFile(dir)
    assert.deepEqual(store.read(), { ...ANTIGRAVITY_DEFAULTS, tiers: {} })

    const updated = store.apply({
      enabled: true,
      kinds: { routines: false },
      model: 'gemini-4-neon',
      effort: 'high',
      permissions: 'all',
      sandbox: true,
      tiers: { high: { model: 'gemini-4-neon', effort: 'max' } },
    })
    assert.equal(updated.enabled, true)
    assert.equal(updated.kinds.work, true)
    assert.equal(updated.kinds.routines, false)
    assert.equal(updated.model, 'gemini-4-neon')
    assert.equal(updated.effort, 'high')
    assert.equal(updated.permissions, 'all')
    assert.equal(updated.sandbox, true)
    assert.deepEqual(updated.tiers, { high: { model: 'gemini-4-neon', effort: 'max' } })

    // Fresh instance reads persisted state.
    const reloaded = new AntigravitySettingsFile(dir)
    assert.deepEqual(reloaded.read(), updated)

    // Clearing a tier removes it while preserving other fields.
    const cleared = reloaded.apply({ tiers: { high: null } })
    assert.deepEqual(cleared.tiers, {})
    assert.equal(cleared.sandbox, true)

    // Corrupt JSON falls back cleanly to defaults.
    writeFileSync(join(dir, 'client', 'antigravity.json'), '{broken json')
    assert.deepEqual(new AntigravitySettingsFile(dir).read(), { ...ANTIGRAVITY_DEFAULTS, tiers: {} })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
