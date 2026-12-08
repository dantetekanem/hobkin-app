import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Type } from 'typebox'
import { ReviewedWindow } from '../src/reviewed-window.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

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
    screens: id === 'inventory-paused' ? [{ id, label: 'Paused screen', line: '', keywords: [] }] : [],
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
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const get = (path: string, headers = {}) => fetch(`http://127.0.0.1:${host.port}/integrations/${path}`, {
    headers: { authorization: `Bearer ${host.token}`, 'x-hobkin-home': encodeURIComponent(realpathSync(host.root)), ...headers },
  })
  const activeDetails = await get(`show/${activeId}`)
  assert.equal(activeDetails.status, 200)
  const activeBody = await activeDetails.json()
  assert.equal(typeof activeBody.epoch, 'string')
  assert.deepEqual(activeBody.integration.commands, [{ id: `${activeId}.probe`, runs: 'host', available: true }])
  assert.deepEqual(activeBody.integration.contributions, { menu: null, status: null, home: null, search: null })
  assert.deepEqual(activeBody.integration.declaredScreens, [])
  const hostOnly = await runCli(host.root, 'integrations', 'capabilities', activeId, '--json')
  assert.equal(hostOnly.status, 0, hostOnly.err)
  const hostOnlyDetail = JSON.parse(hostOnly.out)
  assert.equal(hostOnlyDetail.ownerEpoch, activeBody.epoch)
  assert.deepEqual(hostOnlyDetail.commands, activeBody.integration.commands)
  assert.deepEqual(hostOnlyDetail.contributions, { menu: null, status: null, home: null, search: null })
  assert.equal(activeBody.integration.registered, true)
  assert.equal(activeBody.integration.installed, true)
  const pausedDetails = await get(`capabilities/${pausedId}`)
  assert.equal(pausedDetails.status, 200)
  const pausedBody = await pausedDetails.json()
  assert.equal(pausedBody.epoch, activeBody.epoch)
  assert.deepEqual(pausedBody.integration.commands, [{ id: `${pausedId}.probe`, runs: 'host', available: false }])
  assert.deepEqual(pausedBody.integration.screens, [])
  assert.deepEqual(pausedBody.integration.declaredScreens, [pausedId])
  assert.equal(pausedBody.integration.registered, false)
  assert.equal(pausedBody.integration.state, 'paused')
  assert.deepEqual(pausedBody.integration.workflows, { declared: false, available: [] })
  assert.equal((await get('show/removed-fixture')).status, 404)
  assert.equal((await get(`show/${activeId}`, { authorization: 'Bearer wrong' })).status, 401)
  assert.equal((await get(`show/${activeId}`, { origin: 'null' })).status, 403)
  assert.equal((await get(`show/${activeId}`, { 'x-hobkin-home': 'other' })).status, 409)

  const all = await runCli(host.root, 'integrations', 'list', '--json')
  assert.equal(all.status, 0, all.err)
  const expected = [
    { id: activeId, name: `Fixture ${activeId}`, running: true, screens: [], state: 'running' },
    { id: pausedId, name: `Fixture ${pausedId}`, running: false, screens: [], state: 'paused' },
  ]
  assert.deepEqual(JSON.parse(all.out), expected)

  const active = await runCli(host.root, 'integrations', 'list', '--active', '--json')
  assert.equal(active.status, 0, active.err)
  assert.deepEqual(JSON.parse(active.out), [expected[0]])
  const paused = await runCli(host.root, 'integrations', 'list', '--paused', '--json')
  assert.equal(paused.status, 0, paused.err)
  assert.deepEqual(JSON.parse(paused.out), [expected[1]])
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
  const idleClient = await Client.connect(idleHost)
  afterTest(t, () => idleClient.close())
  await idleClient.live()
  const emptyActive = await runCli(idleHost.root, 'integrations', 'list', '--active')
  assert.equal(emptyActive.status, 0, emptyActive.err)
  assert.match(emptyActive.out, /^Live host: .*\(owner epoch .+\)\nNo active integrations\.\n$/)
  const idleRows = await runCli(idleHost.root, 'integrations', 'list', '--json')
  assert.equal(idleRows.status, 0, idleRows.err)
  assert.deepEqual(JSON.parse(idleRows.out), [
    { id: idleOne, name: `Fixture ${idleOne}`, running: false, screens: [], state: 'paused' },
    { id: idleTwo, name: `Fixture ${idleTwo}`, running: false, screens: [], state: 'paused' },
  ])
  assert.equal(existsSync(idleOneMarker), false)
  assert.equal(existsSync(idleTwoMarker), false)
})

