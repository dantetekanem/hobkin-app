import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// The mounted fixture mocks modules process-wide; keep it isolated from other digest tests.
test('activating a saved chat digest opens only that page; each available item opens its own report', { timeout: 30000 }, async () => {
  const fixture = fileURLToPath(new URL('./digest-page.fixture.ts', import.meta.url))
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['test', fixture], { timeout: 25000 })
  assert.match(`${stdout}${stderr}`, /1 pass/)
})
