import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { keepsMacAwake } from '../src/main.ts'
import { temporaryDirectory } from './support.ts'

function writeRoutine(root: string, id: string, enabled: boolean) {
  mkdirSync(join(root, 'routines', 'daily'), { recursive: true })
  const meta = {
    id,
    title: id,
    at: '09:00',
    timezone: 'UTC',
    enabled,
    harness: 'pi',
    effort: 'medium',
    cwd: root,
    context: [],
  }
  writeFileSync(join(root, 'routines', 'daily', `${id}.md`), `---\n${JSON.stringify(meta, null, 2)}\n---\nRun check.\n`)
}

test('a fresh idle real home does not keep the Mac awake; only active routines, live schedules, Work mode, or explicit opt-in hold it', (t) => {
  const root = temporaryDirectory(t)
  const cleanEnv: NodeJS.ProcessEnv = {}

  assert.equal(keepsMacAwake({ live: true }, { real: true, root }, cleanEnv), false, 'fresh idle MacBook can sleep normally')
  assert.equal(keepsMacAwake({ live: true }, { real: true }, cleanEnv), false, 'without a home root, defaults to false')
  assert.equal(keepsMacAwake({ live: false }, { real: true, root }, { HOBKIN_STAY_AWAKE: '1' }), false, 'a scripted host never holds awake')
  assert.equal(keepsMacAwake({ live: true }, { real: false, root }, { HOBKIN_STAY_AWAKE: '1' }), false, 'a throwaway home never holds awake')
  assert.equal(keepsMacAwake({ live: true }, { real: true, root }, { HOBKIN_STAY_AWAKE: '1' }), true, 'explicit opt-in holds awake')

  // Disabled routine still lets the Mac sleep.
  writeRoutine(root, 'disabled-check', false)
  assert.equal(keepsMacAwake({ live: true }, { real: true, root }, cleanEnv), false)

  // Enabled routine holds the Mac awake unless explicitly opted out.
  writeRoutine(root, 'enabled-check', true)
  assert.equal(keepsMacAwake({ live: true }, { real: true, root }, cleanEnv), true)
  assert.equal(keepsMacAwake({ live: true }, { real: true, root }, { HOBKIN_STAY_AWAKE: '0' }), false, 'explicit opt-out wins')
})
