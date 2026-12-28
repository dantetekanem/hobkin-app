import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createStore } from 'zustand/vanilla'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const isolatedProcess = 'HOBKIN_ST05_ROUNDTRIP_ISOLATED'

// It runs the real CLI again and again, one after another, and nearly all of its time is those runs. On a busy Mac they take
// longer than 80 seconds, so it has the time CI gives a test.
test('ST-05 per-screen defaults round-trip through live CLI, owning stores, close/reopen, temporary overrides and hidden integration pins', { timeout: 120_000 }, async t => {
  if (process.env[isolatedProcess] !== '1') {
    const child = await new Promise<{ code: number; out: string; err: string }>(resolve => {
      execFile(process.execPath, ['test', fileURLToPath(import.meta.url)], {
        timeout: 110_000,
        env: { ...process.env, [isolatedProcess]: '1' },
      }, (error, out, err) => resolve({ code: error ? 1 : 0, out, err }))
    })
    assert.equal(child.code, 0, `${child.out}\n${child.err}`)
    return
  }

  const temp = temporaryDirectory(t), home = join(temp, 'home')
  for (const [key, value] of Object.entries({ HOME: temp, HOBKIN_HOME: home })) {
    const prior = process.env[key]; process.env[key] = value
    afterTest(t, () => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  const host = await hostFor(t, { root: home, keychain: false, integrationFolder: [] })
  const path = join(home, 'ui-settings.json')
  writeFileSync(path, JSON.stringify({ screensOutOfMenu: ['hidden-pin-screen'] }), { mode: 0o600 })

  const store = createStore(() => initialHostState)
  const page = mountedPage()
  const connection = new HostConnection({
    discover: async () => ({ url: host.url, token: host.token }),
    createSocket: url => new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[]) as unknown as SocketLike,
    onMessage: message => store.setState(applyHostMessage(store.getState(), message), true),
    onLink: link => store.setState(applyLink(store.getState(), link), true),
    createUiDrive: async () => (await import('../src/app/ui-drive-window.ts')).createMountedUiDrive(page.document),
  })
  const storage = new Map<string, string>([['hobkin-ui-settings-home', home], [`hobkin-ui-settings-sync:${home}`, JSON.stringify({ migrate: false, paths: [] })]])
  const memoryStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) }
  Object.assign(page.document.defaultView!, { localStorage: memoryStorage, sessionStorage: memoryStorage })
  for (const [key, value] of Object.entries({
    location: { search: '' },
    window: page.document.defaultView,
    localStorage: memoryStorage,
    sessionStorage: memoryStorage,
    MutationObserver: page.Observer,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: clearTimeout,
    __hobkinHost: { store, connection, holds: 0 },
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    afterTest(t, () => { if (prior) Object.defineProperty(globalThis, key, prior); else Reflect.deleteProperty(globalThis, key) })
  }

  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  const { useSettings } = await import('../src/features/settings/store.ts')
  const { useReviewOrder } = await import('../src/features/work/review-order.ts')
  const { panelPreferences, bindPanelLayout } = await import('../src/features/review/state/panel-preferences.ts')
  const { useRoutines } = await import('../src/features/routines/store.ts')
  const { blockOpen } = await import('../src/features/agent-activity/blocks.ts')
  const { startFileSettings } = await import('../src/features/settings/start-file-sync.ts')
  const { setWindowParts, windowParts } = await import('../src/integration/registry.ts')
  const { defineIntegration } = await import('#shared/integration/manifest.ts')
  const { Puzzle } = await import('lucide-react')
  const { openIntegration } = await import('../src/app/integration-window.ts')
  await import('../src/app/ui-drive-window.ts')

  const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page.document })
  afterTest(t, () => { if (priorDocument) Object.defineProperty(globalThis, 'document', priorDocument); else Reflect.deleteProperty(globalThis, 'document') })

  useView.setState({ screen: 'home', spotlight: false, veil: null, trail: [] })
  useSetup.setState({ open: false }); useTour.setState({ open: false }); useVoice.setState({ open: false })
  page.mount('home')

  let stopFile = startFileSettings()
  afterTest(t, () => stopFile())
  afterTest(t, () => connection.stop())
  connection.start()
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { stop(); reject(Error('fixture socket did not become live')) }, 5000)
    const stop = store.subscribe(state => { if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected') { clearTimeout(timeout); stop(); resolve() } })
  })

  const run = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>(resolve => {
    execFile(process.execPath, [cli, ...args, '--home', home, '--json'], { cwd: temp, timeout: 15_000, env: { HOME: temp, HOBKIN_HOME: home, PATH: process.env.PATH ?? '' } }, (error, out, err) => resolve({ code: error ? 1 : 0, out, err }))
  })
  const ok = async (...args: string[]) => {
    const r = await run(...args)
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.err}`)
    return JSON.parse(r.out)
  }
  const rev = async () => (await ok('settings', 'revision')).version as string

  let version = await rev()
  const setAndCheck = async (key: string, value: string, expected: unknown) => {
    const saved = await ok('settings', 'set', key, value, '--if-version', version)
    assert.equal(saved.status, 'saved')
    assert.deepEqual(saved.window, { status: 'applied', version: saved.version })
    version = saved.version
    const live = await ok('settings', 'get', key, '--live')
    assert.deepEqual(live.window, { status: 'applied', value: expected })
    assert.equal(version, hash(readFileSync(path)))
    return saved
  }
  const resetAndCheck = async (key: string, expectedLive: unknown) => {
    const saved = await ok('settings', 'reset', key, '--if-version', version)
    assert.equal(saved.status, 'saved')
    assert.deepEqual(saved.window, { status: 'applied', version: saved.version })
    version = saved.version
    const live = await ok('settings', 'get', key, '--live')
    assert.equal(live.status, 'unset')
    assert.deepEqual(live.window, { status: 'applied', value: expectedLive })
    return saved
  }

  // 1. openByDefault: each group independent, plus temporary per-block override leaves saved default intact.
  await setAndCheck('openByDefault.change', 'true', true)
  assert.deepEqual(useSettings.getState().openByDefault, { change: true, shell: false, looks: false, other: false })
  await setAndCheck('openByDefault.shell', 'true', true)
  assert.deepEqual(useSettings.getState().openByDefault, { change: true, shell: true, looks: false, other: false })
  await setAndCheck('openByDefault.looks', 'true', true)
  await setAndCheck('openByDefault.other', 'true', true)
  assert.deepEqual(useSettings.getState().openByDefault, { change: true, shell: true, looks: true, other: true })
  assert.equal(blockOpen(null, { open: false, turn: 0 }, { byDefault: useSettings.getState().openByDefault.change, since: 0 }), true)
  // A temporary per-block close overrides just that block without mutating saved openByDefault.change.
  assert.equal(blockOpen({ open: false, turn: 0 }, { open: false, turn: 0 }, { byDefault: useSettings.getState().openByDefault.change, since: 0 }), false)
  assert.equal(useSettings.getState().openByDefault.change, true)

  // 2. Review defaults: reviewView, reviewGraphFlow, reviewOrder, and all four reviewPanel settings.
  await setAndCheck('reviewView', 'code', 'code')
  assert.equal(useSettings.getState().reviewView, 'code')
  await setAndCheck('reviewGraphFlow', 'top-to-bottom', 'top-to-bottom')
  assert.equal(useSettings.getState().reviewGraphFlow, 'top-to-bottom')
  await setAndCheck('reviewOrder', 'newest', 'newest')
  assert.equal(useReviewOrder.getState().order, 'newest')
  const memory = createStore(() => ({ panelShare: null as number | null, splitDiff: false, panelPinned: false, reviewMode: 'story' as 'story' | 'roam' }))
  const unbindPanel = bindPanelLayout(memory as unknown as Parameters<typeof bindPanelLayout>[0])
  afterTest(t, unbindPanel)
  await setAndCheck('reviewPanel.panelShare', '0.55', 0.55)
  await setAndCheck('reviewPanel.splitDiff', 'true', true)
  await setAndCheck('reviewPanel.panelPinned', 'true', true)
  await setAndCheck('reviewPanel.reviewMode', 'roam', 'roam')
  assert.deepEqual(panelPreferences.getState(), { panelShare: 0.55, splitDiff: true, panelPinned: true, reviewMode: 'roam' })
  assert.deepEqual(memory.getState(), { panelShare: 0.55, splitDiff: true, panelPinned: true, reviewMode: 'roam' })
  // Sibling openByDefault and screensOutOfMenu stayed intact.
  assert.deepEqual(useSettings.getState().screensOutOfMenu, ['hidden-pin-screen'])

  // 3. Conversation width (and out-of-range refusal).
  await setAndCheck('conversationWidth', '540', 540)
  assert.equal(useView.getState().conversationWidth, 540)
  assert.notEqual((await run('settings', 'set', 'conversationWidth', '359', '--if-version', version)).code, 0)
  assert.notEqual((await run('settings', 'set', 'conversationWidth', '721', '--if-version', version)).code, 0)
  assert.equal(useView.getState().conversationWidth, 540)

  // 4. Routines view and each independent group choice.
  await setAndCheck('routines.view', 'week', 'week')
  await setAndCheck('routines.groups.daily', 'true', true)
  await setAndCheck('routines.groups.weekly', 'false', false)
  await setAndCheck('routines.groups.monthly', 'true', true)
  await setAndCheck('routines.groups.once', 'false', false)
  await setAndCheck('routines.groups.annual', 'true', true)
  assert.equal(useRoutines.getState().view, 'week')
  assert.deepEqual(useRoutines.getState().groups, { daily: true, weekly: false, monthly: true, once: false, annual: true })

  // 5. Close/reopen file sync: reset local in-memory stores to defaults, then remount startFileSettings and verify full hydration.
  stopFile()
  useSettings.setState({ openByDefault: { change: false, shell: false, looks: false, other: false }, reviewView: 'graph', reviewGraphFlow: 'left-to-right', screensOutOfMenu: [] })
  useReviewOrder.getState().choose('easiest')
  useView.getState().resizeConversation(460)
  useRoutines.setState({ view: 'all', groups: {} })
  panelPreferences.setState({ panelShare: null, splitDiff: false, panelPinned: false, reviewMode: 'story' }, true)
  const hydrated = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(Error('ST-05 stores did not hydrate after reopen')) }, 5000)
    const off = useRoutines.subscribe(s => { if (s.view === 'week' && s.groups.annual === true) { clearTimeout(timer); off(); resolve() } })
  })
  stopFile = startFileSettings()
  await hydrated
  assert.deepEqual(useSettings.getState().openByDefault, { change: true, shell: true, looks: true, other: true })
  assert.equal(useSettings.getState().reviewView, 'code')
  assert.equal(useSettings.getState().reviewGraphFlow, 'top-to-bottom')
  assert.equal(useReviewOrder.getState().order, 'newest')
  assert.deepEqual(panelPreferences.getState(), { panelShare: 0.55, splitDiff: true, panelPinned: true, reviewMode: 'roam' })
  assert.equal(useView.getState().conversationWidth, 540)
  assert.equal(useRoutines.getState().view, 'week')
  assert.deepEqual(useRoutines.getState().groups, { daily: true, weekly: false, monthly: true, once: false, annual: true })
  assert.deepEqual(useSettings.getState().screensOutOfMenu, ['hidden-pin-screen'])

  // 6. Opening a hidden integration screen does not re-pin it in screensOutOfMenu.
  const hiddenRes = await ok('settings', 'get', 'screensOutOfMenu')
  assert.equal(hiddenRes.status, 'unsupported')
  assert.match(String(hiddenRes.reason ?? hiddenRes.message ?? ''), /integrations menu show\|hide/)
  assert.notEqual((await run('settings', 'set', 'screensOutOfMenu', '[]', '--if-version', version)).code, 0)
  const prevParts = windowParts()
  const hiddenScreen = { id: 'hidden-pin-screen', label: 'Hidden Screen', line: 'Fixture', keywords: [] }
  const fixturePart = { manifest: defineIntegration({ id: 'fixture-ext', name: 'Fixture', line: 'Fixture', commands: {}, screens: [hiddenScreen] }), unknown: null, sample: () => null, screens: [{ id: hiddenScreen.id, component: () => null, icon: Puzzle }] }
  setWindowParts([...prevParts, fixturePart])
  const prevCatalog = store.getState().integrationCatalog
  store.setState({ integrationCatalog: [...(prevCatalog ?? []), { id: 'fixture-ext', running: true, name: 'Fixture', line: 'Fixture' }] })
  afterTest(t, () => { setWindowParts(prevParts); store.setState({ integrationCatalog: prevCatalog }) })
  const landing = openIntegration('fixture-ext', 'hidden-pin-screen', (node): node is HTMLElement => Boolean(node))
  assert.ok(landing, 'hidden integration screen is still openable')
  page.mount('hidden-pin-screen')
  assert.equal(useView.getState().screen, 'hidden-pin-screen')
  assert.deepEqual(useSettings.getState().screensOutOfMenu, ['hidden-pin-screen'], 'opening a hidden integration screen keeps its pin hidden')
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).screensOutOfMenu, ['hidden-pin-screen'])
  useView.getState().closePartScreen()
  page.mount('home')

  // 7. Reset keys back to defaults and confirm sibling preservation.
  await resetAndCheck('openByDefault.change', false)
  assert.equal(useSettings.getState().openByDefault.shell, true, 'resetting one openByDefault group keeps siblings')
  await resetAndCheck('reviewPanel.panelShare', null)
  assert.equal(panelPreferences.getState().splitDiff, true, 'resetting panelShare keeps sibling reviewPanel fields')
  await resetAndCheck('conversationWidth', 460)
  await resetAndCheck('routines.groups.daily', null)
  assert.equal(useRoutines.getState().groups.weekly, false, 'resetting one routine group keeps siblings')
  await resetAndCheck('routines.view', 'all')
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).screensOutOfMenu, ['hidden-pin-screen'])
})
