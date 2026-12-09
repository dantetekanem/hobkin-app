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
const isolatedProcess = 'HOBKIN_SETTINGS_CLI_ROUNDTRIP_ISOLATED'

test('public settings journey: committed section, live store read, exact save and reset without policy changes', { timeout: 60000 }, async t => {
  // client.ts captures the window's singleton on first import. A prior test file may have loaded it
  // with its own store, so run this real-socket scenario in a clean module graph, not against a mock.
  if (process.env[isolatedProcess] !== '1') {
    const child = await new Promise<{ code: number; out: string; err: string }>(resolve => {
      execFile(process.execPath, ['test', fileURLToPath(import.meta.url)], {
        timeout: 30_000,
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
  const { startFileSettings, readFileSettingsLive } = await import('../src/features/settings/start-file-sync.ts')
  // Import window modules before installing the miniature DOM; styling packages may insert CSS at import time.
  await import('../src/app/ui-drive-window.ts')
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis,'document')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=>{if(priorDocument)Object.defineProperty(globalThis,'document',priorDocument);else Reflect.deleteProperty(globalThis,'document')})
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
    nodes.clear(); page.mount(screen)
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
  afterTest(t,startFileSettings())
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
  assert.equal(useSettings.getState().movement,'lively');assert.equal((await live()).window.value,'lively')
  const bytes=readFileSync(path)
  assert.match(await failure('settings','set','movement','still','--if-version',initial),/stale|conflict/i)
  assert.deepEqual(readFileSync(path),bytes);assert.equal(useSettings.getState().movement,'lively')
  const reset=await success('settings','reset','movement','--if-version',saved.version)
  assert.equal(reset.status,'saved');assert.equal(reset.version,hash(readFileSync(path)))
  assert.deepEqual(reset.window,{status:'applied',version:reset.version})
  const effective=await live();assert.equal(effective.status,'unset');assert.deepEqual(effective.window,{status:'applied',value:'system'})
  assert.equal(useSettings.getState().movement,'system')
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
  for(const key of ['browser','secret','futureKey','usageEvents','feedback','agents','dailyTokens','newHobkin'])await failure('settings','get',key,'--live')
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
  assert.equal(archiveCalls,0)
  assert.deepEqual(readFileSync(join(home,'config.json')),config);assert.equal(modelCalls,0)
})
