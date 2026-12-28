import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { ExtensionsDriveReceipt } from 'hobkin/src/cli/extensions-command.mjs'
import type { MemoryDriveReceipt } from 'hobkin/src/cli/memory-drive-contract.mjs'
import type { MemoryNowDriveReceipt } from 'hobkin/src/cli/memory-now-drive-contract.mjs'
import type { ExtensionSelection } from '../src/app/extensions-window-drive.ts'
import type { MemoryFilter } from '../src/features/memory/groups.ts'
import type { NowPending } from '../src/features/memory/now-handoff.ts'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { piPackage, writeSettings } from '../../host/test/pi-folder.ts'
import { resolveDataRoot } from 'hobkin/src/cli/migration/admission.mjs'
import { memoryOperationsAt } from '../../host/src/memories.ts'
import type { MemorySaved } from '#shared/protocol/memory.ts'
import { createStore } from 'zustand/vanilla'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const isolated = 'HOBKIN_RESOURCES_MULTI_DOMAIN_ISOLATED'
const execute = (args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout = 12_000) => new Promise<{status: number | string | null; stdout: string; stderr: string}>(resolve => {
  execFile(process.execPath, args, { cwd, env, timeout }, (error, stdout, stderr) => resolve({status: error ? error.code ?? error.signal ?? null : 0, stdout, stderr}))
})

