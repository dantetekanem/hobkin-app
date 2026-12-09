import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createStore } from 'zustand/vanilla'
import { defineIntegration } from '#shared/integration/manifest.ts'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { ReviewedWindow } from '../../host/src/reviewed-window.ts'
import { afterTest, hostFor } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { createHash } from 'node:crypto'

const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
const full = 'Useful: private fixture report body'
const short = 'Private fixture short body'
const first = 'journey:first', second = 'journey:second'

test('the public command reads the mounted report rather than the title, request or cached receipt', { timeout: 45000 }, async t => {
  const home = process.env.HOBKIN_HOME!, temp = process.env.HOME!
  assert.ok(process.env.HOBKIN_REPORT_JOURNEY_FIXTURE === '1' && temp.includes('desktop-report-journey-'), 'fixture must run through its isolated subprocess')
  assert.equal(home, join(temp, 'home'))
  initialize(home, { cwd: home })
  mkdirSync(join(home, 'runtime'), { recursive: true, mode: 0o700 })
  const rows = [first, second].map((id, i) => ({ id, title: 'Same fixture title', at: `2026-01-0${i+1}T00:00:00Z`, outcome: 'imported', origin:'fixture', path:'fixture', body: full }))
  writeFileSync(join(home, 'runtime/imported-reports.json'), JSON.stringify({ version: 1, reports: rows }), {mode:0o600})
  const reportPath = (id:string, suffix:string) => join(home,'reports',createHash('sha256').update(id).digest('hex')+suffix)
  mkdirSync(join(home,'reports'),{recursive:true,mode:0o700})
  rows.forEach(({id})=>writeFileSync(reportPath(id,'.md'),full,{mode:0o600}))
  writeFileSync(reportPath(first,'.short.md'),short,{mode:0o600})
  let modelCalls = 0
  const integration = 'report-origin', screen = 'report-origin-page'
  mkdirSync(join(temp, 'reviewed-window'))
  writeFileSync(join(temp, 'reviewed-window/window.js'), '/* inert fixture */')
  const manifest = defineIntegration({id:integration, name:'Origin', line:'Fixture', commands:{}, screens:[{id:screen,label:'Origin',line:'Fixture',keywords:[]}]})
  const host = await hostFor(t, { root: home, keychain:false, integrationFolder:[{folder:integration, manifest, external:true, window:new ReviewedWindow(temp)}], scripted:{reply:()=> {modelCalls++; return {text:'Unexpected model call'}}} })
  const page = mountedPage(), store = createStore(() => initialHostState)
  const connection = new HostConnection({
    discover: async () => ({ url:host.url, token:host.token }),
    createSocket: url => new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,
    onMessage: message => store.setState(state=>applyHostMessage(state,message),true),
    onLink: link => store.setState(state=>applyLink(state,link),true),
    createUiDrive: async () => (await import('../src/app/ui-drive-window.ts')).createMountedUiDrive(page.document),
  })
  for (const [key,value] of Object.entries({ location:{search:''}, MutationObserver:page.Observer, __hobkinHost:{store,connection,holds:0} })) {
    Object.defineProperty(globalThis,key,{configurable:true,value})
    afterTest(t,()=> { Reflect.deleteProperty(globalThis,key) })
  }
  const {hostStore} = await import('../src/lib/host/client.ts')
  assert.equal(hostStore,store)
  const {useView} = await import('../src/app/view-store.ts')
  const {useSetup} = await import('../src/features/onboarding/store.ts')
  const {useTour} = await import('../src/features/tour/store.ts')
  const {useVoice} = await import('../src/features/voice/store.ts')
  const {useReports, watchReportRead} = await import('../src/features/reports/store.ts')
  await import('../src/app/ui-drive-window.ts')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=> { Reflect.deleteProperty(globalThis,'document') })
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]}); useSetup.setState({open:false}); useTour.setState({open:false}); useVoice.setState({open:false})
  afterTest(t,()=>connection.stop()); connection.start()
  await new Promise<void>((resolve,reject)=> {
    const timer=setTimeout(()=> { stop(); reject(Error('fixture socket not ready')) },5000)
    const stop=store.subscribe(state=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){clearTimeout(timer);stop();resolve()}})
  })
  assert.deepEqual(useReports.getState().inbox.reports.map(r=>[r.id,r.title,r.short??null]).sort(), [[first,'Same fixture title',short],[second,'Same fixture title',null]])
  // Only the React commit/paint and the native toggle event are simulated. The registration,
  // report identity inspection, store selection, native dwell lifetime and socket are production code.
  const {commitReportPage} = await import('../src/features/reports/report-drive-binding.ts')
  const {shortOf} = await import('../src/features/reports/report.ts')
  type Node = ReturnType<typeof page.element>
  let root:Node|undefined, reader:Node|undefined, article:Node|undefined, part:Node|undefined, toggle:Node|undefined
  let mountedReport: string|null=null, releasePage=()=>{}, stopDwell=()=>{}, expanded=false, toggles=0
  let takeoverOnToggle=false
  const children=new Map<Node,Node[]>()
  function descendants(node:Node):Node[] { return (children.get(node)??[]).flatMap(child=>[child,...descendants(child)]) }
  function queries(node:Node) {
    node.querySelectorAll=selector=>descendants(node).filter(child=>child.matches(selector))
    node.querySelector=selector=>node.querySelectorAll(selector)[0]??null
    node.contains=other=>node===other||descendants(node).includes(other as Node)
  }
  function append(parent:Node,dataset:Record<string,string>) {
    const node=page.element(dataset); node.parentElement=parent
    const siblings=children.get(parent)??[];siblings.push(node);children.set(parent,siblings)
    parent.firstElementChild=siblings[0]!;queries(node);return node
  }
  function drop(node:Node|undefined) {
    if(!node)return
    for(const child of descendants(node)) child.isConnected=false
    node.isConnected=false
    const parent=node.parentElement
    if(parent)children.set(parent,(children.get(parent)??[]).filter(child=>child!==node))
  }
  function clearReader() {
    if(root) { delete root.dataset.uiDriveSelection;delete root.dataset.uiDriveEntityId }
    releasePage();stopDwell();drop(reader);reader=article=toggle=part=undefined;mountedReport=null
  }
  afterTest(t,()=>clearReader())
  function repaint() {
    if(!article||!toggle)return
    drop(part); part=undefined
    toggle.attrs.set('aria-expanded',String(expanded))
    if(expanded)part=append(article,{reportDrivePart:'full'})
    page.changed()
  }
  function commit() {
    const screen=useView.getState().screen
    if(page.mounted()!==screen) {clearReader();drop(root);root=undefined;page.mount(screen)}
    if(screen!=='reports')return
    if(!root) {
      const content=page.content();children.set(content,[]);queries(content)
      root=append(content,{reportDriveRoot:'',uiDriveEntityKind:'report'});content.dataset.uiDriveContent='reports'
      const main=page.document.querySelector('[data-active-canvas-screen]') as unknown as Node
      const section=main.querySelector('[data-canvas-screen]')!;section.contains=other=>section===other||content.contains(other)
    }
    const state=useReports.getState(), report=state.inbox.reports.find(row=>row.id===state.openId)
    if(report?.id===mountedReport)return
    clearReader()
    if(!report)return
    mountedReport=report.id;expanded=false;root.dataset.uiDriveSelection=report.id;root.dataset.uiDriveEntityId=report.id
    reader=append(root,{reader:report.id});const readerPage=append(reader,{readerPage:report.id})
    article=append(readerPage,{reportDrivePage:''})
    const nativeShort=shortOf(report)
    if(nativeShort) {
      append(article,{reportDrivePart:'short'})
      toggle=append(article,{uiDriveControl:'report-full'});toggle.attrs.set('role','button');toggle.attrs.set('aria-expanded','false')
      Object.assign(toggle,{click:()=>{
        toggles++;expanded=!expanded;repaint()
        if(takeoverOnToggle) { takeoverOnToggle=false; useView.getState().openMenuScreen('home') }
      }})
    } else part=append(article,{reportDrivePart:'full'})
    releasePage=commitReportPage(article as unknown as HTMLElement,report,nativeShort)
    stopDwell=watchReportRead(report.id)
    reader.focus();page.changed()
  }
  const ordinaryDocumentQuery=page.document.querySelectorAll.bind(page.document)
  Object.defineProperty(page.document,'querySelectorAll',{configurable:true,value:(selector:string)=> selector==='[data-active-canvas-screen="reports"] [data-canvas-screen="reports"] > [data-ui-drive-content]' ? page.mounted()==='reports'&&root?[page.content()]:[] : ordinaryDocumentQuery(selector)})
  afterTest(t,useView.subscribe(()=>queueMicrotask(commit)))
  afterTest(t,useReports.subscribe(()=>queueMicrotask(commit)))
  const run=(...args:string[])=>new Promise<{code:number,out:string,err:string}>(resolve=>{
    execFile(process.execPath,[cli,...args,'--json'],{cwd:temp,timeout:12000,env:{HOME:temp,XDG_CONFIG_HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err}))
  })
  const privateOutput=(result:{out:string,err:string})=>{
    for(const text of [host.token,full,short,'Same fixture title'])assert.ok(!`${result.out}${result.err}`.includes(text))
  }
  const success=async(...args:string[])=>{
    const result=await run(...args);privateOutput(result);assert.equal(result.code,0,result.err)
    return JSON.parse(result.out)
  }
  const failure=async(code:RegExp,...args:string[])=>{
    const result=await run(...args);privateOutput(result);assert.notEqual(result.code,0);assert.equal(result.out,'');assert.match(result.err,code)
  }
  const open=async(id:string, expected:'full'|'short', requested?:'full'|'short')=>{
    const result=await success('open','report',id,...(requested?['--part',requested]:[]))
    assert.equal(result.ok,true); assert.equal(result.home,home); assert.equal(typeof result.windowId,'string')
    assert.deepEqual(result.view,{screen:'reports',revision:result.view.revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],report:{id,part:expected}})
    assert.equal(mountedReport,id)
    return result
  }
  const telemetryPath=join(home,'runtime/telemetry.jsonl')
  const reads=()=>existsSync(telemetryPath)?readFileSync(telemetryPath,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(row=>row.type==='report_read'):[]
  const configBefore=readFileSync(join(home,'config.json'),'utf8')
  const messagesBefore=JSON.stringify(store.getState().messages)
  const reportsBefore=Object.fromEntries(readdirSync(join(home,'reports')).map(name=>[name,readFileSync(join(home,'reports',name),'utf8')]))
  const shown=await run('reports','show',first)
  assert.equal(shown.code,0,shown.err);assert.equal(JSON.parse(shown.out).body,full);assert.deepEqual(reads(),[])
  // Canvas exposes a normalized integration-screen, but the view store owns its concrete key.
  // Neither the raw route nor a binding left on the previous content owner grants navigation.
  const { integrationDestination, mountedIntegrationContent } = await import('../src/app/integration-window.ts')
  const destination = integrationDestination(integration,screen)
  assert.ok(destination?.reviewedUrl)
  useView.getState().openScreen(screen); await Promise.resolve()
  assert.equal(page.mounted(),screen)
  mountedIntegrationContent.set(page.content(),destination)
  page.mount(screen)
  page.addFrame(destination.reviewedUrl,'allow-scripts')
  await failure(/unavailable/i,'open','report',first,'--part','full')
  assert.equal(page.mounted(),screen)
  mountedIntegrationContent.set(page.content(),destination)
  const opened=await open(first,'full','full')
  assert.equal(toggles,1);assert.equal(expanded,true);assert.deepEqual(reads(),[],'the CLI acknowledgment is not a durable read mark')
  await open(first,'full');assert.equal(toggles,1,'no part preserves a native expanded state')
  expanded=false;repaint() // manual expansion/collapse in the mounted reader, not another route intent
  await open(first,'short');assert.equal(toggles,1)
  await open(first,'full','full');await open(first,'short','short');assert.equal(toggles,3)
  await open(second,'full');assert.equal(toggles,3)
  await failure(/unavailable/i,'open','report',second,'--part','short')
  await failure(/unavailable/i,'open','report','not-listed')
  useView.getState().openMenuScreen('home');await Promise.resolve()
  page.hide(true);await failure(/unavailable|stale/i,'open','report',first,'--part','full');page.hide(false)
  page.overlayStack('dialog');await failure(/unavailable|stale/i,'open','report',first,'--part','full');page.overlayStack()
  const wrong=join(temp,'wrong');mkdirSync(join(wrong,'client'),{recursive:true});copyFileSync(join(home,'client','host.json'),join(wrong,'client','host.json'))
  await failure(/stale/i,'open','report',first,'--part','full','--home',wrong)
  await open(first,'short','short');takeoverOnToggle=true
  await failure(/stale|unavailable/i,'open','report',first,'--part','full')
  assert.equal(page.mounted(),'home')
  assert.deepEqual(reads(),[],'leaving an independently committed reader before dwell must not record it')
  await open(second,'full','full')
  assert.deepEqual(reads(),[])
  // WAIT FOR native host publication, not an injected read command or fake timer.
  await new Promise<void>((resolve,reject)=>{
    const finish=()=>{if((store.getState().snapshot.reports as {id:string,readState?:string}[]|undefined)?.some(row=>row.id===second&&row.readState==='read')){clearTimeout(timer);stop();resolve()}}
    const stop=store.subscribe(finish);const timer=setTimeout(()=>{stop();reject(Error('native report dwell was not published'))},8000);finish()
  })
  assert.deepEqual(reads().map(row=>[row.id,row.dwellMs]),[[second,3000]])
  assert.deepEqual(Object.fromEntries(readdirSync(join(home,'reports')).map(name=>[name,readFileSync(join(home,'reports',name),'utf8')])),reportsBefore)
  assert.equal(readFileSync(join(home,'config.json'),'utf8'),configBefore)
  assert.equal(JSON.stringify(store.getState().messages),messagesBefore,'nothing was sent to chat')
  assert.equal(modelCalls,0)
  const observation=await success('ui','state')
  assert.equal(opened.windowId,observation.windowId)
  assert.equal(observation.view.report,undefined,'no request-local report receipt is cached on the window')
})
