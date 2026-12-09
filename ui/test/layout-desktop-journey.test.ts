import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// The process-wide window store must not borrow another journey's host or operator HOME.
test('desktop layout journey crosses public CLI, signed host and native window stores', { timeout: 120000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'desktop-layout-journey-'))
  try {
    const fixture = fileURLToPath(new URL('./layout-desktop-journey.fixture.ts', import.meta.url))
    const {stdout, stderr} = await promisify(execFile)(process.execPath, ['test', fixture], {
      timeout: 110000, env: {HOME:temp, XDG_CONFIG_HOME:temp, HOBKIN_HOME:join(temp,'home'), HOBKIN_LAYOUT_JOURNEY_FIXTURE:'1', PATH:process.env.PATH??''},
    })
    assert.match(`${stdout}${stderr}`, /1 pass/)
  } finally { rmSync(temp,{recursive:true,force:true}) }
})
