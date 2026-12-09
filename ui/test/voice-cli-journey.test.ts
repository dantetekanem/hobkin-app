import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { GeminiKeyStore } from '../../host/src/voice/credentials.ts'
import { VoiceBridge } from '../../host/src/voice/bridge.ts'
import { VoiceSettingsFile } from '../../host/src/voice/settings.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('public voice CLI opens the mounted overlay and reads status without starting a voice session', { timeout: 60000 }, async t => {
  const temp = temporaryDirectory(t), home = join(temp, 'home')
  const effects = { micRequests: 0, providerConnections: 0, providerHostConnections: 0, audioContexts: 0, audioFrames: 0, sessionStarts: 0, credentialReads: 0, credentialResolutions: 0 }
  const guardMethod = (target: object, key: string, count: 'credentialReads' | 'credentialResolutions' | 'providerHostConnections') => {
    const prior = Object.getOwnPropertyDescriptor(target, key)
    assert.ok(prior && typeof prior.value === 'function', `${key} is a production method`)
    Object.defineProperty(target, key, { ...prior, value: function () { effects[count]++; throw new Error(`Forbidden voice effect: ${key}`) } })
    afterTest(t, () => Object.defineProperty(target, key, prior))
  }
  // Even a regression that asks for a key or connects the provider cannot reach the user's files,
  // Keychain, `op`, network, or audio device from this fixture.
  guardMethod(GeminiKeyStore.prototype, 'detectSource', 'credentialReads')
  guardMethod(GeminiKeyStore.prototype, 'resolve', 'credentialResolutions')
  guardMethod(VoiceSettingsFile.prototype, 'readRaw', 'credentialReads')
  guardMethod(VoiceSettingsFile.prototype, 'readView', 'credentialReads')
  guardMethod(VoiceBridge.prototype, 'handleConnection', 'providerHostConnections')

  const host = await hostFor(t, { root: home, keychain: false, integrationFolder: [], scripted: { reply: () => ({ text: 'Fixture only' }) } })
  const page = mountedPage()
  const setGlobal = (key: string, value: unknown) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    afterTest(t, () => { if (prior) Object.defineProperty(globalThis, key, prior); else Reflect.deleteProperty(globalThis, key) })
  }
  const PreviousSocket = globalThis.WebSocket
  class GuardedSocket extends PreviousSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      if (String(url).includes('/voice')) { effects.providerConnections++; throw new Error('Provider socket disabled in voice journey fixture') }
      super(url, protocols)
    }
  }
  setGlobal('WebSocket', GuardedSocket)
  const sendDescriptor = Object.getOwnPropertyDescriptor(PreviousSocket.prototype, 'send')
  assert.ok(sendDescriptor && typeof sendDescriptor.value === 'function')
  Object.defineProperty(PreviousSocket.prototype, 'send', { ...sendDescriptor, value: function (this: WebSocket, data: unknown) {
    if (String(this.url).includes('/voice') && typeof data !== 'string') effects.audioFrames++
    return sendDescriptor.value.call(this, data)
  } })
  afterTest(t, () => Object.defineProperty(PreviousSocket.prototype, 'send', sendDescriptor))
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => { effects.micRequests++; throw new Error('Microphone disabled in voice journey fixture') } } } })
  afterTest(t, () => { if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator); else Reflect.deleteProperty(globalThis, 'navigator') })
  const AudioContextStub = class { constructor() { effects.audioContexts++; throw new Error('Audio disabled in voice journey fixture') } }
  setGlobal('AudioContext', AudioContextStub)
  setGlobal('webkitAudioContext', AudioContextStub)

  // Import UI modules before exposing the intentionally tiny fake DOM; CSS-only module setup
  // must not treat this scripted document as a real browser document. Onboarding reads location at import.
  setGlobal('location', { search: '' })
  setGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  setGlobal('MutationObserver', page.Observer)
  setGlobal('document', page.document)
  setGlobal('HTMLElement', class FixtureElement {})
  const prior = [hostStore.getState(), useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState()] as const
  afterTest(t, () => { hostStore.setState(prior[0], true); useView.setState(prior[1], true); useSetup.setState(prior[2], true); useTour.setState(prior[3], true); useVoice.setState(prior[4], true) })
  hostStore.setState(initialHostState, true)
  useView.setState({ screen: 'home', spotlight: false, veil: null, trail: [], previewFrom: null, previewReturn: null })
  useSetup.setState({ open: false }); useTour.setState({ open: false })
  const originalVoice = useVoice.getState()
  useVoice.setState({ open: false, settingsOpen: false, configLoaded: true, phase: 'idle', paused: false, tools: [], transcript: [], statusDetail: null, keySource: null,
    start: async () => { effects.sessionStarts++; throw new Error('Voice start disabled in voice journey fixture') },
    retry: async () => { effects.sessionStarts++; throw new Error('Voice retry disabled in voice journey fixture') },
    loadConfig: async () => { effects.credentialReads++; throw new Error('Credential load disabled in voice journey fixture') },
    saveConfig: async () => { effects.credentialReads++; throw new Error('Credential save disabled in voice journey fixture') },
  })
  page.mount('home')

  // Minimal scripted DOM for the real mountedVoiceWindow hook. The page exposes a control or drawer
  // only when its mounted Voice Mode state would render it; no button is clicked by the CLI.
  const voiceOverlay = page.element({ uiDriveOverlay: 'voice', voiceOverlay: '' })
  voiceOverlay.attrs.set('data-ui-drive-overlay', 'voice'); voiceOverlay.attrs.set('data-voice-overlay', ''); voiceOverlay.attrs.set('role', 'dialog'); voiceOverlay.parentElement = page.content()
  const voiceControls = new Map<string, ReturnType<typeof page.element>>()
  for (const op of ['start', 'end', 'pause', 'resume', 'cancel', 'interrupt', 'retry', 'settings']) {
    const node = page.element({ voiceControl: op }); node.attrs.set('data-voice-control', op); node.parentElement = voiceOverlay
    const matches = node.matches.bind(node)
    node.matches = selector => selector === 'button' || matches(selector)
    voiceControls.set(op, node)
  }
  const voiceDrawer = page.element({ voiceSettingsDrawer: '' })
  voiceDrawer.attrs.set('data-voice-settings-drawer', ''); voiceDrawer.parentElement = voiceOverlay
  const cover = page.element({ uiDriveOverlay: 'dialog' })
  cover.attrs.set('data-ui-drive-overlay', 'dialog'); cover.attrs.set('data-open', ''); cover.attrs.set('role', 'dialog'); cover.parentElement = page.content()
  let absentMount = false, covered = false
  const queryBeforeVoice = page.document.querySelectorAll.bind(page.document)
  Object.defineProperty(page.document, 'querySelectorAll', { configurable: true, value: (selector: string) => {
    const state = useVoice.getState()
    const activeOverlay: Element[] = !absentMount && state.open && voiceOverlay.isConnected ? [voiceOverlay as unknown as Element] : []
    const activeCover: Element[] = covered && cover.isConnected ? [cover as unknown as Element] : []
    const controls = activeOverlay.length ? [...voiceControls.values()].filter(node => state.phase === 'idle' ? ['start', 'end', 'settings'].includes(node.dataset.voiceControl!) : state.phase === 'listening' ? ['end', 'pause', 'settings'].includes(node.dataset.voiceControl!) : false) : []
    if (selector === '[data-voice-overlay]') return activeOverlay
    if (selector === '[data-voice-overlay] [data-voice-settings-drawer]') return activeOverlay.length && state.settingsOpen ? [voiceDrawer] : []
    const control = /^\[data-voice-overlay\] \[data-voice-control="([a-z]+)"\]$/.exec(selector)
    if (control) return controls.filter(node => node.dataset.voiceControl === control[1])
    if (selector === '[data-voice-overlay] [data-voice-preset]') return []
    const base = [...queryBeforeVoice(selector)]
    if (selector.includes('[data-ui-drive-overlay]')) base.push(...activeOverlay, ...activeCover)
    if ((selector.includes('[role="dialog"]') || selector.includes('[role="alertdialog"]')) && activeCover.length) base.push(...activeCover)
    return base
  } })

  const connection = new HostConnection({
    discover: async () => ({ url: host.url, token: host.token }),
    createSocket: url => new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[]) as unknown as SocketLike,
    onMessage: message => hostStore.setState(state => applyHostMessage(state, message), true),
    onLink: link => hostStore.setState(state => applyLink(state, link), true),
    createUiDrive: () => createMountedUiDrive(page.document),
  })
  afterTest(t, () => connection.stop())
  connection.start()
  await new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => reject(Error('Scripted window did not become live')), 5000)
    const unsubscribe = hostStore.subscribe(state => {
      if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected') { clearTimeout(deadline); unsubscribe(); resolve() }
    })
    if (isLive(hostStore.getState()) && hostStore.getState().snapshotReady) { clearTimeout(deadline); unsubscribe(); resolve() }
  })

  const env = { HOME: temp, XDG_CONFIG_HOME: join(temp, 'xdg'), HOBKIN_HOME: home, PI_CODING_AGENT_DIR: join(temp, 'pi', 'agent'), HOBKIN_TURN: '', PATH: process.env.PATH ?? '', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }
  const run = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args, '--json', '--home', home], { cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, stdout, stderr }))
  })
  const json = async (...args: string[]) => {
    const result = await run(...args)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    return JSON.parse(result.stdout)
  }
  const opened = await json('open', 'voice')
  assert.equal(opened.view.voice.op, 'open')
  assert.equal(opened.view.voice.phase, 'idle')
  assert.equal(opened.view.overlay, 'voice')
  assert.equal(useVoice.getState().open, true)
  const settings = await json('voice', 'settings')
  assert.equal(settings.view.voice.status, 'applied')
  assert.equal(settings.view.voice.settings, true)
  assert.equal(voiceDrawer.isConnected, true)
  const status = await json('voice', 'status')
  assert.equal(status.view.voice.status, 'observed')
  assert.equal(status.view.voice.phase, 'idle')
  assert.equal(status.view.voice.settings, true)
  const stored = await json('voice', 'settings', 'get')
  assert.equal(stored.status, 'ok')
  assert.equal(stored.settings.credentials.savedKey, false)
  assert.equal(stored.settings.credentials.savedReference, false)
  assert.ok(!JSON.stringify(stored).includes('apiKey'))
  const start = await json('voice', 'start')
  assert.equal(start.view.voice.status, 'human-handoff')
  assert.ok(start.view.voice.controls.includes('start'))
  assert.equal(start.view.voice.phase, 'idle')

  // A stale app route, an intervening modal, and a missing rendered overlay must never attest
  // a store value like `listening` as evidence that voice is actually mounted or ready.
  useVoice.setState({ phase: 'listening', paused: false })
  useView.setState({ screen: 'settings' })
  let refused = await run('voice', 'status')
  assert.notEqual(refused.status, 0); assert.equal(refused.stdout, '')
  useView.setState({ screen: 'home' })
  covered = true
  refused = await run('voice', 'status')
  assert.notEqual(refused.status, 0); assert.equal(refused.stdout, '')
  covered = false
  absentMount = true
  refused = await run('voice', 'status')
  assert.notEqual(refused.status, 0); assert.equal(refused.stdout, '')
  // With no active store state either, status is explicitly closed rather than ready/active.
  useVoice.setState({ open: false, phase: 'idle', settingsOpen: false })
  refused = await run('voice', 'status')
  assert.equal(refused.status, 0, refused.stderr)
  const closed = JSON.parse(refused.stdout)
  assert.equal(closed.view.voice.phase, 'closed')
  assert.equal(closed.view.voice.status, 'observed')
  assert.deepEqual(closed.view.voice.controls, [])

  assert.deepEqual(effects, { micRequests: 0, providerConnections: 0, providerHostConnections: 0, audioContexts: 0, audioFrames: 0, sessionStarts: 0, credentialReads: 0, credentialResolutions: 0 })
  assert.equal(originalVoice.open, false, 'fixture began from a closed Voice Mode state')
})
