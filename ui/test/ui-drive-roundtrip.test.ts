import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import type { UiDriveView } from '#shared/protocol/ui-drive.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

/** A tiny mounted document, not a drive port: CSS selectors, hit tests, geometry and owner identity
 * are consumed by the production mounted reader. Only rendering/painting and DOM events are simulated. */
function mountedPage() {
  interface Node {
    dataset: Record<string, string>; selectors: Map<string, Node>; attrs: Map<string, string>
    disabled: boolean; isConnected: boolean; parentElement: null; firstElementChild: Node | null
    ownerDocument: EventTarget; querySelector(s: string): Node | null; querySelectorAll(s: string): (Node | undefined)[]
    getAttribute(s: string): string | null; hasAttribute(s: string): boolean; matches(): boolean; closest(): null
    contains(other: unknown): boolean; getBoundingClientRect(): object; getClientRects(): object[]
  }
  const page = new EventTarget()
  const window = new EventTarget()
  const watchers = new Set<() => void>()
  const changed = () => watchers.forEach(watch => watch())
  const rect = { top: 0, left: 0, bottom: 20, right: 20 }
  let mounted = 'home'
  let hit: Node
  function element(dataset: Record<string, string> = {}): Node {
    const selectors = new Map<string, Node>()
    const attrs = new Map<string, string>()
    const node = {
      dataset, selectors, attrs, disabled: false, isConnected: true, parentElement: null, firstElementChild: null as Node | null,
      ownerDocument: page,
      querySelector: (s: string) => selectors.get(s) ?? null,
      querySelectorAll: (s: string) => selectors.has(s) ? [selectors.get(s)] : [],
      getAttribute: (s: string) => attrs.get(s) ?? null,
      hasAttribute: (s: string) => attrs.has(s),
      matches: () => false,
      closest: () => null,
      contains: (other: unknown) => node === other || node.firstElementChild === other,
      getBoundingClientRect: () => { hit = node; return rect },
      getClientRects: () => [rect],
    }
    return node
  }
  const main = element({ activeCanvasScreen: mounted })
  let section = element({ canvasScreen: mounted })
  let content = element()
  const nav = element()
  const work = element()
  for (const label of ['Home', 'Reports', 'Routines', 'Action Items', 'Work']) nav.selectors.set(`button[aria-label="${label}"]`, label === 'Work' ? work : element())
  main.selectors.set('[data-screen-menu] nav[aria-label="Screens"]', nav)
  const body = element()
  const dialog = element()
  let showDialog = false
  Object.assign(window, { innerWidth: 100, innerHeight: 100, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible' }) })
  const document = Object.assign(page, {
    defaultView: window, visibilityState: 'visible', body, documentElement: body, activeElement: body,
    getElementById: () => null, hasFocus: () => true, elementFromPoint: () => hit,
    querySelector: (s: string) => s === '[data-active-canvas-screen]' ? main : null,
    querySelectorAll: (s: string) => s.includes('[role="dialog"]') && showDialog ? [dialog] : [],
  })
  const mount = (screen: string) => {
    mounted = screen
    content.isConnected = false
    section.isConnected = false
    main.dataset.activeCanvasScreen = screen
    section = element({ canvasScreen: screen })
    content = element()
    const selection = element()
    selection.attrs.set('data-ui-drive-selection', 'private-fixture-entity')
    content.firstElementChild = selection
    section.selectors.set(':scope > [data-ui-drive-content]', content)
    section.contains = other => other === selection
    main.selectors.set('[data-canvas-screen]', section)
    document.activeElement = selection
    changed()
  }
  mount('home')
  class Observer {
    readonly callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe() { watchers.add(this.callback) }
    disconnect() { watchers.delete(this.callback) }
  }
  return {
    document: document as unknown as Document, Observer, mount, mounted: () => mounted,
    enableWork: (enabled: boolean) => { work.disabled = !enabled; changed() },
    workRole: (role: string | null) => { if (role === null) work.attrs.delete('role'); else work.attrs.set('role', role); changed() },
    hide: (hidden: boolean) => { document.visibilityState = hidden ? 'hidden' : 'visible'; page.dispatchEvent(new Event('visibilitychange')) },
    dialog: (open: boolean) => { showDialog = open; changed() },
  }
}

/** Use the same verified activation format as the CLI's isolated migration test. */
function activateMigration(home: string) {
  const id = '123e4567-e89b-42d3-a456-426614174000'
  const fingerprint = 'a'.repeat(64)
  const data = join(home, 'migration', id, 'data')
  const controlRoot = join(home, 'control')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  mkdirSync(controlRoot, { mode: 0o700 })
  const migration = { id, destination: home, fingerprint }
  const write = (name: string, value: object) => writeFileSync(name, JSON.stringify(value), { mode: 0o600 })
  write(join(controlRoot, 'fence.json'), { version: 1, ...migration })
  const shutdownReceipt = 'fixture-shutdown-receipt'
  const sessionId = '08347d55-30b3-4078-9ed5-f99c130a3b4f'
  const transcript = JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: data, timestamp: '2026-10-26T00:00:00Z' }) + '\n'
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
  mkdirSync(join(data, 'sessions'), { mode: 0o700 })
  mkdirSync(join(data, 'imported/sessions'), { recursive: true, mode: 0o700 })
  writeFileSync(join(data, 'sessions/main.jsonl'), transcript, { mode: 0o600 })
  const main = { sessionId, sha256: sha256(transcript), path: 'sessions/main.jsonl' }
  const index = JSON.stringify({ main, sessions: [] })
  const indexPath = 'imported/sessions/index.json'
  writeFileSync(join(data, indexPath), index, { mode: 0o600 })
  const validation = { errors: [], ownership: { shutdownReceipt, main }, artifacts: [{ path: indexPath, sha256: sha256(index) }], legacyFence: { controlRoot, migration } }
  const validationId = createHash('sha256').update(JSON.stringify(validation)).digest('hex')
  const active = { version: 2, directory: `migration/${id}/data`, migrationId: id, fingerprint, validationId }
  write(join(home, 'active.json'), active)
  write(join(home, 'migration', 'journal.json'), { version: 1, phase: 'verified', id, activation: active, manifest: { fingerprint }, validation: { ...validation, id: validationId }, fence: { validationId, shutdownReceipt } })
  return data
}

