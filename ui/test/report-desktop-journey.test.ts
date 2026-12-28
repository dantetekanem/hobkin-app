import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// client.ts retains a process-wide host singleton. The journey must never borrow the
// connection created by another test in the suite (or touch the operator's real HOME).
test('report desktop journey uses the exact live reader and only native dwell records reading', { timeout: 120000 }, async () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-report-journey-')))
  try {
    const fixture = fileURLToPath(new URL('./report-desktop-journey.fixture.ts', import.meta.url))
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['test', fixture], {
      timeout: 115000, env: { HOME: temp, XDG_CONFIG_HOME: temp, HOBKIN_HOME: join(temp, 'home'), HOBKIN_REPORT_JOURNEY_FIXTURE:'1', PATH: process.env.PATH ?? '' },
    })
    assert.match(`${stdout}${stderr}`, /1 pass/)
  } finally { rmSync(temp, { recursive: true, force: true }) }
})
