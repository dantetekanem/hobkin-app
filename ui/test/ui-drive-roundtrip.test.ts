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
import { spotlightFields, type SpotlightPort } from '../src/app/shell-spotlight.ts'
import type { UiDriveView } from '#shared/protocol/ui-drive.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

/** A tiny mounted document, not a drive port: CSS selectors, hit tests, geometry and owner identity
 * are consumed by the production mounted reader. Only rendering/painting and DOM events are simulated. */
function mountedPage() {
  interface Node {
    dataset: Record<string, string>; selectors: Map<string, Node>; attrs: Map<string, string>
    disabled: boolean; isConnected: boolean; parentElement: Node | null; firstElementChild: Node | null
    checked?: boolean; indeterminate?: boolean; textContent?: string
    ownerDocument: EventTarget; querySelector(s: string): Node | null; querySelectorAll(s: string): (Node | undefined)[]
    getAttribute(s: string): string | null; hasAttribute(s: string): boolean; matches(s: string): boolean; closest(s: string): Node | null
    focus(): void; contains(other: unknown): boolean; getBoundingClientRect(): object; getClientRects(): object[]
  }
  const page = new EventTarget()
  const window = new EventTarget()
  const watchers = new Set<() => void>()
  const changed = () => watchers.forEach(watch => watch())
  const rect = { top: 0, left: 0, bottom: 20, right: 20 }
  let mounted = 'home'
  let hit: Node
  let focusCalls = 0
  let marked: Node[] = []
  let overlays: Node[] = []
  const byMarker = (nodes: Node[], selector: string) => nodes.filter(node => node.matches(selector))
  function element(dataset: Record<string, string> = {}): Node {
    const selectors = new Map<string, Node>()
    const attrs = new Map<string, string>()
    const node = {
      dataset, selectors, attrs, disabled: false, isConnected: true, parentElement: null as Node | null, firstElementChild: null as Node | null,
      ownerDocument: page,
      querySelector: (s: string) => selectors.get(s) ?? null,
      querySelectorAll: (s: string) => selectors.has(s) ? [selectors.get(s)] : [],
      getAttribute: (s: string) => attrs.get(s) ?? (s.startsWith('data-') ? dataset[s.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] ?? null : null),
      hasAttribute: (s: string) => node.getAttribute(s) !== null,
      matches: (selector: string) => selector.split(',').some(part => {
        const attributes = [...part.matchAll(/\[([\w-]+)(?:="([^"]+)")?\]/g)]
        if (attributes.length === 0) return part.trim() === ':disabled' && node.disabled
        return attributes.every(([, name, value]) => value === undefined ? node.hasAttribute(name!) : node.getAttribute(name!) === value)
      }),
      closest: (selector: string): Node | null => node.matches(selector) ? node : node.parentElement?.closest(selector) ?? null,
      focus: () => { focusCalls++; document.activeElement = node; changed() },
      contains: (other: unknown) => node === other || node.firstElementChild === other || (other !== null && typeof other === 'object' && 'parentElement' in other && other.parentElement === node),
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
  const tabs = ['home','reports','routines','actions','work'].map(id => {
    const tab = id === 'work' ? work : element()
    tab.dataset.uiDriveTab = id
    nav.selectors.set(`button[data-ui-drive-tab="${id}"]`, tab)
    return tab
  })
  nav.querySelectorAll = s => byMarker(tabs, s)
  main.selectors.set('[data-screen-menu] nav[aria-label="Screens"]', nav)
  const dock = element()
  const twins = ['run-one','run-two'].map(id => element({agentRow:id}))
  dock.querySelectorAll = key => key === '[role="option"][data-agent-row]' ? twins : []
  const panel = element(), field = element(), list = Object.assign(element(), {scrollHeight:40, clientHeight:20, scrollTop:0})
  const rows = [element({spotlightKey:'screen:work'}),element({spotlightKey:'tip:fixture'}),element({spotlightKey:'workflow:effect'})]
  panel.selectors.set('input[role="combobox"]', field)
  panel.selectors.set('[role="listbox"][aria-label="Found"]', list)
  panel.selectors.set('[role="listbox"]', list)
  panel.querySelectorAll = key => key.includes('[data-spotlight-key]') ? rows : []
  let showPanel = false
  const spot = (open: boolean, close: () => void) => {
    showPanel = open
    if (open) {
      const port: SpotlightPort = {text:'', rows:[{key:'screen:work',title:'Work',destination:{screen:'work'}},{key:'tip:fixture',title:'Tip title',tip:'Read here'},{key:'workflow:effect',title:'Run something'}],
        close, filter: text => { port.text = text; changed() }, point: key => { port.chosen = key; changed() }}
      spotlightFields.set(field, port)
    } else spotlightFields.delete(field)
    changed()
  }
  const chat = element()
  chat.closest = selector => selector === '[data-chat-side]' ? chat : null
  dock.closest = selector => selector === '[data-agents-dock]' ? dock : null
  const body = element()
  const dialog = element()
  let showDialog = false
  Object.assign(window, { innerWidth: 100, innerHeight: 100, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible' }) })
  const document = Object.assign(page, {
    defaultView: window, visibilityState: 'visible', body, documentElement: body, activeElement: body,
    getElementById: () => null, hasFocus: () => true, elementFromPoint: () => hit,
    querySelector: (s: string) => s === '[data-active-canvas-screen]' ? main : s === '[data-chat-side] [data-part="composer"] textarea[aria-label="Message hobkin"]' ? chat : s === '[data-chat-side] [data-agents-dock]' ? dock : s === '[data-spotlight][role="dialog"]' && showPanel ? panel : null,
    querySelectorAll: (s: string) => [...(s.includes('[role="dialog"]') ? [...(showPanel ? [panel] : []), ...(showDialog ? [dialog] : [])] : []), ...byMarker([...overlays, ...marked], s)],
  })
  const mount = (screen: string, mountedId?: string) => {
    mounted = screen
    content.isConnected = false
    section.isConnected = false
    main.dataset.activeCanvasScreen = screen
    for (const tab of tabs) {
      if (tab.dataset.uiDriveTab === screen) tab.attrs.set('aria-current', 'page')
      else tab.attrs.delete('aria-current')
    }
    section = element({ canvasScreen: screen })
    content = element()
    marked = []
    const selection = element()
    selection.parentElement = content
    content.parentElement = section
    const contentQuery = content.querySelectorAll
    content.querySelectorAll = s => [...contentQuery(s), ...byMarker([selection, ...marked], s)]
    const contentOne = content.querySelector
    content.querySelector = s => contentOne(s) ?? byMarker([selection, ...marked], s)[0] ?? null
    if (screen.startsWith('agent:')) {
      const id = screen.slice(6), input = element({ agentInput: id })
      input.attrs.set('data-agent-input', id)
      input.closest = selector => selector === '[data-agent-input]' ? input : null
      input.matches = selector => selector.startsWith('input, textarea,')
      section.selectors.set('[data-agent-input]', input)
      content.selectors.set('[data-ui-drive-shown-agent], [data-agent-pane]', element({ uiDriveShownAgent: id }))
    } else {
      selection.attrs.set('data-ui-drive-selection', mountedId ?? 'private-fixture-entity')
      if (screen === 'routines' && mountedId) {
        Object.assign(selection.dataset, { uiDriveEntityKind: 'routine', uiDriveEntityId: mountedId })
      }
    }
    content.firstElementChild = selection
    section.selectors.set(':scope > [data-ui-drive-content]', content)
    section.contains = other => other === section || other === selection
    content.closest = selector => selector === '[data-canvas-screen]' ? section : null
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
    document: document as unknown as Document, Observer, mount, spot, mounted: () => mounted,
    enableWork: (enabled: boolean) => { work.disabled = !enabled; changed() },
    workRole: (role: string | null) => { if (role === null) work.attrs.delete('role'); else work.attrs.set('role', role); changed() },
    hide: (hidden: boolean) => { document.visibilityState = hidden ? 'hidden' : 'visible'; page.dispatchEvent(new Event('visibilitychange')) },
    dialog: (open: boolean) => { showDialog = open; changed() },
    mark: (id: string, role: string, attrs: Record<string, string>, tab = false) => {
      const control = element(tab ? { uiDriveTab: id } : { uiDriveControl: id })
      control.parentElement = content
      control.attrs.set('role', role)
      for (const [name, value] of Object.entries(attrs)) control.attrs.set(name, value)
      control.textContent = 'private-fixture-control-text'
      marked.push(control)
      changed()
      return control
    },
    manualState: (element: Node, name: string, value: string) => { element.attrs.set(name, value); changed() },
    overlayStack: (...kinds: string[]) => {
      overlays.forEach(node => { node.isConnected = false })
      overlays = kinds.map(kind => {
        const root = element({ uiDriveOverlay: kind })
        root.attrs.set('role', kind === 'dialog' ? 'dialog' : 'menu')
        root.attrs.set('data-open', '')
        root.textContent = 'private-fixture-overlay-text'
        return root
      })
      changed()
    },
    focusCalls: () => focusCalls,
    activeElement: () => document.activeElement,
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

test('CLI attests mounted Work, exact agent and routine journeys, nested surface state and scoped Spotlight, not a requested route or cached receipt', { timeout: 60000 }, async t => {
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
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useRoutines } = await import('../src/features/routines/store.ts')
  const oldHost = hostStore.getState()
  afterTest(t, () => hostStore.setState(oldHost, true))
  let takeover = false
  let workRoutes = 0
  const stopRender = useView.subscribe(({ screen, openAgent, spotlight }, prev) => {
    if (spotlight !== prev.spotlight) page.spot(spotlight, useView.getState().closeSpotlight)
    if (screen === prev.screen && openAgent === prev.openAgent) return
    if (screen === 'work') {
      workRoutes++
      if (takeover) { queueMicrotask(() => useView.getState().openMenuScreen('routines')); return }
    }
    // A route intent is not a mount. Commit a separate document owner after the store update.
    queueMicrotask(() => page.mount(screen === 'agent' ? `agent:${openAgent}` : screen, screen === 'routines' ? useRoutines.getState().openId ?? undefined : undefined))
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
    // The fixture renderer presents two local rows with the same label; no agent/job is launched.
    hostStore.setState(state, true)
    const schedules = ['first','second'].map(id => ({id,title:'Twin routine', enabled:false, cadence:'daily', at:'12:00', timezone:'UTC', harness:'pi', model:null, effort:'medium', cwd:'', context:[], path:'', prompt:''}))
    hostStore.setState({...state, snapshot:{...state.snapshot, schedules, runs:['run-one','run-two'].map(id => ({id,title:'Twin',state:'running'}))}}, true)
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
    assert.ok(!result.stdout.includes(address.token) && !result.stdout.includes('private-fixture-entity') && !result.stdout.includes('private-fixture-control-text') && !result.stdout.includes('private-fixture-overlay-text'))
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
  assert.equal(state.view.selectedEntity, undefined)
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
  const workTab = page.mark('work', 'tab', { 'aria-selected': 'true' }, true)
  const reviewsTab = page.mark('reviews', 'tab', { 'aria-selected': 'false' }, true)
  const initialTab = (await success('ui', 'read')).view
  assert.equal(initialTab.selectedTab, 'work')
  const unchangedFocus = page.activeElement(), readFocusCalls = page.focusCalls(), unchangedStore = useView.getState()
  assert.deepEqual((await success('ui', 'read')).view, initialTab)
  assert.equal(page.activeElement(), unchangedFocus)
  assert.equal(page.focusCalls(), readFocusCalls)
  assert.equal(useView.getState(), unchangedStore)
  const behindTab = initialTab.controls!.find(control => control.label === 'Home')!.ref
  page.manualState(workTab, 'aria-selected', 'false')
  page.manualState(reviewsTab, 'aria-selected', 'true')
  assert.equal((await success('ui', 'state')).view.selectedTab, 'reviews')
  await failure('stale', 'ui', 'read', '--within', behindTab)
  const behindOverlay = (await success('ui', 'read')).view.controls![0]!.ref
  page.overlayStack('menu', 'submenu', 'dialog', 'dialog')
  const layers = (await success('ui', 'read')).view
  assert.deepEqual(layers.overlayStack, ['menu', 'submenu', 'dialog', 'dialog'])
  assert.equal(layers.overlay, 'dialog')
  assert.equal(layers.selectedTab, undefined)
  assert.equal(layers.selection, null)
  assert.deepEqual(layers.controls, [])
  assert.equal(layers.controlStates?.length ?? 0, 0)
  await failure('stale', 'ui', 'read', '--within', behindOverlay)
  page.overlayStack('menu', 'submenu', 'dialog')
  assert.deepEqual((await success('ui', 'state')).view.overlayStack, ['menu', 'submenu', 'dialog'])
  page.overlayStack('menu', 'submenu')
  assert.deepEqual((await success('ui', 'state')).view.overlayStack, ['menu', 'submenu'])
  page.overlayStack('menu')
  assert.deepEqual((await success('ui', 'state')).view.overlayStack, ['menu'])
  page.overlayStack()
  assert.equal((await success('ui', 'state')).view.selectedTab, 'reviews')
  const offlineSource = hostStore.getState()
  hostStore.setState({ link: 'lost' })
  const offline = (await success('ui', 'state')).view
  assert.equal(offline.selectedTab, undefined)
  assert.equal(offline.controlStates?.length ?? 0, 0)
  hostStore.setState(offlineSource, true)
  assert.equal((await success('ui', 'state')).view.selectedTab, 'reviews')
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
  for (const [pane, observed] of [['chat','chat'], ['dock','agents'], ['canvas','screen']] as const) assert.equal((await success('ui', 'focus', pane)).view.focus, observed)
  const menus = (await success('menu','list')).view.menus!
  assert.deepEqual(menus.map(row => row.id), ['screens','dock'])
  const oldTab = (await success('menu','open','screens')).view.controls![0]!.ref
  const rows = (await success('menu','open','dock')).view.controls!
  assert.deepEqual(rows.map(c => c.label), ['Twin','Twin'])
  assert.equal((await success('menu','close')).view.surface, undefined)
  await failure('stale','menu','choose',rows[1]!.ref)
  const second = (await success('menu','open','dock')).view.controls![1]!
  await failure('stale','menu','choose',oldTab)
  const picked = await success('menu','choose',second.ref)
  assert.equal(picked.view.screen,'agent')
  assert.equal(page.mounted(),'agent:run-two')
  assert.equal(useView.getState().openAgent,'run-two')
  assert.equal((await success('ui', 'focus', 'agent')).view.focus, 'agent-chat')
  assert.deepEqual((await success('ui','trail')).view.trail!.map(stop => stop.screen),['home','agent'])
  assert.equal((await success('ui','back')).view.screen,'home')
  await failure('stale','menu','choose',rows[0]!.ref)
  await failure('unavailable','open','agent','missing')
  const exact = await success('open','agent','run-one')
  assert.equal(exact.view.selection,'run-one')
  assert.equal(page.mounted(),'agent:run-one')
  await success('ui','leave')
  const previousSource = hostStore.getState()
  hostStore.setState({link:'lost'})
  await failure('unavailable','open','agent','run-one')
  hostStore.setState(previousSource,true)
  const inventory = hostStore.getState().snapshot
  const routine = (await success('open','routine','second')).view
  assert.equal(routine.selection, 'second')
  assert.deepEqual(routine.selectedEntity, { kind: 'routine', id: 'second' })
  const observedRoutine = (await success('ui','state')).view
  assert.notEqual(observedRoutine.selection, 'second')
  assert.match(observedRoutine.selection!, /^.+:selection:/)
  assert.deepEqual(observedRoutine.selectedEntity, { kind: 'routine', id: observedRoutine.selection })
  page.overlayStack('dialog')
  const protectedRoutine = (await success('ui','read')).view
  assert.equal(protectedRoutine.selectedEntity, undefined)
  assert.equal(protectedRoutine.selection, null)
  assert.deepEqual(protectedRoutine.controls, [])
  page.overlayStack()
  assert.equal((await success('ui','state')).view.selectedEntity?.kind, 'routine')
  assert.equal(useRoutines.getState().openId, 'second')
  assert.equal(hostStore.getState().snapshot, inventory, 'the local detail opener never mutates schedules or starts any run')
  await failure('unavailable','open','routine','absent')
  await success('open','reports')
  const all = page.mark('reports-kind-all', 'radio', { 'aria-checked': 'true' })
  const scheduled = page.mark('reports-kind-scheduled', 'radio', { 'aria-checked': 'false', 'aria-disabled': 'true' })
  const mixed = page.mark('reports-kind-done', 'checkbox', { 'aria-checked': 'mixed' })
  page.mark('reports-kind-all', 'radio', { 'aria-checked': 'false', hidden: '' })
  const expansion = page.mark('report-full', 'button', { 'aria-expanded': 'false' })
  page.mark('private-fixture-control', 'checkbox', { 'aria-checked': 'true' })
  const reportRead = (await success('ui', 'read')).view
  const stateOf = (view: UiDriveView, id: string) => view.controlStates?.find(row => row.id === id)
  assert.equal(stateOf(reportRead, 'reports-kind-all')?.checked, true)
  assert.equal(stateOf(reportRead, 'reports-kind-scheduled')?.checked, false)
  assert.equal(stateOf(reportRead, 'reports-kind-scheduled')?.enabled, false)
  assert.equal(stateOf(reportRead, 'reports-kind-done')?.checked, 'mixed')
  assert.equal(stateOf(reportRead, 'report-full')?.expanded, false)
  assert.equal(stateOf(reportRead, 'private-fixture-control'), undefined)
  expansion.focus()
  const focused = (await success('ui', 'read')).view
  assert.equal(focused.focusedControl, 'report-full')
  const countBefore = page.focusCalls()
  assert.deepEqual((await success('ui', 'read')).view, focused)
  assert.equal(page.focusCalls(), countBefore)
  assert.equal(page.activeElement(), expansion)
  assert.equal(reportRead.controlStates?.length, 4)
  const oldReportRef = focused.controls![0]!.ref
  page.manualState(all, 'aria-checked', 'false')
  page.manualState(scheduled, 'aria-disabled', 'false')
  page.manualState(scheduled, 'aria-checked', 'true')
  page.manualState(mixed, 'aria-checked', 'false')
  page.manualState(expansion, 'aria-expanded', 'true')
  const revised = (await success('ui', 'read')).view
  assert.equal(stateOf(revised, 'reports-kind-all')?.checked, false)
  assert.equal(stateOf(revised, 'reports-kind-scheduled')?.checked, true)
  assert.equal(stateOf(revised, 'reports-kind-scheduled')?.enabled, true)
  assert.equal(stateOf(revised, 'reports-kind-done')?.checked, false)
  assert.equal(stateOf(revised, 'report-full')?.expanded, true)
  assert.ok(revised.revision > reportRead.revision)
  await failure('stale', 'ui', 'read', '--within', oldReportRef)
  page.hide(true)
  const hiddenReports = (await success('ui', 'state')).view
  assert.equal(hiddenReports.visible, false)
  assert.equal(hiddenReports.selection, null)
  assert.equal(hiddenReports.selectedTab, undefined)
  assert.equal(hiddenReports.controlStates?.length ?? 0, 0)
  await failure('unavailable', 'ui', 'read')
  page.hide(false)
  assert.equal(stateOf((await success('ui','read')).view, 'report-full')?.expanded, true)
  await success('open','home')
  const spot = (await success('ui','search','fixture')).view
  assert.equal(spot.surface,'spotlight')
  assert.ok(spot.controls!.every(c => !c.label.includes('Run something')))
  const scroller = spot.controls!.find(c => c.role === 'listbox')!
  await failure('unavailable', 'ui', 'scroll', scroller.ref, 'up')
  await success('ui', 'scroll', scroller.ref, 'down')
  await failure('unavailable', 'ui', 'scroll', scroller.ref, 'down')
  const tip = spot.controls!.find(c => c.label.startsWith('Tip:'))!
  assert.equal(tip.disabled,true)
  await failure('unavailable','menu','choose',tip.ref)
  const filter = spot.controls!.find(c => c.role === 'combobox')!
  const afterType = (await success('ui','type',filter.ref,'work')).view
  await failure('stale','ui','press','Escape','--within',filter.ref)
  const result = afterType.controls!.find(c => c.label === 'Work')!
  const hovered = (await success('ui','hover',result.ref)).view
  const currentFilter = hovered.controls!.find(c => c.role === 'combobox')!
  page.dialog(true)
  assert.deepEqual((await success('ui','read')).view.controls,[])
  await failure('stale','ui','press','Escape','--within',currentFilter.ref)
  page.dialog(false)
  const reopened = (await success('ui','read')).view.controls!
  await success('ui','press','Escape','--within',reopened.find(c => c.role === 'combobox')!.ref)
  assert.equal(page.mounted(),'home')
  const found = (await success('ui','search','work')).view.controls!.find(c => c.label === 'Work')!
  assert.equal((await success('ui','choose',found.ref,'open')).view.screen,'work')
  await success('open','home')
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