interface Receipt { ok: true; home: string; windowId: string; view: UiDriveView }

test('CLI reports the mounted Work journey, not the requested route or a cached receipt', { timeout: 30000 }, async t => {
  const temp = temporaryDirectory(t)
  const home = join(temp, 'chosen home')
  mkdirSync(home)
  const data = activateMigration(home)
  const alias = join(temp, 'alias')
  symlinkSync(home, alias)
  const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
  const address = JSON.parse(readFileSync(join(home, 'client', 'host.json'), 'utf8'))
  const page = mountedPage()
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  if (!priorLocation) Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } })
  afterTest(t, () => { if (!priorLocation) Reflect.deleteProperty(globalThis, 'location') })
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  const priorObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver')
  const before = [useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState()] as const
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: page.Observer })
  useView.setState({ screen: 'home', spotlight: false, veil: null, trail: [] })
  useSetup.setState({ open: false }); useTour.setState({ open: false }); useVoice.setState({ open: false })
  afterTest(t, () => {
    useView.setState(before[0]); useSetup.setState(before[1]); useTour.setState(before[2]); useVoice.setState(before[3])
    if (priorObserver) Object.defineProperty(globalThis, 'MutationObserver', priorObserver)
    else Reflect.deleteProperty(globalThis, 'MutationObserver')
  })
  let takeover = false
  let workRoutes = 0
  const stopRender = useView.subscribe(({ screen }, prev) => {
    if (screen === prev.screen) return
    if (screen === 'work') {
      workRoutes++
      if (takeover) { queueMicrotask(() => useView.getState().openMenuScreen('routines')); return }
    }
    // A route intent is not a mount. Commit a separate document owner after the store update.
    queueMicrotask(() => page.mount(screen))
  })
  afterTest(t, stopRender)
  const connect = async () => {
    let state = initialHostState
    let socket: WebSocket | undefined
    let ready!: () => void
    const live = new Promise<void>(resolve => { ready = resolve })
    const liveOwner = () => isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected'
    const connected = () => { if (liveOwner()) ready() }
    const connection = new HostConnection({
      discover: async () => ({ url: host.url, token: address.token }),
      createSocket: url => (socket = new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[])) as unknown as SocketLike,
      onMessage: message => { state = applyHostMessage(state, message); connected() },
      onLink: link => { state = applyLink(state, link); connected() },
      createUiDrive: () => createMountedUiDrive(page.document),
    })
    afterTest(t, () => connection.stop())
    connection.start()
    const timer = setTimeout(() => ready(), 5000)
    try { await live; assert.ok(liveOwner(), `scripted host is live: ${state.link} / ${JSON.stringify(state.owner)}`) } finally { clearTimeout(timer) }
    return async () => {
      const closed = new Promise<void>(resolve => socket!.addEventListener('close', () => resolve(), { once: true }))
      connection.stop()
      await closed
    }
  }
  const run = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: temp, env: { HOME: temp, HOBKIN_HOME: alias, PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk }); child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject); child.on('close', status => resolve({ status, stdout, stderr }))
  })
  const success = async (...args: string[]): Promise<Receipt> => {
    const result = await run(...args, '--json')
    assert.equal(result.status, 0, result.stderr)
    assert.ok(!result.stdout.includes(address.token) && !result.stdout.includes('private-fixture-entity'))
    return JSON.parse(result.stdout)
  }
  const failure = async (code: string, ...args: string[]) => {
    const result = await run(...args, '--json')
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, new RegExp(code))
    assert.equal(result.stdout, '')
    assert.ok(!result.stderr.includes(address.token))
  }
  const assertWorkIsOff = async () => {
    const result = await run('work', 'status', '--home', home)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const { on, running } = JSON.parse(result.stdout)
    assert.deepEqual({ on, running }, { on: false, running: 0 })
  }
  await failure('no-window', 'ui', 'state')
  const close = await connect()
  assert.ok(existsSync(join(data, 'config.json')), 'the owner initialized the nested data directory')
  assert.ok(!existsSync(join(data, 'client', 'host.json')), 'the host address lives at the outer selected root')
  const state = await success('ui', 'state', '--home', home)
  assert.equal(state.home, home)
  assert.equal((await success('ui', 'state')).windowId, state.windowId, 'the configured alias reaches the same live window')
  await failure('not running', 'ui', 'state', '--home', data)
  mkdirSync(join(data, 'client'), { recursive: true })
  copyFileSync(join(home, 'client', 'host.json'), join(data, 'client', 'host.json'))
  await failure('stale', 'ui', 'state', '--home', data)
  assert.match(state.view.selection!, /^.+:selection:/)
  assert.equal(state.view.focus, 'screen')
  assert.equal(state.view.screen, 'home')
  assert.equal(state.view.visible, true)
  page.enableWork(false)
  const read = await success('ui', 'read')
  const disabled = read.view.controls!.find(control => control.label === 'Work')!
  assert.equal(disabled.disabled, true)
  assert.deepEqual((await success('ui', 'read', '--within', disabled.ref)).view.controls, [disabled])
  await failure('unavailable', 'open', 'work')
  await failure('unavailable', 'ui', 'click', disabled.ref)
  assert.equal(workRoutes, 0)
  assert.equal(page.mounted(), 'home')
  page.enableWork(true)
  await failure('stale', 'ui', 'read', '--within', disabled.ref)
  await failure('stale', 'ui', 'click', disabled.ref)
  assert.equal(workRoutes, 0)
  const roleRef = (await success('ui', 'read')).view.controls!.find(control => control.label === 'Work')!.ref
  page.workRole('checkbox')
  await failure('stale', 'ui', 'click', roleRef)
  assert.equal(workRoutes, 0)
  page.workRole(null)
  const hiddenRef = (await success('ui', 'read')).view.controls!.find(control => control.label === 'Work')!.ref
  page.hide(true)
  await failure('stale', 'ui', 'click', hiddenRef)
  assert.equal(workRoutes, 0)
  page.hide(false)
  const enabled = (await success('ui', 'read')).view.controls!.find(control => control.label === 'Work')!
  assert.equal(enabled.disabled, false)
  await assertWorkIsOff()
  const opened = await success('open', 'work')
  await assertWorkIsOff()
  assert.equal(opened.windowId, state.windowId)
  assert.equal(opened.view.screen, 'work')
  assert.equal(opened.view.visible, true)
  assert.equal(opened.view.focus, 'screen')
  assert.ok(opened.view.selection)
  assert.notEqual(opened.view.selection, state.view.selection)
  assert.equal(page.mounted(), 'work')
  assert.equal(workRoutes, 1)
  await failure('stale', 'ui', 'read', '--within', enabled.ref)
  await success('open', 'home')
  const workRef = (await success('ui', 'read')).view.controls!.find(control => control.label === 'Work')!.ref
  const clicked = await success('ui', 'click', workRef)
  assert.equal(clicked.windowId, state.windowId)
  assert.equal(clicked.view.screen, 'work')
  assert.equal(clicked.view.visible, true)
  assert.equal(page.mounted(), 'work')
  assert.equal(workRoutes, 2)
  await assertWorkIsOff()
  const current = (await success('ui', 'read')).view.controls![0]!
  page.mount('work') // another mounted owner with the very same route and controls
  await failure('stale', 'ui', 'read', '--within', current.ref)
  await failure('stale', 'ui', 'click', current.ref)
  const homeRef = (await success('ui', 'read')).view.controls!.find(control => control.label === 'Home')!.ref
  page.dialog(true)
  await failure('stale', 'ui', 'click', homeRef)
  assert.equal(page.mounted(), 'work')
  assert.equal((await success('ui', 'state')).view.overlay, 'dialog')
  assert.deepEqual((await success('ui', 'read')).view.controls, [])
  await failure('unavailable', 'open', 'home')
  page.hide(true)
  const hidden = (await success('ui', 'state')).view
  assert.deepEqual(hidden, { screen: 'work', revision: hidden.revision, visible: false, focus: null, overlay: null, selection: null })
  await failure('unavailable', 'ui', 'read')
  page.hide(false); page.dialog(false)
  await success('open', 'home')
  takeover = true
  await failure('stale', 'open', 'work')
  assert.equal((await success('ui', 'state')).view.screen, 'routines')
  const takeoverRef = (await success('ui', 'read')).view.controls!.find(control => control.label === 'Work')!.ref
  await failure('stale', 'ui', 'click', takeoverRef)
  assert.equal((await success('ui', 'state')).view.screen, 'routines')
  await assertWorkIsOff()
  const oldRef = (await success('ui', 'read')).view.controls![0]!.ref
  await close()
  await failure('no-window', 'ui', 'state')
  const closeReplacement = await connect()
  assert.notEqual((await success('ui', 'state')).windowId, state.windowId)
  await failure('stale', 'ui', 'read', '--within', oldRef)
  await failure('stale', 'ui', 'click', oldRef)
  const wrong = join(temp, 'wrong')
  mkdirSync(join(wrong, 'client'), { recursive: true })
  copyFileSync(join(home, 'client', 'host.json'), join(wrong, 'client', 'host.json'))
  await failure('stale', 'ui', 'state', '--home', wrong)
  await closeReplacement()
})
