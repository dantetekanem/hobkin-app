import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createStore } from 'zustand/vanilla'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const isolatedProcess = 'HOBKIN_SETTINGS_CLI_ROUNDTRIP_ISOLATED'

// It runs the real CLI again and again, one after another, and nearly all of its time is those runs. On a busy Mac they take
// longer than 70 seconds, so it has the time CI gives a test.
test('public settings journey: committed section, live store read, exact save and reset without policy changes', { timeout: 120000 }, async t => {
  // client.ts captures the window's singleton on first import. A prior test file may have loaded it
  // with its own store, so run this real-socket scenario in a clean module graph, not against a mock.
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
  let modelCalls = 0, archiveCalls = 0
  const host = await hostFor(t, { root: home, keychain: false, integrationFolder: [], scripted: { reply: () => { modelCalls++; return {text:'Fixture'} } }, backupArchiver: {
    async create() { archiveCalls++; throw Error('Fixture must not archive') },
    async extract() { archiveCalls++; throw Error('Fixture must not restore') },
  } })
  const path = join(home, 'ui-settings.json')
  const original = { movement:'still', sound:false, usageEvents:false, feedback:false, futureKey:{ secret:'private-settings-sentinel' }, browser:{secret:'private-settings-sentinel'}, newHobkin:{prompt:'private-settings-sentinel'} }
  writeFileSync(path, JSON.stringify(original), {mode:0o600})
  const store = createStore(() => initialHostState)
  const page = mountedPage()
  const connection = new HostConnection({
    discover: async () => ({url:host.url,token:host.token}),
    createSocket: url => new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,
    onMessage: message => store.setState(applyHostMessage(store.getState(),message),true),
    onLink: link => store.setState(applyLink(store.getState(),link),true),
    createUiDrive: async () => (await import('../src/app/ui-drive-window.ts')).createMountedUiDrive(page.document),
  })
  const storage = new Map<string,string>([['hobkin-ui-settings-home',home],[`hobkin-ui-settings-sync:${home}`,JSON.stringify({migrate:false,paths:[]})]])
  const memoryStorage = { getItem:(key:string)=>storage.get(key)??null, setItem:(key:string,value:string)=>storage.set(key,value), removeItem:(key:string)=>storage.delete(key) }
  Object.assign(page.document.defaultView!, {localStorage:memoryStorage,sessionStorage:memoryStorage})
  // Supply the real production singleton connection, so settings.read/save and mounted drive use the same socket.
  // Only rendering, geometry, DOM focus and storage are simulated; no UI drive or settings sync callback is stubbed.
  for (const [key,value] of Object.entries({location:{search:''},window:page.document.defaultView,
    localStorage:memoryStorage,sessionStorage:memoryStorage,MutationObserver:page.Observer,
    requestAnimationFrame:(fn:()=>void)=>setTimeout(fn,0),cancelAnimationFrame:clearTimeout,
    __hobkinHost:{store,connection,holds:0}})) {
    const prior = Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    afterTest(t,()=>{if(prior)Object.defineProperty(globalThis,key,prior);else Reflect.deleteProperty(globalThis,key)})
  }
  const { hostStore } = await import('../src/lib/host/client.ts')
  assert.equal(hostStore,store,'the synchronizer must use the real fixture socket')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  const { useSettings } = await import('../src/features/settings/store.ts')
  const { watchPresentationAttributes,watchBackgroundOpacity }=await import('../src/app/window-presentation.ts')
  const { watchAway }=await import('../src/app/away.ts')
  const { MessageList }=await import('../src/features/chat/MessageList.tsx')
  const { isStill }=await import('../src/app/still-rule.ts')
  const { startFileSettings, readFileSettingsLive } = await import('../src/features/settings/start-file-sync.ts')
  // Import window modules before installing the miniature DOM; styling packages may insert CSS at import time.
  await import('../src/app/ui-drive-window.ts')
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis,'document')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=>{if(priorDocument)Object.defineProperty(globalThis,'document',priorDocument);else Reflect.deleteProperty(globalThis,'document')})
  const attrs=new Set<string>(), properties=new Map<string,string>(), datasets=page.document.documentElement.dataset
  Object.assign(page.document.documentElement,{style:{setProperty:(name:string,value:string)=>properties.set(name,value)},toggleAttribute:(name:string,force:boolean)=>{if(force)attrs.add(name);else attrs.delete(name)}})
  Object.assign(page.document,{getAnimations:()=>[]})
  let stopAttributes=watchPresentationAttributes(),stopOpacity=watchBackgroundOpacity(),stopAway=watchAway({document:page.document,window:page.document.defaultView!})
  afterTest(t,()=>{stopAttributes();stopOpacity();stopAway()})
  const previous = [useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),useSettings.getState()] as const
  afterTest(t,()=>{useView.setState(previous[0],true);useSetup.setState(previous[1],true);useTour.setState(previous[2],true);useVoice.setState(previous[3],true);useSettings.setState(previous[4],true)})
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]}); useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  const query = page.document.querySelector.bind(page.document)
  const nodes = new Map<string,ReturnType<typeof page.element>>()
  let root:ReturnType<typeof page.element> | undefined
  Object.defineProperty(page.document,'querySelector',{configurable:true,value:(selector:string)=>selector==='[data-active-canvas-screen="settings"]' && page.mounted()==='settings' ? query('[data-active-canvas-screen]') : query(selector)})
  const mount = (screen:string) => {
    if(root)root.isConnected=false
    for(const node of nodes.values()) node.isConnected=false
    nodes.clear(); page.mount(screen==='project'?`project:${useView.getState().project}`:screen)
    if(screen!=='settings')return
    const main=query('[data-active-canvas-screen]') as unknown as ReturnType<typeof page.element>
    const owner=main.querySelector('[data-canvas-screen]')!
    root=Object.assign(page.element({settingsRoot:''}),{scrollTop:0})
    root.parentElement=page.content()
    const settingsRoot=root
    // Match the actual Movement tile's accessible name, independently of the CLI section map.
    const target=page.element();target.attrs.set('aria-label','Movement');target.parentElement=settingsRoot;nodes.set('movement',target)
    const backup=page.element();backup.attrs.set('aria-label','Backup');backup.parentElement=settingsRoot;nodes.set('backup',backup)
    settingsRoot.querySelectorAll=selector=>selector==='section[aria-label]'?[...nodes.values()]:[]
    const queryAll=main.querySelectorAll
    main.querySelectorAll=selector=>selector==='[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]'?[settingsRoot]:queryAll(selector)
    owner.contains=target=>target===settingsRoot||[...nodes.values()].some(node=>node===target)
    page.changed()
  }
  afterTest(t,useView.subscribe((next,prev)=>{if(next.screen!==prev.screen)queueMicrotask(()=>mount(next.screen))}))
  let stopFile=startFileSettings();afterTest(t,()=>stopFile())
  afterTest(t,()=>connection.stop())
  connection.start()
  await new Promise<void>((resolve,reject)=>{
    const timeout=setTimeout(()=>{stop();reject(Error('fixture socket did not become live'))},5000)
    const stop=store.subscribe(state=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){clearTimeout(timeout);stop();resolve()}})
  })
  const config = readFileSync(join(home,'config.json'))
  const run=(...args:string[])=>new Promise<{code:number,out:string,err:string}>(resolve=>{
    execFile(process.execPath,[cli,...args,'--home',home,'--json'],{cwd:temp,timeout:15000,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err}))
  })
  const checkPrivate = ({out,err}:{out:string;err:string}) => {
    assert.ok(!`${out}${err}`.includes(host.token));assert.ok(!`${out}${err}`.includes('private-settings-sentinel'))
  }
  const success=async(...args:string[])=>{const result=await run(...args);checkPrivate(result);assert.equal(result.code,0,`${args.join(' ')}: ${result.err}; mounted=${page.mounted()} intended=${useView.getState().screen}`);return JSON.parse(result.out)}
  const failure=async(...args:string[])=>{const result=await run(...args);checkPrivate(result);assert.notEqual(result.code,0,result.out);assert.equal(result.out,'');return result.err}
  const live=()=>success('settings','get','movement','--live')
  const revision=async()=> (await success('settings','revision')).version as string
  const canonical = async () => Promise.all(['usageEvents','feedback','agents','dailyTokens'].map(async key => (await success('settings','get',key)).canonical))
  const ordinary = await success('ui','state')
  assert.equal(ordinary.view.screen,'home');assert.equal(ordinary.view.visible,true);assert.equal(ordinary.view.overlay,null)
  const policyBefore = await canonical()
  assert.ok(policyBefore.every(row => row && Object.hasOwn(row,'value')))
  const initial=await revision()
  assert.equal(initial,hash(readFileSync(path)))
  // A real CLI route request; a view-store screen alone cannot attest focus.
  const opened=await success('open','settings','--section','movement')
  assert.equal(opened.view.settings.status,'applied');assert.equal(opened.view.settings.section,'movement')
  assert.equal(page.activeElement(),nodes.get('movement') as unknown as HTMLElement)
  assert.equal(page.mounted(),'settings')
  const reopened=await success('open','settings')
  assert.equal(reopened.view.screen,'settings');assert.equal(reopened.view.visible,true);assert.equal(reopened.view.settings,undefined)
  assert.equal(page.activeElement(),nodes.get('movement') as unknown as HTMLElement,'an unscoped repeat does not move focus')
  const first=await live()
  assert.deepEqual(first.window,{status:'applied',value:'still'}); assert.equal(first.value,'still')
  assert.deepEqual(first.effective,{status:'not observed'})
  assert.deepEqual(readFileSettingsLive('movement',new AbortController().signal),first.window)
  const saved=await success('settings','set','movement','lively','--if-version',initial)
  assert.equal(saved.status,'saved');assert.equal(saved.version,hash(readFileSync(path)))
  assert.deepEqual(saved.window,{status:'applied',version:saved.version})
  assert.deepEqual(saved.effective,{status:'not observed'})
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),{...original,movement:'lively'})
  assert.equal(datasets.motion,'lively');assert.equal(isStill(useSettings.getState().movement,true),false)
  assert.equal(useSettings.getState().movement,'lively');assert.equal((await live()).window.value,'lively')
  const bytes=readFileSync(path)
  assert.match(await failure('settings','set','movement','still','--if-version',initial),/stale|conflict/i)
  assert.deepEqual(readFileSync(path),bytes);assert.equal(useSettings.getState().movement,'lively')
  const reset=await success('settings','reset','movement','--if-version',saved.version)
  assert.equal(reset.status,'saved');assert.equal(reset.version,hash(readFileSync(path)))
  assert.deepEqual(reset.window,{status:'applied',version:reset.version})
  const effective=await live();assert.equal(effective.status,'unset');assert.deepEqual(effective.window,{status:'applied',value:'system'})
  assert.equal(useSettings.getState().movement,'system');assert.equal(datasets.motion,'system');assert.equal(isStill(useSettings.getState().movement,true),true);assert.equal(isStill(useSettings.getState().movement,false),false)
  const {movement:_, ...remaining}=original
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),remaining)
  for(const args of [['--section','unknown-section'],['--section'],['--section','movement','--section','movement']]) await failure('open','settings',...args)
  // Hidden/covered renderer: CAS may persist safely, but must not call it a live acknowledgment.
  page.dialog(true)
  const covered=await success('settings','set','movement','still','--if-version',reset.version)
  assert.equal(covered.status,'saved');assert.equal(covered.version,hash(readFileSync(path)))
  assert.deepEqual(covered.window,{status:'pending'})
  assert.deepEqual((await live()).window,{status:'pending'})
  await failure('open','settings','--section','movement')
  assert.deepEqual(covered.effective,{status:'not observed'})
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),original)
  assert.equal(useSettings.getState().movement,'system')
  page.dialog(false)
  const unblocked=await success('settings','reset','movement','--if-version',covered.version)
  assert.deepEqual(unblocked.window,{status:'applied',version:unblocked.version})
  assert.equal(useSettings.getState().movement,'system')
  for(const key of ['browser','secret','futureKey','usageEvents','feedback','agents','dailyTokens'])await failure('settings','get',key,'--live')
  // No form open: saved launch defaults are hints, never the active selection.
  assert.equal((await success('settings','get','newHobkin','--live')).window.status,'unavailable')
  assert.equal((await success('settings','get','lastCompute','--live')).window.status,'unavailable')
  const {useNewHobkin} = await import('../src/features/hobkins/store.ts')
  const hint = {form:'chat',engine:'tier',tier:'max',folder:'project',machine:'named',subagents:'local',workspace:'present',source:'project',admission:'not observed'}
  useNewHobkin.getState().openSheet()
  const dialog = page.overlayStack('dialog')[0]!
  const mountForm=()=>{
    const node=page.mark('launch','form',{'data-launch-hints':JSON.stringify(hint),'data-launch-hints-epoch':String(store.getState().epoch)})
    node.parentElement=dialog
    const matches=node.matches;node.matches=selector=>selector==='form'||matches(selector)
    return node
  }
  let form=mountForm()
  const launch = await success('settings','get','newHobkin','--live')
  assert.deepEqual(launch.window,{status:'applied',value:hint})
  assert.deepEqual(launch.effective,{status:'not observed'})
  assert.deepEqual((await success('settings','get','lastCompute','--live')).window,{status:'applied',value:hint})
  // Replace the saved file during the exact admitted form read; never pair a new
  // selection with an old revision in the production CLI's combined result.
  const beforeLaunchRead = readFileSync(path)
  const queryAll = page.document.querySelectorAll.bind(page.document)
  let replaceSaved = true
  Object.defineProperty(page.document,'querySelectorAll',{configurable:true,value:(selector:string)=>{
    if (selector==='[data-launch-hints]' && replaceSaved) {
      replaceSaved=false
      writeFileSync(path, JSON.stringify({...remaining,newHobkin:{cwd:'~',engine:{kind:'tier',tier:'fast'}}}),{mode:0o600})
    }
    return queryAll(selector)
  }})
  try {
    const replaced = await success('settings','get','newHobkin','--live')
    assert.equal(replaced.version,hash(beforeLaunchRead));assert.deepEqual(replaced.window,{status:'stale'})
  } finally {
    Object.defineProperty(page.document,'querySelectorAll',{configurable:true,value:queryAll})
    writeFileSync(path,beforeLaunchRead,{mode:0o600})
  }
  let formReads=0
  Object.defineProperty(page.document,'querySelectorAll',{configurable:true,value:(selector:string)=>{
    if (selector==='[data-launch-hints]' && ++formReads===3) {
      form.isConnected=false
      form=mountForm() // same selection, different native form
    }
    return queryAll(selector)
  }})
  try {
    const replacedForm=await success('settings','get','newHobkin','--live')
    assert.deepEqual(replacedForm.window,{status:'stale'})
  } finally { Object.defineProperty(page.document,'querySelectorAll',{configurable:true,value:queryAll}) }
  form.attrs.set('data-launch-hints-epoch',String(store.getState().epoch-1));page.changed()
  assert.equal((await success('settings','get','newHobkin','--live')).window.status,'unavailable')
  form.isConnected=false;page.overlayStack();useNewHobkin.getState().closeSheet()
  assert.equal(useSettings.getState().sound,false);assert.equal(useSettings.getState().usageEvents,false);assert.equal(useSettings.getState().feedback,false)
  assert.deepEqual(await canonical(),policyBefore)
  // B32: headless inventory is independent of the window; opening the exact existing backup
  // section acknowledges only mounted, visible focus, not a restore/backup/restart operation.
  useView.getState().toggleSettings()
  const listing=await success('backup','list')
  assert.equal(listing.status,'read');assert.deepEqual(listing.backups,[])
  assert.equal((await success('backup','status')).status,'read')
  const backupOpened=await success('open','settings','--section','backup')
  assert.deepEqual(backupOpened.view.settings,{kind:'open-settings',status:'applied',section:'backup'})
  assert.equal(page.activeElement(),nodes.get('backup') as unknown as HTMLElement)
  page.dialog(true)
  await failure('open','settings','--section','backup')
  assert.equal((await success('backup','status')).status,'read')
  page.dialog(false)
  // Close never fabricates a destination or focus. It returns the recorded native screen and waits for the new owner.
  const originalFocusCalls=page.focusCalls()
  const closed=await success('settings','close')
  assert.deepEqual(closed.view.settings,{kind:'close-settings',status:'applied',returnedTo:'home'})
  assert.equal(page.mounted(),'home');assert.equal(closed.view.focus,null);assert.equal(page.focusCalls(),originalFocusCalls)
  const missing=await success('settings','back');assert.equal(missing.view.settings.status,'unavailable')
  useView.getState().openMenuScreen('reports')
  await success('open','settings','--section','movement')
  const field=page.element();field.parentElement=root!;field.matches=selector=>selector.includes('input');field.focus()
  assert.equal((await success('settings','back')).view.settings.status,'pending')
  await failure('open','settings','--section','movement')
  assert.equal(page.activeElement(),field)
  assert.equal(page.mounted(),'settings')
  assert.deepEqual((await live()).window,{status:'pending'})
  const dirtySave=await success('settings','set','typeFace','figtree','--if-version',await revision())
  assert.deepEqual(dirtySave.window,{status:'pending'});assert.equal(datasets.type,'space-grotesk')
  nodes.get('movement')!.focus()
  assert.equal((await success('settings','reset','typeFace','--if-version',dirtySave.version)).window.status,'applied')
  const back=await success('settings','back');assert.deepEqual(back.view.settings,{kind:'close-settings',status:'applied',returnedTo:'reports'})
  assert.equal(page.mounted(),'reports')
  await success('open','settings','--section','movement')
  useView.setState({settingsReturn:null})
  const noReturn=await success('settings','back');assert.equal(noReturn.view.settings.status,'unavailable');assert.equal(page.mounted(),'settings')
  useView.setState({settingsReturn:'reports'})
  assert.equal((await success('settings','close')).view.settings.returnedTo,'reports')
  useView.getState().openProject('synthetic-project')
  await success('open','settings','--section','movement')
  assert.equal(useView.getState().settingsReturn,'project')
  useView.setState({project:'different-project'})
  assert.equal((await success('settings','close')).view.settings.status,'pending');assert.equal(page.mounted(),'settings')
  useView.setState({project:'synthetic-project'})
  const projectReturn=await success('settings','close');assert.deepEqual(projectReturn.view.settings,{kind:'close-settings',status:'applied',returnedTo:'project'})
  assert.equal(page.mounted(),'project:synthetic-project');assert.equal(projectReturn.view.focus,null)
  assert.ok(!JSON.stringify(projectReturn).includes('synthetic-project'))

  // The same authenticated CAS drive exercises real CSS attributes/style, idle animation consumer and chat reveal branch.
  type VisualValues = {movement:'system'|'still'|'lively';animationIdleSeconds:number;systemMonitor:boolean;messageReveal:'natural'|'blocks';typeFace:'space-grotesk'|'figtree';fontSize:'default'|'large';backgroundOpacity:number}
  const entry={kind:'message',role:'assistant',state:'writing',key:'live:0',text:'Unfinished paragraph ',at:null} as const
  const drawReply=()=>{
    // React's server renderer reads Zustand's initial snapshot; supply the actually hydrated store choice
    // for this real component render, without substituting or reimplementing the message consumer.
    const snapshot=useSettings.getInitialState(), prior=snapshot.messageReveal
    snapshot.messageReveal=useSettings.getState().messageReveal
    try {return renderToStaticMarkup(createElement(MessageList,{days:[{key:'today',label:'Today',entries:[entry]}],epoch:1,scroll:{pinned:true,scroller:{current:null},content:{current:null},jumpToLatest(){},stick(){},scrollByPage(){},onScroll(){}},empty:''}))}
    finally {snapshot.messageReveal=prior}
  }
  const waitResting=()=>new Promise<void>((resolve,reject)=>{
    if(attrs.has('data-resting'))return resolve()
    const root=page.document.documentElement, toggle=root.toggleAttribute.bind(root)
    const timeout=setTimeout(()=>{root.toggleAttribute=toggle;reject(Error('idle consumer did not rest'))},3000)
    root.toggleAttribute=(name:string,force?:boolean)=>{const result=toggle(name,force);if(name==='data-resting'&&force){clearTimeout(timeout);root.toggleAttribute=toggle;resolve()}return result}
  })
  const assertVisual=(v:VisualValues)=>{
    assert.equal(datasets.motion,v.movement);assert.equal(datasets.type,v.typeFace);assert.equal(datasets.fontSize,v.fontSize)
    assert.equal(properties.get('--hb-opacity'),String(v.backgroundOpacity))
    assert.equal(useSettings.getState().systemMonitor,v.systemMonitor)
    assert.equal(drawReply().includes('Unfinished paragraph'),v.messageReveal==='natural')
    assert.equal(attrs.has('data-resting'),v.animationIdleSeconds===1)
  }
  const visualDefaults:VisualValues={movement:'system',animationIdleSeconds:30,systemMonitor:true,messageReveal:'natural',typeFace:'space-grotesk',fontSize:'default',backgroundOpacity:1}
  page.document.defaultView!.dispatchEvent(new Event('keydown'))
  assertVisual(visualDefaults)
  const visual:VisualValues={movement:'still',animationIdleSeconds:1,systemMonitor:false,messageReveal:'blocks',typeFace:'figtree',fontSize:'large',backgroundOpacity:.4}
  const list=await success('settings','list')
  assert.ok(JSON.stringify(list).includes('animationIdleSeconds') && JSON.stringify(list).includes('figtree'))
  let version=await revision()
  for(const [key,value] of Object.entries(visual)) {
    const row=await success('settings','set',key,String(value),'--if-version',version)
    assert.deepEqual(row.window,{status:'applied',version:row.version});version=row.version
    const state=await success('settings','get',key,'--live')
    assert.equal(state.window.value,value);assert.equal(state.schema.source,'window-preference');assert.equal(state.schema.default,visualDefaults[key as keyof VisualValues])
  }
  await waitResting();assertVisual(visual);assert.equal(isStill(useSettings.getState().movement,false),true)
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),{...remaining,...visual})
  // Simulate a fresh window's local preference cache and remount the real consumers + file sync against the same synthetic home.
  stopFile();stopAttributes();stopOpacity();stopAway()
  useSettings.setState(visualDefaults)
  stopAttributes=watchPresentationAttributes();stopOpacity=watchBackgroundOpacity();stopAway=watchAway({document:page.document,window:page.document.defaultView!})
  const hydrated=new Promise<void>((resolve,reject)=>{
    const timeout=setTimeout(()=>{off();reject(Error('fixture reload did not hydrate'))},5000)
    const off=useSettings.subscribe(state=>{if(state.typeFace==='figtree'&&state.fontSize==='large'){clearTimeout(timeout);off();resolve()}})
  })
  stopFile=startFileSettings();await hydrated
  // The idle consumer schedules the new 1s deadline from the fresh window's presence clock, not the previous timer.
  await waitResting()
  assertVisual(visual)
  for(const key of Object.keys(visual)) {
    const row=await success('settings','reset',key,'--if-version',version);version=row.version
    assert.deepEqual(row.window,{status:'applied',version:row.version})
  }
  page.document.defaultView!.dispatchEvent(new Event('keydown'))
  assertVisual(visualDefaults);assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),remaining)
  assert.equal(archiveCalls,0)
  assert.deepEqual(readFileSync(join(home,'config.json')),config);assert.equal(modelCalls,0)
})
