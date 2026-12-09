import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { setNativeBrowser } from 'hobkin/src/cli/config.mjs'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
function status(root: string) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'browser', 'preference', 'status', '--json'], {
      cwd: root, env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', code => {
      try { assert.equal(code, 0, err); resolve(JSON.parse(out)) } catch (error) { reject(error) }
    })
  })
}

test('browser preference status observes the original isolated scripted child until a new main session replaces it', { timeout: 30_000 }, async t => {
  const offline = await status(temporaryDirectory(t))
  assert.equal(offline.currentMainGuidance, 'unknown')
  assert.equal(offline.integrationState, 'unknown')
  // No injected reply: exercise the shipped isolated scripted child, not the local test injection.
  const host = await hostFor(t, { integrationFolder: [], keychain: false })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const sessions = join(host.root, 'sessions')
  const snapshot = () => Object.fromEntries(readdirSync(sessions).map(name => [name, readFileSync(join(sessions, name), 'utf8')]))
  const check = async (saved: boolean, guidance: string) => {
    const before = snapshot()
    const receipt = await status(host.root)
    assert.equal(receipt.saved, saved)
    assert.equal(receipt.currentMainGuidance, guidance)
    assert.equal(receipt.integrationState, 'absent')
    assert.equal(receipt.currentTurnTools, 'not observed')
    assert.equal(receipt.currentTurnAdmission, 'not observed')
    assert.deepEqual(snapshot(), before, 'status does not write or start the main conversation')
  }
  await check(false, 'default')
  const original = snapshot()
  // Only the disposable fixture writes a saved setting; status is passive throughout.
  setNativeBrowser(host.root, true)
  await check(true, 'default')
  assert.deepEqual(snapshot(), original)
  await client.run('slash.run', { name: '/reset' })
  await check(true, 'native')
  assert.notDeepEqual(Object.keys(snapshot()), Object.keys(original), 'replacement owns a new transcript')
  setNativeBrowser(host.root, false)
  await check(false, 'native')
})
