import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// Keep both the host singleton and React's motion/paint doubles isolated from other tests.
test('Home report journey reaches the exact saved reader and observes its return boundary', {timeout:60000}, async () => {
  const temp=realpathSync(mkdtempSync(join(tmpdir(),'home-report-journey-')))
  try {
    const {stdout,stderr}=await promisify(execFile)(process.execPath,['test',fileURLToPath(new URL('./home-report-journey.fixture.ts',import.meta.url))],{timeout:50000,env:{HOME:temp,XDG_CONFIG_HOME:temp,HOBKIN_HOME:join(temp,'home'),HOBKIN_HOME_JOURNEY_FIXTURE:'1',PATH:process.env.PATH??''}})
    assert.match(stdout+stderr,/1 pass/)
  } finally {rmSync(temp,{recursive:true,force:true})}
})
