import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Type } from 'typebox'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { ReviewedWindow } from '../../host/src/reviewed-window.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import { defineIntegration } from '#shared/integration/manifest.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const id = 'journey-fixture', one = `${id}-first`, two = `${id}-second`
const unknown = { menu: null, status: null, home: null, search: null }

// It runs the real CLI again and again, one after another, and nearly all of its time is those runs. On a busy Mac they take
// longer than a minute, so it has the time CI gives a test.
test('CLI through live scripted host and mounted reader: reviewed screens, pinning, current evidence and paused/replaced refusal', { timeout: 120000 }, async t => {
  const temp = temporaryDirectory(t), home = join(temp, 'home')
  // Inject an admitted reviewed module, not a real plugin or desktop launch setting.
  mkdirSync(join(temp, 'reviewed-window'))
  writeFileSync(join(temp, 'reviewed-window/window.js'), '/* inert fixture */')
  const window = new ReviewedWindow(temp)
  let factories = 0, starts = 0, closes = 0, calls = 0, modelCalls = 0
  const manifest = defineIntegration({id, name:'Journey', line:'Fixture', screens:[{id:one,label:'Twin screen',line:'Fixture',keywords:[],controls:[{id:'first',label:'Twin tab',role:'tab'},{id:'second',label:'Twin tab',role:'tab'},{id:'private-input',label:'Private input',role:'private-input'},{id:'audio',label:'Audio permission',role:'audio-permission'}]},{id:two,label:'Twin screen',line:'Fixture',keywords:[]}], commands:{[`${id}.probe`]:{description:'Fixture',runs:'host',args:Type.Object({})}}})
  const host = await hostFor(t, {root:home, keychain:false, scripted:{reply:() => { modelCalls++; return {text:'Fixture'} }}, integrationFolder:[{folder:id, manifest, external:true, window, host:() => {factories++; return {start:() => {starts++},close:() => {closes++},handlers:{[`${id}.probe`]:() => {calls++}}}}}]})
  const page = mountedPage()
  for (const [key, value] of [['location', {search:''}], ['MutationObserver', page.Observer]] as const) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {configurable:true,value})
    afterTest(t, () => { if (prior) Object.defineProperty(globalThis,key,prior); else Reflect.deleteProperty(globalThis,key) })
  }
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  const { useSettings } = await import('../src/features/settings/store.ts')
  const { windowParts, setWindowParts } = await import('../src/integration/registry.ts')
  const { partScreens, mountReviewedFrameControls, loadReviewedFrameControls } = await import('../src/integration/screens.ts')
  const { mountedIntegrationContent } = await import('../src/app/integration-window.ts')
  const { commitMenuIndicator } = await import('../src/integration/committed-menu-indicator.ts')
  const old = [hostStore.getState(),useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),useSettings.getState(),windowParts()] as const
  afterTest(t, () => { hostStore.setState(old[0],true); useView.setState(old[1],true); useSetup.setState(old[2],true); useTour.setState(old[3],true); useVoice.setState(old[4],true); useSettings.setState(old[5],true); setWindowParts(old[6]) })
  setWindowParts([])
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]}); useSetup.setState({open:false}); useTour.setState({open:false}); useVoice.setState({open:false}); useSettings.setState({screensOutOfMenu:[]})
  hostStore.setState(initialHostState,true)
  let routes = 0, refuseCommit = false, replaceOwner = false
  let cleanup: (() => void)[] = []
  let tabs: ReturnType<typeof page.element>[] = []
  const navQuery = page.nav.querySelectorAll
  page.nav.querySelectorAll = selector => [...navQuery(selector), ...tabs.filter(tab => tab.matches(selector))]
  const renderMenu = () => {
    cleanup.forEach(fn => fn()); tabs.forEach(tab => {tab.isConnected = false})
    tabs = []; cleanup = []
    for (const screen of partScreens()) {
      if (useSettings.getState().screensOutOfMenu.includes(screen.id)) continue
      const tab = page.element({uiDriveIntegration:screen.integration, uiDriveIntegrationTab:screen.id})
      tab.parentElement = page.nav
      tab.closest = selector => selector === 'nav[aria-label="Screens"]' ? page.nav : null
      tabs.push(tab)
      cleanup.push(commitMenuIndicator(screen.integration,screen.id,tab as unknown as HTMLElement,page.nav as unknown as HTMLElement,null,hostStore.getState()))
    }
    page.changed()
  }
  afterTest(t, () => cleanup.forEach(fn => fn()))
  let releaseFrame = () => {}, fixturePort: MessagePort | undefined, currentFrame: HTMLIFrameElement | undefined
  const dispatched: string[] = []
  let allowNavigation = true
  const fixtureState = [{id:'first',state:'available'},{id:'second',state:'available'},{id:'private-input',state:'human-only'},{id:'audio',state:'human-only'}]
  const reportState = async (payload:unknown) => { fixturePort?.postMessage(payload); await new Promise(resolve=>setTimeout(resolve,25)) }
  afterTest(t, () => {releaseFrame(); fixturePort?.close()})
  const mount = (screen: string) => {
    releaseFrame(); fixturePort?.close(); fixturePort = undefined
    if (currentFrame) Object.assign(currentFrame,{isConnected:false})
    page.mount(screen)
    const destination = partScreens().find(row => row.id === screen)
    if (destination && !refuseCommit) {
      mountedIntegrationContent.set(page.content(), destination)
      if (destination.reviewedUrl) {
        const node = page.addFrame(destination.reviewedUrl, 'allow-scripts')
        const reviewed = hostStore.getState().reviewedScreens?.find(row => row.id === screen)!
        currentFrame = Object.assign(node,{contentWindow:{postMessage:(message: unknown, _origin:string, transfer?:MessagePort[]) => {
          if ((message as {type?:string})?.type !== 'hobkin:reviewed-controls:v1') return
          fixturePort?.close(); fixturePort=transfer![0]!
          fixturePort.onmessage = event => {
            const {type,id,ref}=event.data
            assert.equal(type,'choose'); assert.deepEqual(Object.keys(event.data).sort(),['id','ref','type'])
            dispatched.push(id)
            fixturePort?.postMessage({type:'ack',ref,accepted:allowNavigation})
          }
        }}}) as unknown as HTMLIFrameElement
        releaseFrame = mountReviewedFrameControls(currentFrame,reviewed)
        loadReviewedFrameControls(currentFrame)
      }
    }
    page.changed()
  }
  afterTest(t, useView.subscribe((next, prev) => {
    if (next.screen === prev.screen) return
    routes++; queueMicrotask(() => mount(next.screen))
  }))
  afterTest(t, useSettings.subscribe((next,prev) => {
    if (next.screensOutOfMenu === prev.screensOutOfMenu) return
    queueMicrotask(() => { if (replaceOwner) mount(page.mounted()); renderMenu() })
  }))
  afterTest(t, hostStore.subscribe((next,prev) => {
    if (next.integrationCatalog !== prev.integrationCatalog || next.reviewedScreens !== prev.reviewedScreens || next.owner !== prev.owner || next.epoch !== prev.epoch) renderMenu()
  }))
  const connect = async () => {
    let ready!: () => void
    const live = new Promise<void>(resolve => {ready = resolve})
    const apply = (state: typeof initialHostState) => {hostStore.setState(state,true); if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected') ready()}
    let socket: WebSocket
    const connection = new HostConnection({discover:async () => ({url:host.url,token:host.token}),createSocket:url => (socket = new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[])) as unknown as SocketLike,onMessage:message => apply(applyHostMessage(hostStore.getState(),message)),onLink:link => apply(applyLink(hostStore.getState(),link)),createUiDrive:() => createMountedUiDrive(page.document)})
    afterTest(t, () => connection.stop()); connection.start()
    const timer = setTimeout(ready,5000)
    try { await live; assert.ok(isLive(hostStore.getState()) && hostStore.getState().snapshotReady) } finally {clearTimeout(timer)}
    renderMenu()
    return {connection, close: async () => { const closed = new Promise<void>(resolve => socket.addEventListener('close', () => resolve(), {once:true})); connection.stop(); await closed }}
  }
  const run = (...args: string[]) => new Promise<{status:number|null,out:string,err:string}>((resolve,reject) => {
    const child = spawn(process.execPath,[cli,...args,'--home',home,...(args[0] === 'work' ? [] : ['--json'])],{cwd:temp,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH ?? ''},stdio:['ignore','pipe','pipe']})
    let out='',err=''; child.stdout.on('data',chunk => {out+=chunk}); child.stderr.on('data',chunk => {err+=chunk}); child.on('error',reject); child.on('close',status => resolve({status,out,err}))
  })
  const success = async (...args:string[]) => {const result = await run(...args); assert.equal(result.status,0,result.err); assert.ok(!result.out.includes(host.token) && !result.out.includes('private-fixture-secret')); return JSON.parse(result.out)}
  const failure = async (...args:string[]) => {const result=await run(...args); assert.notEqual(result.status,0,result.out); assert.equal(result.out,''); assert.ok(!result.err.includes(host.token)); return result.err}
  const capabilities = () => success('integrations','capabilities',id)
  const open = (screen:string) => success('open','integration',id,'--screen',screen)
  const pin = (visible:boolean) => success('integrations','menu',visible?'show':'hide',id,'--screen',two)
  const work = async () => {const {on,running} = await success('work','status'); return {on,running}}
  const effects = () => ({factories,starts,closes,calls,modelCalls})
  const before = effects(), workBefore = await work()
  assert.deepEqual(workBefore,{on:false,running:0})
  assert.equal(before.factories,1)
  assert.deepEqual((await capabilities()).contributions,unknown)
  assert.match(await failure('ui','state'),/no-window/)
  const seat = await connect()
  assert.deepEqual(hostStore.getState().integrationCatalog?.map(row => [row.id,row.running]),[[id,true]])
  const active = await capabilities()
  assert.deepEqual(active.contributions.menu,[one,two].map(id => ({id,pinned:true,rendered:true,kind:'reviewed',handoff:'human'})))
  assert.equal(active.home,home)
  assert.equal(active.ownerEpoch,(await success('integrations','show',id)).ownerEpoch)
  assert.equal(routes,0)
  await failure('open','integration',id)
  const first = await open(one), second = await open(two)
  assert.deepEqual(first.view.integrationRoute,{id,screen:one}); assert.deepEqual(second.view.integrationRoute,{id,screen:two})
  assert.equal(first.home,home); assert.equal(first.windowId,second.windowId); assert.equal(second.view.selection,`integration-screen:${two}`); assert.equal(page.mounted(),two)
  let frame = page.content().querySelector(':scope > iframe[data-ui-drive-reviewed-frame]')!
  assert.equal(frame.getAttribute('sandbox'),'allow-scripts'); assert.equal(frame.getAttribute('src'),hostStore.getState().reviewedScreens?.find(row => row.id === two)?.url)
  assert.ok(!JSON.stringify(second).includes(window.path))
  assert.ok(!JSON.stringify(active).includes(window.path))
  const readControls = (screen=one) => success('integrations','controls',id,'--screen',screen)
  const choose = (ref:string) => success('integrations','choose',id,ref,'--screen',one)
  const rejectChoose = (ref:string) => failure('integrations','choose',id,ref,'--screen',one)
  assert.deepEqual((await readControls(two)).view.integrationControls,{id,screen:two,status:'not-opted-in',controls:[]})
  await failure('integrations','controls',id,'--screen',one) // The other same-integration route is not mounted.
  await open(one)
  assert.equal((await readControls()).view.integrationControls.status,'not-observed')
  await reportState({type:'state',controls:[{id:'first',state:'available',value:'private-fixture-secret'}]})
  assert.equal((await readControls()).view.integrationControls.status,'not-observed')
  await reportState({type:'state',controls:fixtureState})
  let controls=(await readControls()).view.integrationControls.controls
  assert.equal(controls[0].label,controls[1].label); assert.notEqual(controls[0].ref,controls[1].ref)
  assert.ok(controls.slice(2).every((row:{state:string,ref?:string}) => row.state === 'human-only' && !row.ref))
  assert.deepEqual(dispatched,[],'reading and malformed state never activate anything')
  const firstRef=controls[0].ref, secondRef=controls[1].ref
  const receipt=await choose(secondRef)
  assert.deepEqual(receipt.view.integrationNavigation,{ref:secondRef,status:'acknowledged'})
  assert.ok(receipt.view.integrationControls.controls.every((row:{ref?:string}) => !row.ref))
  assert.deepEqual(dispatched,['second'])
  await rejectChoose(secondRef); await rejectChoose(firstRef); await rejectChoose('first')
  controls=(await readControls()).view.integrationControls.controls
  page.dialog(true); page.dialog(false)
  await rejectChoose(controls[0].ref); assert.deepEqual(dispatched,['second'])
  controls=(await readControls()).view.integrationControls.controls
  loadReviewedFrameControls(currentFrame!)
  await rejectChoose(controls[0].ref)
  await reportState({type:'state',controls:fixtureState})
  controls=(await readControls()).view.integrationControls.controls
  allowNavigation=false; await rejectChoose(controls[0].ref); allowNavigation=true
  assert.deepEqual(dispatched,['second','first'])
  controls=(await readControls()).view.integrationControls.controls
  await reportState({type:'state',controls:fixtureState.map(row=>row.id==='first' ? {...row,state:'disabled'} : row)})
  await rejectChoose(controls[0].ref)
  controls=(await readControls()).view.integrationControls.controls
  assert.equal(controls[0].state,'disabled'); assert.equal(controls[0].ref,undefined)
  assert.equal((await success('ui','state')).view.integrationControls,undefined)
  await reportState({type:'state',controls:fixtureState})
  controls=(await readControls()).view.integrationControls.controls
  mount(one); await rejectChoose(controls[0].ref)
  assert.deepEqual(dispatched,['second','first'])
  await open(two)
  frame = page.content().querySelector(':scope > iframe[data-ui-drive-reviewed-frame]')!
  frame.attrs.set('sandbox','allow-scripts allow-same-origin'); page.changed()
  await failure('open','integration',id,'--screen',two)
  frame.attrs.set('sandbox','allow-scripts'); page.changed()
  assert.deepEqual((await open(two)).view.integrationRoute,{id,screen:two})
  assert.deepEqual((await pin(false)).view.integrationMenu,{id,screen:two,visible:false})
  assert.equal((await capabilities()).contributions.menu[1].rendered,false)
  assert.equal((await success('integrations','show',id)).running,true)
  await open(one)
  assert.deepEqual((await open(two)).view.integrationRoute,{id,screen:two},'unpinning a running screen must not disable its route')
  assert.deepEqual((await pin(true)).view.integrationMenu,{id,screen:two,visible:true})
  assert.equal(page.mounted(),two)
  assert.deepEqual(effects(),before); assert.deepEqual(await work(),workBefore)
  // Current catalog is not sufficient if mount evidence belongs to another render.
  refuseCommit=true; await failure('open','integration',id,'--screen',one); assert.equal(page.mounted(),one)
  refuseCommit=false; mount(one); await open(one)
  replaceOwner=true; await failure('integrations','menu','hide',id,'--screen',two); replaceOwner=false
  // Independent human-window action in this test, not a CLI approval bypass.
  await seat.close()
  assert.deepEqual((await capabilities()).contributions,unknown)
  assert.match(await failure('ui','state'),/no-window/)
  const replacement = await connect(); mount(page.mounted())
  assert.notEqual((await open(one)).windowId,first.windowId)
  assert.deepEqual((await pin(false)).view.integrationMenu,{id,screen:two,visible:false})
  await replacement.connection.command('integrations.setRunning',{id,running:false})
  assert.deepEqual((await capabilities()).contributions,unknown)
  assert.equal((await success('integrations','show',id)).running,false)
  await failure('open','integration',id,'--screen',two)
  await failure('integrations','menu','show',id,'--screen',two)
  assert.deepEqual(effects(),{...before,closes:before.closes+1})
  await replacement.connection.command('integrations.setRunning',{id,running:true})
  const resumed = await capabilities()
  assert.equal(resumed.registered,true)
  assert.equal(resumed.contributions.menu.find((row: {id:string}) => row.id === two)?.pinned,false,'pause and resume must preserve the individual pin')
  assert.deepEqual((await open(two)).view.integrationRoute,{id,screen:two})
  assert.deepEqual(effects(),{...before,factories:before.factories+1,starts:before.starts+1,closes:before.closes+1})
  assert.deepEqual(await work(),workBefore)
})
