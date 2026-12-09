import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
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
const isolatedProcess = 'HOBKIN_SETTINGS_SOUND_PUBLIC_ISOLATED'

test('public sound preview dispatch: passive reads stay silent and only the exact explicit route reaches Sound', { timeout: 90000 }, async t => {
  // Keep the production sound module, its singleton settings store and the authenticated host socket in
  // one clean module graph; another test may have imported the singleton with its own browser fixture.
  if (process.env[isolatedProcess] !== '1') {
    const child = await new Promise<{ code: number; out: string; err: string }>(resolve => {
      execFile(process.execPath, ['test', fileURLToPath(import.meta.url)], {
        timeout: 70_000,
        env: { ...process.env, [isolatedProcess]: '1' },
      }, (error, out, err) => resolve({ code: error ? 1 : 0, out, err }))
    })
    assert.equal(child.code, 0, `${child.out}\n${child.err}`)
    return
  }

  const temp = temporaryDirectory(t), home = join(temp, 'home')
  for (const [key, value] of Object.entries({ HOME: temp, HOBKIN_HOME: home })) {
    const prior = process.env[key]
    process.env[key] = value
    afterTest(t, () => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  const host = await hostFor(t, { root: home, keychain: false, integrationFolder: [], scripted: { reply: () => ({ text: 'Fixture' }) } })
  const settingsPath = join(home, 'ui-settings.json')
  writeFileSync(settingsPath, JSON.stringify({ sound: true, soundStyle: 'basic' }), { mode: 0o600 })

  const page = mountedPage()
  const storage = new Map<string, string>([
    ['hobkin-ui-settings-home', home],
    [`hobkin-ui-settings-sync:${home}`, JSON.stringify({ migrate: false, paths: [] })],
  ])
  const memoryStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  }
  Object.assign(page.document.defaultView!, { localStorage: memoryStorage, sessionStorage: memoryStorage })

  // The page gets a silent Web Audio stand-in. Its only observable effects are context creation,
  // resume and oscillator starts; nothing is sent to speakers or to an operating-system device.
  let contexts = 0, resumes = 0
  const scheduled: number[] = []
  const listeners = new Map<string, () => void>()
  const param = () => ({ setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} })
  const AudioContextFixture = function AudioContextFixture() {
    contexts += 1
    const audio = {
      state: 'suspended', currentTime: 1, destination: {},
      resume: () => { resumes += 1; audio.state = 'running'; return Promise.resolve() },
      close: () => { audio.state = 'closed'; return Promise.resolve() },
      createOscillator: () => ({ type: 'sine', frequency: param(), connect() {}, start: (at: number) => scheduled.push(at), stop() {} }),
      createGain: () => ({ gain: param(), connect() {} }),
    }
    return audio
  }
  const globals = ['window', 'localStorage', 'sessionStorage', 'location', 'document', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame', '__hobkinHost', 'AudioContext', 'addEventListener', 'removeEventListener'] as const
  const descriptors = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  const restoreGlobals = () => {
    for (const key of globals) {
      const prior = descriptors.get(key)
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
  afterTest(t, restoreGlobals)
  Object.assign(globalThis, {
    window: page.document.defaultView, localStorage: memoryStorage, sessionStorage: memoryStorage,
    location: { search: '' }, AudioContext: AudioContextFixture,
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  })

  // Match the real, committed Settings > Sound card and its enabled native preview button. The
  // mounted reader below still owns all selector, visibility, connection and geometry checks.
  page.mount('settings')
  const query = page.document.querySelector.bind(page.document)
  Object.defineProperty(page.document, 'querySelector', { configurable: true, value: (selector: string) =>
    selector === '[data-active-canvas-screen="settings"]' && page.mounted() === 'settings' ? query('[data-active-canvas-screen]') : query(selector) })
  const queryAll = page.document.querySelectorAll.bind(page.document)
  Object.defineProperty(page.document, 'querySelectorAll', { configurable: true, value: (selector: string) =>
    selector === '[data-active-canvas-screen="settings"]' && page.mounted() === 'settings' ? [query('[data-active-canvas-screen]')] : queryAll(selector) })
  const main = query('[data-active-canvas-screen]') as unknown as ReturnType<typeof page.element>
  const settingsRoot = page.element({ settingsRoot: '' })
  settingsRoot.parentElement = page.content() as unknown as ReturnType<typeof page.element>
  const soundCard = page.element()
  soundCard.attrs.set('aria-label', 'Sound')
  soundCard.parentElement = settingsRoot
  const button = page.element()
  button.attrs.set('data-sound-preview', '')
  button.parentElement = soundCard
  soundCard.querySelectorAll = selector => selector === 'button[data-sound-preview]' ? [button] : []
  settingsRoot.querySelectorAll = selector => selector === 'section[aria-label]' ? [soundCard] : []
  const mainQueryAll = main.querySelectorAll
  main.querySelectorAll = selector => selector === '[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]'
    ? [settingsRoot] : mainQueryAll(selector)
  assert.equal(button.disabled, false, 'the native Sound preview control is enabled')

  // Import the real window dispatcher before exposing the tiny DOM globally, as in the existing
  // authenticated settings fixture; then bind this fixture to the real socket-backed singleton.
  const store = createStore(() => initialHostState)
  const connection = new HostConnection({
    discover: async () => ({ url: host.url, token: host.token }),
    createSocket: url => new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[]) as unknown as SocketLike,
    onMessage: message => store.setState(applyHostMessage(store.getState(), message), true),
    onLink: link => store.setState(applyLink(store.getState(), link), true),
    createUiDrive: async () => (await import('../src/app/ui-drive-window.ts')).createMountedUiDrive(page.document),
  })
  Object.defineProperty(globalThis, '__hobkinHost', { configurable: true, value: { store, connection, holds: 0 } })
  await import('../src/app/ui-drive-window.ts')
  for (const [key, value] of Object.entries({
    window: page.document.defaultView, localStorage: memoryStorage, sessionStorage: memoryStorage,
    location: { search: '' }, MutationObserver: page.Observer,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
    document: page.document,
  })) Object.defineProperty(globalThis, key, { configurable: true, value })

  const { hostStore } = await import('../src/lib/host/client.ts')
  assert.equal(hostStore, store, 'the production client must use the authenticated fixture socket')
  const { useView } = await import('../src/app/view-store.ts')
  const previousView = useView.getState()
  useView.setState({ screen: 'settings', settingsReturn: 'home' })
  afterTest(t, () => useView.setState(previousView, true))
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  const previousSetup = useSetup.getState(), previousTour = useTour.getState(), previousVoice = useVoice.getState()
  useSetup.setState({ open: false }); useTour.setState({ open: false }); useVoice.setState({ open: false })
  afterTest(t, () => { useSetup.setState(previousSetup, true); useTour.setState(previousTour, true); useVoice.setState(previousVoice, true) })
  const { useSettings } = await import('../src/features/settings/store.ts')
  const previousSettings = useSettings.getState()
  afterTest(t, () => useSettings.setState(previousSettings, true))
  const { startFileSettings } = await import('../src/features/settings/start-file-sync.ts')
  const soundHydrated = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { stop(); reject(Error('fixture settings did not hydrate')) }, 5000)
    const stop = useSettings.subscribe(state => {
      if (state.sound) { clearTimeout(timeout); stop(); resolve() }
    })
  })
  const stopFile = startFileSettings()
  afterTest(t, stopFile)
  afterTest(t, () => connection.stop())
  connection.start()
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { stop(); reject(Error('fixture socket did not become live')) }, 5000)
    const stop = store.subscribe(state => {
      if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected') { clearTimeout(timeout); stop(); resolve() }
    })
  })
  await soundHydrated

  const run = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>(resolve => {
    execFile(process.execPath, [cli, ...args, '--home', home, '--json'], {
      cwd: temp, timeout: 15000, env: { HOME: temp, HOBKIN_HOME: home, PATH: process.env.PATH ?? '' },
    }, (error, out, err) => resolve({ code: error ? 1 : 0, out, err }))
  })
  const success = async (...args: string[]) => {
    const result = await run(...args)
    assert.equal(result.code, 0, `${args.join(' ')}: ${result.err}`)
    return JSON.parse(result.out)
  }
  const quiet = () => { assert.equal(contexts, 0, 'passive and remote reads must not create or unlock audio'); assert.equal(scheduled.length, 0, 'passive reads must not schedule tones') }

  const state = await success('ui', 'state')
  assert.equal(state.view.screen, 'settings')
  assert.equal(Object.hasOwn(state.view, 'settings'), false)
  quiet()
  const read = await success('settings', 'get', 'sound', '--live')
  assert.equal(read.window.status, 'applied')
  assert.equal(read.window.value, true)
  quiet()

  const awaiting = await success('settings', 'sound', 'preview')
  assert.deepEqual(awaiting.view.settings, {
    kind: 'sound-preview', status: 'applied',
    preview: { cue: 'chime', outcome: 'awaiting-user', reason: 'audio-activation' },
  })
  assert.equal(contexts, 0, 'a remote explicit request cannot create or enable an audio context')
  assert.equal(scheduled.length, 0)

  // Only a page gesture enables the silent context. The next exact CLI action traverses the
  // authenticated host request, production mounted reader, enabled native control and player.
  listeners.get('pointerdown')?.()
  assert.equal(contexts, 1)
  assert.equal(resumes, 1)
  const played = await success('settings', 'sound', 'preview')
  assert.deepEqual(played.view.settings, {
    kind: 'sound-preview', status: 'applied',
    preview: { cue: 'chime', outcome: 'played', reason: 'scheduled' },
  })
  assert.ok(scheduled.length > 0, 'the permitted preview reached the silent sink')
  const afterPreview = scheduled.length

  const wrongRoute = await run('settings', 'preview')
  assert.notEqual(wrongRoute.code, 0, 'a non-preview route is rejected by CLI grammar')
  assert.equal(wrongRoute.out, '')
  assert.equal(scheduled.length, afterPreview, 'a wrong route cannot dispatch or play')
})
