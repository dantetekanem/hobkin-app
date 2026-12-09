import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// Native component fixture uses a process-local DOM and visual-only module doubles.
// Do not let these leak into other React or host tests, or restore a user's draft.
test('native B14 windows exercise draft, selection, attachments, commands, folds and History', { timeout: 30000 }, async () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'b14-native-chat-')))
  try {
    const file = fileURLToPath(new URL('./b14-native-chat.fixture.tsx', import.meta.url))
    const {stdout,stderr} = await promisify(execFile)(process.execPath,['test',file],{
      timeout:25000,env:{HOME:temp,XDG_CONFIG_HOME:temp,HOBKIN_HOME:join(temp,'home'),PATH:process.env.PATH??'',HOBKIN_B14_NATIVE_FIXTURE:'1'},
    })
    assert.match(stdout+stderr,/6 pass/)
  } finally { rmSync(temp,{recursive:true,force:true}) }
})