test('public Extensions, Memory and Right now commands reach authenticated mounted owners without performing protected changes', { timeout: 120_000 }, async t => {
  // client.ts captures its real connection on first import. Keep this journey independent of other renderer tests.
  if (process.env[isolated] !== '1') {
    const temp = temporaryDirectory(t), home = join(temp, 'home'), agent = join(home, 'client', 'scripted-agent')
    mkdirSync(agent, {recursive:true})
    const result = await execute(['test', fileURLToPath(import.meta.url)], temp, {HOME:temp, XDG_CONFIG_HOME:temp, HOBKIN_HOME:home, PI_CODING_AGENT_DIR:agent, PI_OFFLINE:'1', PATH:'', [isolated]:'1'}, 115_000)
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    return
  }
  const temp = process.env.HOME!, home = join(temp, 'home'), agent = process.env.PI_CODING_AGENT_DIR!
  assert.equal(process.env.HOBKIN_HOME, home)
  assert.equal(agent, join(home, 'client', 'scripted-agent'))
  assert.match(temp, /hobkin-client-/)
  const packageFolder = piPackage(join(temp, 'fixture-local-package'), 'fixture-local-package', {version:'1.0.0',extensions:['extensions/same.ts']})
  const extension = join(packageFolder, 'extensions', 'same.ts'), absent = join(temp, 'absent-package', 'same.ts')
  const twin = join(agent, 'extensions', 'same.ts')
  mkdirSync(join(agent, 'extensions'), {recursive:true})
  writeFileSync(twin, 'export default function extension() {}\n')
  // Only a local package; an invented nonexistent npm executable and no PATH keep discovery offline.
  writeSettings(agent, {packages:[packageFolder], npmCommand:[join(temp, 'never-run-npm')]})
  const settingsPath = join(agent, 'settings.json'), settingsBefore = readFileSync(settingsPath)
  const extensionBefore = readFileSync(extension), packageBefore = readFileSync(join(packageFolder,'package.json'))
  let replies = 0
  const host = await hostFor(t, {root:home, integrationFolder:[], keychain:false, scripted:{reply:()=>{replies++;return {text:'INERT'}}}})
  // Seed disposable data through the native service, not a CLI write. The existing native unit tests own confirmation/write semantics.
  const data = resolveDataRoot(home), memory = await memoryOperationsAt(data)
  const kept = await memory.save({name:'fixture-kept',description:'Invented public marker',kind:'user',text:'Public fixture body'}) as MemorySaved
  const hidden = await memory.save({name:'fixture-private',description:'SECRET_PRIVATE_FIXTURE_MARKER',kind:'user',private:true,text:'SECRET_PRIVATE_FIXTURE_BODY'}) as MemorySaved
  assert.ok(kept.saved && kept.change && hidden.saved)
  const rightNow = join(data, 'memory.md')
  writeFileSync(rightNow, '- Duplicate fixture\n- Duplicate fixture\n')
  const publicFile = join(data,'memories','fixture-kept.md'), privateFile = join(data,'memories','private','fixture-private.md')
  const publicBefore = readFileSync(publicFile), privateBefore = readFileSync(privateFile), nowBefore = readFileSync(rightNow)

  const store = createStore(() => initialHostState), page = mountedPage()
  const connection = new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:msg=>store.setState(s=>applyHostMessage(s,msg),true),onLink:link=>store.setState(s=>applyLink(s,link),true),createUiDrive:async()=>(await import('../src/app/ui-drive-window.ts')).createMountedUiDrive(page.document)})
  for (const [key,value] of Object.entries({location:{search:''},MutationObserver:page.Observer,__hobkinHost:{store,connection,holds:0},requestAnimationFrame:(callback:()=>void)=>setTimeout(callback,0),cancelAnimationFrame:clearTimeout})) {
    const prior = Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    afterTest(t,()=>{if(prior)Object.defineProperty(globalThis,key,prior);else Reflect.deleteProperty(globalThis,key)})
  }
  const {hostStore} = await import('../src/lib/host/client.ts')
  assert.equal(hostStore,store)
  const {useView} = await import('../src/app/view-store.ts')
  const {useSetup} = await import('../src/features/onboarding/store.ts')
  const {useTour} = await import('../src/features/tour/store.ts')
  const {useVoice} = await import('../src/features/voice/store.ts')
  const {extensionActions,useExtensions} = await import('../src/features/extensions/store.ts')
  const {mountExtensions} = await import('../src/app/extensions-window-drive.ts')
  const {memoryStore} = await import('../src/features/memory/use-memories.ts')
  const {mountMemoryDrive,memoryControlReceipt} = await import('../src/app/memory-window-drive.ts')
  const {mountMemoryNowWindow,cancelMemoryNowHandoff} = await import('../src/app/memory-now-window-drive.ts')
  // Import the mounted reader before exposing the minimal document (style modules can inspect it at import).
  await import('../src/app/ui-drive-window.ts')
  const priorDocument=Object.getOwnPropertyDescriptor(globalThis,'document')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=>{if(priorDocument)Object.defineProperty(globalThis,'document',priorDocument);else Reflect.deleteProperty(globalThis,'document')})
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  afterTest(t,()=>connection.stop())
  connection.start()
  await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>{stop();reject(Error('No authenticated mounted seat'))},5_000)
    const stop=store.subscribe(state=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){clearTimeout(timer);stop();resolve()}})
  })

  type Element = ReturnType<typeof page.element>
  const scrollable = (node:Element) => Object.assign(node,{scrollIntoView:()=>{}})
  let cleanup = ()=>{}, selected:ExtensionSelection|null = null, intent:string|null = null, pending:NowPending|undefined
  let filter:MemoryFilter = 'all', query = ''
  let rows:Element[] = [], edit:Element|undefined, undo:Element|undefined
  let rendererError:unknown
  const mount = (screen:string) => {
    cleanup();page.mount(screen)
    const root=page.content(), element=root as unknown as HTMLElement
    if(screen==='extensions'){
      selected=null;intent=null
      let selectedNode:Element|undefined, confirmationNode:Element|undefined
      const present=(target:ExtensionSelection|null, nextIntent:string|null)=>{
        selected=target;intent=nextIntent
        selectedNode=target?scrollable(page.element({extensionSelection:'path' in target?target.path:target.source})):undefined
        confirmationNode=target&&'path' in target&&nextIntent?page.element({extensionConfirm:target.path,extensionIntent:nextIntent}):undefined
        page.changed()
      }
      root.querySelectorAll=s=>s==='[data-extension-selection]'&&selectedNode?[selectedNode]:s==='[data-extension-confirm]'&&confirmationNode&&intent?[confirmationNode]:[]
      root.querySelector=s=>root.querySelectorAll(s)[0]??null
      cleanup=mountExtensions({root:element,select:target=>present(target,null),prepare:(choice,on)=>present({path:choice.entry.path},on?'enable':'disable')})
      void extensionActions(true).refresh().catch(error=>{rendererError=error})
    }else if(screen==='memory'){
      filter='all';query='';pending=undefined
      let confirmation:Element|undefined
      const render=()=>{
        rows=memoryStore.getState().list?.memories.map(entry=>{
          const row=scrollable(page.element({memory:entry.name,memoryPrivate:String(Boolean(entry.private)),memoryVersion:entry.version??''}))
          row.parentElement=root
          const change=memoryStore.getState().saved[entry.name]
          if(change)row.dataset.memoryChange=change
          const editControl=scrollable(page.element()), undoControl=scrollable(page.element())
          editControl.parentElement=row;undoControl.parentElement=row
          row.querySelectorAll=s=>s==='[data-row-edit]'?[editControl]:s==='[data-row-undo], [data-memory-undo] button'&&change?[undoControl]:[]
          if(entry.name==='fixture-kept'){edit=editControl;undo=undoControl}
          return row
        })??[]
        page.changed()
      }
      root.querySelectorAll=s=>s==='[data-memory]'?rows:[]
      root.querySelector=s=>s==='[data-now-confirmation]'?confirmation??null:null
      const stop=memoryStore.subscribe(render)
      const closeMemory=mountMemoryDrive({root:element,current:()=>({filter,query}),select:(f,q)=>{filter=f;query=q;render()}})
      const closeNow=mountMemoryNowWindow({root:element,searching:()=>Boolean(query),present:value=>{pending=value;confirmation=value?page.element({nowConfirmation:''}):undefined;page.changed()}})
      cleanup=()=>{stop();closeMemory();closeNow();memoryStore.left()}
      memoryStore.opened();render()
    }else cleanup=()=>{}
  }
  const stop=useView.subscribe((next,prior)=>{if(next.screen!==prior.screen)queueMicrotask(()=>mount(next.screen))})
  afterTest(t,()=>{stop();cleanup()})
  const run=async(...args:string[])=>{
    const result=await execute([cli,...args,'--json','--home',home],temp,{HOME:temp,HOBKIN_HOME:home,PI_OFFLINE:'1',PATH:''})
    assert.ok(!result.stdout.includes(host.token));assert.doesNotMatch(result.stdout,/SECRET_PRIVATE_FIXTURE|Invented public marker|Public fixture body/)
    if(rendererError)throw rendererError
    return result
  }
  const ok=async<T>(field:string,...args:string[]):Promise<T>=>{const result=await run(...args);assert.equal(result.status,0,`${args.slice(0,2).join(' ')}: ${result.stderr}`);return JSON.parse(result.stdout).view[field] as T}
  const unavailable=async(...args:string[])=>{const result=await run(...args);assert.equal(result.status,1,result.stderr);assert.match(result.stderr,/UI request failed \(unavailable\)/);return result}
  const ext=(...args:string[])=>ok<ExtensionsDriveReceipt>('extensionsDrive',...args)
  const mem=(...args:string[])=>ok<MemoryDriveReceipt>('memoryDrive',...args)
  const now=(...args:string[])=>ok<MemoryNowDriveReceipt>('memoryNowDrive',...args)
  const catalog=await ext('extensions','list')
  const pkg=catalog.catalog.packages.find(item=>item.source===packageFolder)
  assert.ok(pkg?.installed);assert.equal(pkg.extensions[0]?.path,extension)
  assert.ok(catalog.catalog.own.some(item=>item.path===twin))
  assert.deepEqual((await ext('open','extensions','--package',packageFolder)).selection,{source:packageFolder})
  assert.deepEqual((await ext('extensions','show',extension)).selection,{path:extension})
  const offered=await ext('extensions','disable',extension)
  assert.equal(offered.status,'awaiting-user');assert.equal(offered.persisted,false);assert.equal(intent,'disable');assert.deepEqual(selected,{path:extension})
  assert.deepEqual(readFileSync(settingsPath),settingsBefore);assert.deepEqual(readFileSync(extension),extensionBefore);assert.deepEqual(readFileSync(join(packageFolder,'package.json')),packageBefore)
  intent=null;page.changed() // inert native owner cancels, not a CLI effect
  await unavailable('extensions','disable',absent)
  const removed=extension+'.gone';renameSync(extension,removed)
  await unavailable('extensions','disable',extension)
  assert.equal(intent,null);assert.equal(existsSync(absent),false);assert.equal(existsSync(extension),false)
  renameSync(removed,extension)
  assert.deepEqual(readFileSync(settingsPath),settingsBefore)
  assert.ok(useExtensions.getState().live)

  const opened=await mem('open','memory','--name','fixture-kept')
  assert.equal(opened.status,'revealed');assert.ok(opened.receipt);assert.equal(page.activeElement(),rows.find(row=>row.dataset.memory==='fixture-kept'))
  assert.equal((await mem('memory','edit',opened.receipt)).status,'human-handoff');assert.equal(page.activeElement(),edit)
  // Inert owner reproduces the exact saved-change marker from the fixture's native save; no save/undo from the CLI.
  memoryStore.setState({saved:{'fixture-kept':kept.change}})
  const version=memoryStore.memoryNamed('fixture-kept')?.version
  const undoReceipt=memoryControlReceipt('fixture-kept',version,kept.change)
  assert.ok(undoReceipt)
  assert.equal((await mem('memory','undo',undoReceipt)).status,'human-handoff');assert.equal(page.activeElement(),undo)
  assert.deepEqual(memoryStore.getState().drafts,{})
  assert.equal(memoryStore.memoryNamed('fixture-private')?.private,true)
  const privateLookup=await unavailable('open','memory','--name','fixture-private'), absentLookup=await unavailable('open','memory','--name','fixture-absent')
  assert.deepEqual(privateLookup,absentLookup);assert.equal(page.activeElement(),undo);assert.equal(filter,'all');assert.equal(query,'')
  assert.deepEqual(readFileSync(publicFile),publicBefore);assert.deepEqual(readFileSync(privateFile),privateBefore)

  assert.deepEqual(await mem('open','memory','--filter','now'),{op:'open',status:'revealed',private:false,filter:'now'})
  assert.equal(filter,'now')
  const shown=await now('memory','now','show')
  assert.ok(shown.op==='show');assert.match(shown.version,/^[a-f0-9]{64}$/);assert.notEqual(shown.version,version)
  assert.deepEqual(shown.rows,[{row:1,text:'Duplicate fixture'},{row:2,text:'Duplicate fixture'}])
  assert.deepEqual(await now('memory','now','edit','--version',shown.version,'--row','2','Replacement fixture'),{op:'edit',status:'awaiting-user'})
  assert.deepEqual(pending?.change,{action:'replace',version:shown.version,row:2,item:'Duplicate fixture',text:'Replacement fixture'})
  assert.deepEqual(readFileSync(rightNow),nowBefore)
  cancelMemoryNowHandoff();assert.equal(pending,undefined);assert.deepEqual(readFileSync(rightNow),nowBefore)
  assert.deepEqual(await now('memory','now','show'),shown)
  // A new fixture revision, not a native confirmation, invalidates the old CLI revision.
  writeFileSync(rightNow,'- Duplicate fixture\n- Changed elsewhere\n');await memoryStore.read()
  const revised=await now('memory','now','show');assert.ok(revised.op==='show');assert.notEqual(revised.version,shown.version)
  await unavailable('memory','now','remove','--version',shown.version,'--row','2')
  assert.equal(pending,undefined);assert.equal(readFileSync(rightNow,'utf8'),'- Duplicate fixture\n- Changed elsewhere\n')
  assert.deepEqual(readFileSync(settingsPath),settingsBefore);assert.deepEqual(readFileSync(publicFile),publicBefore);assert.deepEqual(readFileSync(privateFile),privateBefore)
  assert.equal(replies,0)
})
