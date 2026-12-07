import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkArguments, commandDefinition } from '#shared/commands/registry.ts'
import type { HostMessage } from '#shared/protocol/messages.ts'
import { applyHostMessage, applyLink, initialHostState } from '../../ui/src/lib/host/state.ts'
import { Unavailable } from '../src/commands.ts'
import { ReviewedWindow } from '../src/reviewed-window.ts'
import { StateSync } from '../src/state-sync.ts'
import { afterTest, Client, fakeModelAccess, hostFor, temporaryDirectory } from './support.ts'

const toggle = 'integrations.setRunning'
const entry = { id: 'notes', name: 'Notes', line: 'Local notes', running: true }
const screen = { id: 'notes-page', label: 'Notes', line: 'Local notes', keywords: [] }
const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null, snapshot: null }

test('only the user can set an integration running, by manifest id and boolean', () => {
  assert.equal(commandDefinition(toggle)?.runs, 'host')
  assert.ok(!commandDefinition(toggle)?.hobkin)
  assert.deepEqual(checkArguments(toggle, { id: 'notes', running: true }), { ok: true })
  for (const args of [{ id: 'Notes', running: true }, { id: 'notes' }, { id: 'notes', running: 'false' }, { id: 'notes', running: true, path: 'x' }]) {
    assert.equal(checkArguments(toggle, args).ok, false)
  }
})

test('catalog and reviewed screens travel on resets and changes; a pause drops the slice without a reconnect', () => {
  const peer = { id: 'calendar', name: 'Calendar', line: 'Local events', running: true }
  const up = { ...facts, reviewedScreens: [{ ...screen, integration: 'notes', url: 'http://127.0.0.1:12345/notes' }], integrationCatalog: [entry, peer], slices: { notes: { lines: 2 }, calendar: { events: 1 } } }
  const sync = new StateSync(up)
  const hello: HostMessage = { type: 'hello', protocol: 1, home: '/test', model: 'scripted', owner: facts.owner, signIn: facts.signIn, models: null, viewState: null, reviewedScreens: up.reviewedScreens }
  const first = applyHostMessage(applyHostMessage(initialHostState, hello), sync.full())
  assert.deepEqual(first.reviewedScreens, up.reviewedScreens)
  assert.deepEqual(first.integrationCatalog, up.integrationCatalog)
  assert.equal(sync.update(structuredClone(up)), null, 'no unchanged lists are republished')

  const paused = { ...up, reviewedScreens: [], integrationCatalog: [{ ...entry, running: false }, peer], slices: { calendar: up.slices.calendar } }
  const change = sync.update(paused)!
  assert.ok(!change.reset, 'a pause leaves the rest of the window intact')
  const down = applyHostMessage(first, change)
  assert.deepEqual(down.integrationCatalog, paused.integrationCatalog)
  assert.deepEqual(down.reviewedScreens, [])
  assert.deepEqual(down.slices, paused.slices)
  assert.equal(down.slices.calendar, first.slices.calendar, 'another part keeps its own slice')
  assert.deepEqual(applyHostMessage(down, { type: 'state', rev: 3, slices: up.slices }).slices, paused.slices, 'late state from a paused part stays out')
  const resumed = applyHostMessage(down, sync.update(up)!)
  assert.deepEqual(resumed.slices, up.slices)
  assert.deepEqual(resumed.reviewedScreens, up.reviewedScreens)
  assert.deepEqual(resumed.integrationCatalog, up.integrationCatalog)

  const offline = applyLink(down, 'lost')
  assert.equal(offline.integrationCatalog, down.integrationCatalog, 'disconnection must not re-enable paused contributions')
  assert.equal(applyHostMessage(offline, hello).integrationCatalog, down.integrationCatalog)
  assert.equal(applyHostMessage(offline, { ...hello, home: '/other' }).integrationCatalog, null)
  // A host from before controls sends reviewed windows only in hello and does not send a catalog.
  const legacy = applyHostMessage(applyHostMessage(offline, hello), new StateSync(facts).full())
  assert.equal(legacy.integrationCatalog, null)
  assert.deepEqual(legacy.reviewedScreens, up.reviewedScreens)
})

test('a connected window pauses and resumes an admitted folder, including its reviewed page', async (t) => {
  const path = temporaryDirectory(t)
  mkdirSync(join(path, 'reviewed-window'))
  writeFileSync(join(path, 'reviewed-window', 'window.js'), '')
  const host = await hostFor(t, { integrationFolder: [{
    folder: 'notes', manifest: { ...entry, commands: {}, screens: [screen] }, window: new ReviewedWindow(path),
    host: ctx => {
      ctx.changed() // Factories may notify before the initial host state publisher exists.
      return { state: () => ({ lines: 2 }), beforeCommand: call => { if (call.name === toggle) throw new Unavailable('Cannot turn myself off') } }
    },
  }] })
  const window = await Client.connect(host)
  afterTest(t, () => window.close())
  await window.live()
  const state = () => window.received.reduce(applyHostMessage, initialHostState)
  assert.deepEqual(state().integrationCatalog, [entry])
  assert.equal(state().reviewedScreens?.length, 1)
  assert.match(state().reviewedScreens![0]!.url, new RegExp(`^http://127\\.0\\.0\\.1:${host.port}/`))
  for (const running of [false, true]) {
    assert.deepEqual(await window.run(toggle, { id: 'notes', running }), { id: 'notes', running })
    assert.deepEqual(state().integrationCatalog, [{ ...entry, running }])
    assert.equal(state().reviewedScreens?.length, running ? 1 : 0)
    assert.deepEqual(state().slices.notes, running ? { lines: 2 } : undefined)
  }
})

test('a host without a live owner refuses to change the integration preference', async (t) => {
  const host = await hostFor(t, { live: true, access: async () => fakeModelAccess().access, integrationFolder: [{ folder: 'notes', manifest: { ...entry, commands: {}, screens: [] } }] })
  const window = await Client.connect(host)
  afterTest(t, () => window.close())
  const outcome = await window.command(toggle, { id: 'notes', running: false })
  assert.equal(!outcome.ok && outcome.error.code, 'unavailable')
  assert.deepEqual(window.received.reduce(applyHostMessage, initialHostState).integrationCatalog, [entry])
})