test('reviewed screen inventory attests descriptors but never serves the iframe capability or plugin contents', { timeout: 30_000 }, async t => {
  const folder = temporaryDirectory(t)
  const marker = join(folder, 'events')
  mkdirSync(join(folder, 'reviewed-window'))
  writeFileSync(join(folder, 'reviewed-window', 'window.js'), '/* fixture-only script */')
  const window = new ReviewedWindow(folder)
  const workflows = join(folder, 'workflows')
  mkdirSync(workflows)
  writeFileSync(join(workflows, 'practice.md'), '---\n{"title":"Practice","on":["press"]}\n---\nFixture-only prompt')
  writeFileSync(join(workflows, 'invalid.md'), 'Invalid workflow; must not be published as available')
  const id = 'inventory-external'
  const screen = { id: `${id}-study`, label: 'Study', line: '', keywords: [] }
  const manifest = {
    id, name: 'Reviewed fixture', line: 'not exposed', screens: [screen],
    commands: {
      [`${id}.probe`]: { description: 'private description', runs: 'host' as const, args: Type.Object({}) },
      [`${id}.missing`]: { description: 'no handler', runs: 'host' as const, args: Type.Object({}) },
    },
  }
  // A disposable reviewed module with the same descriptor that the loader hands the host. No external projects or window code run.
  const module = {
    folder: id, manifest, window, workflows, external: true,
    host: () => {
      writeFileSync(marker, 'activated')
      return { handlers: { [`${id}.probe`]: () => writeFileSync(marker, 'CALLED') }, state: () => ({ fixtureSecret: 'never part of inventory' }) }
    },
  }
  const host = await hostFor(t, { integrationFolder: [module], keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  await client.until(({ snapshot }) => Array.isArray(snapshot.schedules) && snapshot.schedules.some(row => row?.id === `${id}/practice`))
  const response = await fetch(`http://127.0.0.1:${host.port}/integrations/capabilities/${id}`, {
    headers: { authorization: `Bearer ${host.token}`, 'x-hobkin-home': encodeURIComponent(realpathSync(host.root)) },
  })
  assert.equal(response.status, 200)
  const raw = await response.text()
  assert.ok(!raw.includes(window.path))
  assert.ok(!raw.includes('fixtureSecret'))
  assert.ok(!raw.includes('private description'))
  assert.ok(!raw.includes('Fixture-only prompt'))
  assert.ok(!raw.includes(workflows))
  const reviewedReceipt = JSON.parse(raw)
  const detail = reviewedReceipt.integration
  assert.equal(detail.external, true)
  assert.deepEqual(detail.declaredScreens, [screen.id])
  assert.deepEqual(detail.screens, [screen.id])
  assert.deepEqual(detail.workflows, { declared: true, available: [`${id}/practice`] })
  assert.deepEqual(detail.commands, [
    { id: `${id}.probe`, runs: 'host', available: true },
    { id: `${id}.missing`, runs: 'host', available: false },
  ])
  assert.equal(readFileSync(marker, 'utf8'), 'activated')

  // Removed from the next admitted registry: a prior live receipt and surviving files do not resurrect it.
  await host.close()
  const replacement = await hostFor(t, { root: host.root, integrationFolder: [], keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
  const replacementClient = await Client.connect(replacement)
  afterTest(t, () => replacementClient.close())
  await replacementClient.live()
  const readReplacement = (path: string) => fetch(`http://127.0.0.1:${replacement.port}/integrations/${path}`, {
    headers: { authorization: `Bearer ${replacement.token}`, 'x-hobkin-home': encodeURIComponent(realpathSync(replacement.root)) },
  })
  const current = await (await readReplacement('list')).json()
  assert.notEqual(current.epoch, reviewedReceipt.epoch)
  assert.deepEqual(current.integrations, [])
  assert.equal((await readReplacement(`show/${id}`)).status, 404)
  assert.equal(readFileSync(marker, 'utf8'), 'activated')
})
