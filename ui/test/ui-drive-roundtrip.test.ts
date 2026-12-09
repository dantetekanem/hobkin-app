import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { SpotlightTarget } from '../src/app/spotlight-entries.ts'
import { fileURLToPath } from 'node:url'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import type { UiDriveView } from '#shared/protocol/ui-drive.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

import { mountedPage } from './mounted-page-fixture.ts'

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
  let realSpotlight: (() => readonly SpotlightTarget[]) | undefined
  let takeover = false
  let workRoutes = 0
  const stopRender = useView.subscribe(({ screen, openAgent, spotlight }, prev) => {
    if (spotlight !== prev.spotlight) page.spot(spotlight, useView.getState().closeSpotlight, realSpotlight)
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
  // Exercise the exact Tiers picker opener on this same authenticated scripted socket.
  const {useTiers}=await import('../src/features/tiers/store.ts')
  const priorTiers=useTiers.getState(),priorDocument=Object.getOwnPropertyDescriptor(globalThis,'document')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  const stopTiers=useTiers.subscribe((next,prev)=>{
    if(next.open===prev.open)return
    const overlay=next.open?page.overlayStack('dialog')[0]:undefined
    if(overlay){overlay.attrs.set('data-ui-tiers-picker','');page.changed()}else page.overlayStack()
  })
  try {
    const before=readFileSync(join(data,'config.json'))
    assert.deepEqual((await success('open','tiers')).view.overlayStack,['dialog'])
    assert.equal(useTiers.getState().open,true)
    await failure('unavailable','open','tiers') // cannot displace the current draft
    useTiers.getState().closeTiers()
    assert.deepEqual(readFileSync(join(data,'config.json')),before,'cancel/discard saves nothing')
  } finally {stopTiers();useTiers.setState(priorTiers,true);page.overlayStack();if(priorDocument)Object.defineProperty(globalThis,'document',priorDocument);else Reflect.deleteProperty(globalThis,'document')}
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
  const {useReports}=await import('../src/features/reports/store.ts')
  const previousReports=useReports.getState();useReports.setState({sample:false});afterTest(t,()=>useReports.setState(previousReports,true))
  Object.assign(expansion,{click:()=>page.manualState(expansion,'aria-expanded',expansion.getAttribute('aria-expanded')==='true'?'false':'true')})
  Object.assign(all,{click:()=>{page.manualState(all,'aria-checked','true');page.manualState(scheduled,'aria-checked','false')}})
  Object.assign(scheduled,{click:()=>{page.manualState(scheduled,'aria-checked','true');page.manualState(all,'aria-checked','false')}})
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
  const full=revised.controls!.find(c=>c.label==='Full report (expand or collapse)')!
  const collapsed=(await success('ui','choose',full.ref,'collapse')).view
  assert.equal(stateOf(collapsed,'report-full')?.expanded,false)
  await failure('stale','ui','choose',full.ref,'expand')
  const expanded=(await success('ui','choose',collapsed.controls!.find(c=>c.label==='Full report (expand or collapse)')!.ref,'expand')).view
  assert.equal(stateOf(expanded,'report-full')?.expanded,true)
  const selected=(await success('ui','choose',expanded.controls!.find(c=>c.label==='All reports (select)')!.ref,'select')).view
  assert.equal(stateOf(selected,'reports-kind-all')?.checked,true)
  assert.equal(stateOf(selected,'reports-kind-scheduled')?.checked,false)
  const rescheduled=(await success('ui','choose',selected.controls!.find(c=>c.label==='Scheduled reports (select)')!.ref,'select')).view
  assert.equal(stateOf(rescheduled,'reports-kind-scheduled')?.checked,true)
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
  const pressed = (await success('ui','press','ArrowDown','--within',filter.ref)).view
  assert.equal(pressed.controls!.find(c=>c.selected)?.label,'Home')
  await failure('stale','ui','press','ArrowUp','--within',filter.ref)
  const movedBack = (await success('ui','press','ArrowUp','--within',pressed.controls!.find(c=>c.role==='combobox')!.ref)).view
  assert.equal(movedBack.controls!.find(c=>c.selected)?.label,'Work')
  const afterType = (await success('ui','type',movedBack.controls!.find(c=>c.role==='combobox')!.ref,'work')).view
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
  const keyboard = (await success('ui','search','work')).view
  assert.equal((await success('ui','press','Enter','--within',keyboard.controls!.find(c=>c.role==='combobox')!.ref)).view.screen,'work')
  await success('open','home')
  const {routineTarget, SETTING_TARGETS} = await import('../src/app/spotlight-entries.ts')
  realSpotlight = () => [...SETTING_TARGETS, ...useRoutines.getState().data.routines.map(routineTarget)]
  const originalFocus = page.activeElement()
  const matches = (await success('ui','search','Twin routine')).view.controls!.filter(c => c.label === 'Twin routine')
  assert.equal(matches.length, 2, 'native catalogue preserves duplicate titles as separate opaque rows')
  assert.notEqual(matches[0]!.ref, matches[1]!.ref)
  page.refreshSpot()
  await failure('stale','ui','choose',matches[1]!.ref,'open')
  const currentTwin = (await success('ui','read')).view.controls!.filter(c => c.label === 'Twin routine')[1]!
  assert.equal((await success('ui','choose',currentTwin.ref,'open')).view.screen,'routines')
  assert.equal(useRoutines.getState().openId,'second')
  await success('open','home')
  const original = page.activeElement()
  const movement = (await success('ui','search','reduce motion')).view.controls!.find(c => c.label === 'Movement')!
  assert.ok(movement && !movement.disabled)
  const cancelled = (await success('ui','read')).view.controls!.find(c=>c.role==='combobox')!
  await success('ui','press','Escape','--within',cancelled.ref)
  assert.equal(page.activeElement(),original)
  await failure('stale','ui','choose',movement.ref,'open')
  const exactMovement = (await success('ui','search','reduce motion')).view.controls!.find(c => c.label === 'Movement')!
  assert.equal((await success('ui','choose',exactMovement.ref,'open')).view.screen,'settings')
  assert.equal(page.activeElement(), page.content().querySelector('section[aria-label]')?.querySelector('[data-stop]:not(:disabled)'))
  assert.ok(originalFocus)
  realSpotlight = undefined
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
