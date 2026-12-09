import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

test('real saved nested controls operate in an isolated component fixture', { timeout: 30000 }, async () => {
  const fixture = fileURLToPath(new URL('./saved-run-nested-controls.fixture.ts', import.meta.url))
  const {stdout,stderr}=await promisify(execFile)(process.execPath,['test',fixture],{timeout:25000})
  assert.match(`${stdout}${stderr}`,/1 pass/)
})
