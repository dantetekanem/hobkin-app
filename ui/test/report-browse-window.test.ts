import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// The mounted filter fixture mocks motion/react process-wide; do not contaminate real reader rendering.
test('native report browse grammar and mounted filters', { timeout: 30000 }, async () => {
  const fixture = fileURLToPath(new URL('./report-browse-window.fixture.ts', import.meta.url))
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['test', fixture], {timeout: 25000})
  assert.match(`${stdout}${stderr}`, /2 pass/)
})
