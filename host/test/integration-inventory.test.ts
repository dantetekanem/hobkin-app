import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { hostFor, temporaryDirectory } from './support.ts'

const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))

function fixture(folder: string, id: string, marker: string) {
  const directory = join(folder, id)
  mkdirSync(directory, { recursive: true })
  const command = `${id}.probe`
  const manifest = {
    id,
    name: `Fixture ${id}`,
    line: 'Disposable inventory fixture',
    commands: {
      [command]: {
        description: 'A handler used only to detect accidental invocation.',
        runs: 'host',
        args: { type: 'object', properties: {}, additionalProperties: false },
      },
    },
    screens: [],
  }
  writeFileSync(join(directory, 'integration.ts'), `export default ${JSON.stringify(manifest)}\n`)
  writeFileSync(join(directory, 'host.ts'), [
    "import { appendFileSync } from 'node:fs'",
    `const marker = ${JSON.stringify(marker)}`,
    `export default () => { appendFileSync(marker, 'activated\\n'); return { handlers: { ${JSON.stringify(command)}: () => appendFileSync(marker, 'called\\n') } } }`,
    '',
  ].join('\n'))
}

function pause(root: string, id: string) {
  const directory = join(root, 'client', 'paused-integrations')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, id), '')
}

function runCli(root: string, ...args: string[]) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: root,
      // This read-only command needs no user home, Pi state, keychain, model, or service credentials.
      env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, out, err }))
  })
}

test('the public integrations CLI reads the actual scripted host registry without activating or calling integrations', { timeout: 30_000 }, async t => {
  const activeFixtures = temporaryDirectory(t)
  const activeId = 'inventory-active'
  const pausedId = 'inventory-paused'
  const activeMarker = join(activeFixtures, 'active-events')
  const pausedMarker = join(activeFixtures, 'paused-events')
  fixture(activeFixtures, activeId, activeMarker)
  fixture(activeFixtures, pausedId, pausedMarker)

  const root = join(temporaryDirectory(t), 'home')
  pause(root, pausedId)
  const host = await hostFor(t, {
    root,
    integrationFolder: activeFixtures,
    keychain: false,
    scripted: { reply: () => ({ text: 'Fixture' }) },
  })
  const all = await runCli(host.root, 'integrations', 'list', '--json')
  assert.equal(all.status, 0, all.err)
  const expected = [
    { id: activeId, name: `Fixture ${activeId}`, running: true, screens: [] },
    { id: pausedId, name: `Fixture ${pausedId}`, running: false, screens: [] },
  ]
  assert.deepEqual(JSON.parse(all.out), expected)

  const active = await runCli(host.root, 'integrations', 'list', '--active', '--json')
  assert.equal(active.status, 0, active.err)
  assert.deepEqual(JSON.parse(active.out), [expected[0]])
  const human = await runCli(host.root, 'integrations', 'list')
  assert.equal(human.status, 0, human.err)
  assert.match(human.out, new RegExp(`${activeId}.*running`))
  assert.match(human.out, new RegExp(`${pausedId}.*paused`))
  assert.deepEqual(readFileSync(activeMarker, 'utf8'), 'activated\n', 'listing neither reactivates the running contribution nor invokes its command handler')
  assert.equal(existsSync(pausedMarker), false, 'listing a paused row does not activate its contribution')

  // A separate empty-of-running registry proves --active remains useful when every installed fixture is paused.
  const idleFixtures = temporaryDirectory(t)
  const idleOne = 'inventory-idle-one'
  const idleTwo = 'inventory-idle-two'
  const idleOneMarker = join(idleFixtures, 'idle-one-events')
  const idleTwoMarker = join(idleFixtures, 'idle-two-events')
  fixture(idleFixtures, idleOne, idleOneMarker)
  fixture(idleFixtures, idleTwo, idleTwoMarker)
  const idleRoot = join(temporaryDirectory(t), 'home')
  pause(idleRoot, idleOne)
  pause(idleRoot, idleTwo)
  const idleHost = await hostFor(t, {
    root: idleRoot,
    integrationFolder: idleFixtures,
    keychain: false,
    scripted: { reply: () => ({ text: 'Fixture' }) },
  })
  const emptyActive = await runCli(idleHost.root, 'integrations', 'list', '--active')
  assert.equal(emptyActive.status, 0, emptyActive.err)
  assert.equal(emptyActive.out, 'No active integrations.\n')
  const idleRows = await runCli(idleHost.root, 'integrations', 'list', '--json')
  assert.equal(idleRows.status, 0, idleRows.err)
  assert.deepEqual(JSON.parse(idleRows.out), [
    { id: idleOne, name: `Fixture ${idleOne}`, running: false, screens: [] },
    { id: idleTwo, name: `Fixture ${idleTwo}`, running: false, screens: [] },
  ])
  assert.equal(existsSync(idleOneMarker), false)
  assert.equal(existsSync(idleTwoMarker), false)
})
