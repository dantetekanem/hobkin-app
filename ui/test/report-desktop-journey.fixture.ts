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
  const rows = [first,second,...Array.from({length:43},(_,i)=>`extra:${i}`)].map((id, i) => ({ id, title: i<2 ? 'Same fixture title' : 'Other fixture title', at: i<2 ? `2026-01-0${i+1}T00:00:00Z` : '2025-01-01T00:00:00Z', scheduleId: i<2 ? 'fixture-routine' : 'session.fixture', category: i<2 ? 'general' : 'work', outcome: 'imported', origin:'fixture', path:'fixture', body: i===1 ? `${full}\n\n<details><summary>Error details</summary>\nFixture error\n</details>` : full }))
  writeFileSync(join(home, 'runtime/imported-reports.json'), JSON.stringify({ version: 1, reports: rows }), {mode:0o600})
  const reportPath = (id:string, suffix:string) => join(home,'reports',createHash('sha256').update(id).digest('hex')+suffix)
  mkdirSync(join(home,'reports'),{recursive:true,mode:0o700})
  rows.forEach(({id,body})=>writeFileSync(reportPath(id,'.md'),body,{mode:0o600}))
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
  const {useReports, watchReportRead, unreadReportCount} = await import('../src/features/reports/store.ts')
  const badge = () => unreadReportCount(useReports.getState())
  await import('../src/app/ui-drive-window.ts')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=> { Reflect.deleteProperty(globalThis,'document') })
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]}); useSetup.setState({open:false}); useTour.setState({open:false}); useVoice.setState({open:false})
  afterTest(t,()=>connection.stop()); connection.start()
  await new Promise<void>((resolve,reject)=> {
    const timer=setTimeout(()=> { stop(); reject(Error('fixture socket not ready')) },5000)
    const stop=store.subscribe(state=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){clearTimeout(timer);stop();resolve()}})
  })
  assert.deepEqual(useReports.getState().inbox.reports.filter(r=>r.id===first||r.id===second).map(r=>[r.id,r.title,r.short??null]).sort(), [[first,'Same fixture title',short],[second,'Same fixture title',null]])
  // Only the React commit/paint and the native toggle event are simulated. The registration,
  // report identity inspection, store selection, native dwell lifetime and socket are production code.
  const {commitReportPage} = await import('../src/features/reports/report-drive-binding.ts')
  const {commitReportList,reportCloseRow} = await import('../src/features/reports/report-browse-binding.ts')
  const {filterOf,filterReports,newestFirst,categoriesOf,countKinds,summarize} = await import('../src/features/reports/inbox.ts')
  const {commitBriefing}=await import('../src/features/reports/report-briefing-binding.ts')
  const {briefingReceipt}=await import('../src/features/reports/briefing-receipt.ts')
  const {sinceLastLook,needsAttention,outcomeWeek,catchUpOffered}=await import('../src/features/reports/briefing.ts')
  const {watchFirstReport}=await import('../src/features/reports/store.ts')
  let renderBriefing=true, releaseBriefing=()=>{}, briefingNode: Node|undefined
  const {useReportReply,replyToReport} = await import('../src/features/reports/reply.ts')
  const {shortOf} = await import('../src/features/reports/report.ts')
  type Node = ReturnType<typeof page.element>
  let root:Node|undefined, reader:Node|undefined, article:Node|undefined, part:Node|undefined, toggle:Node|undefined
  let mountedPublication:unknown, mountedReport: string|null=null, releasePage=()=>{}, stopDwell=()=>{}, expanded=false, toggles=0
  let takeoverOnToggle=false
  // CLI process startup can take arbitrarily long under load. Keep only the dwell clock controlled
  // during navigation, then use the real native timer for the final sustained read.
  let realDwell=false
  const pendingDwell=new Set<()=>void>()
  const scheduleDwell=(callback:()=>void, delay:number)=>{
    assert.equal(delay,3000)
    pendingDwell.add(callback)
    return ()=>{pendingDwell.delete(callback)}
  }
  let listRoot:Node|undefined, releaseList=()=>{}, limit=40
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
    releasePage();stopDwell();drop(reader);reader=article=toggle=part=undefined;mountedReport=null;mountedPublication=undefined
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
    if(page.mounted()!==screen) {
      clearReader();releaseList();releaseBriefing();briefingNode=undefined;listRoot=undefined;drop(root);root=undefined
      page.mount(screen,screen==='routines'?'fixture-routine':undefined)
      if(screen==='routines') {
        const control=page.element({reportRoutineScope:'fixture-routine'})
        Object.assign(control,{click:()=>{useReports.getState().openForRoutine('fixture-routine','Fixture routine');useView.getState().openScreen('reports')}})
        page.content().selectors.set('button[data-report-routine-scope]',control)
      }
    }
    if(screen!=='reports')return
    if(!root) {
      const content=page.content();children.set(content,[]);queries(content)
      root=append(content,{reportDriveRoot:'',uiDriveEntityKind:'report'});content.dataset.uiDriveContent='reports'
      const main=page.document.querySelector('[data-active-canvas-screen]') as unknown as Node
      const section=main.querySelector('[data-canvas-screen]')!;section.contains=other=>section===other||content.contains(other)
    }
    const state=useReports.getState(), report=state.inbox.reports.find(row=>row.id===state.openId)
    releaseList();drop(listRoot);listRoot=append(root,{reportListFixture:''})
    const filter=filterOf(state), ordered=newestFirst(state.inbox.reports), list=filterReports(ordered,filter), visible=list.slice(0,limit), counts=countKinds(ordered,filter)
    const categories=categoriesOf(filterReports(ordered,{...filter,kind:'scheduled',category:null}),state.category)
    const chooseKind=(kind:'all'|'scheduled'|'done'|'catch-up')=>{limit=40;state.setKind(kind)}
    const chooseTitle=(title:string)=>{limit=40;state.setTitle(title)}
    const chooseCategory=(value:string|null)=>{limit=40;state.setCategory(value)}
    const clearRoutine=()=>{limit=40;state.setRoutine(null,null)}
    const more=()=>{limit+=40;queueMicrotask(commit)}
    for(const show of ['all','unread'] as const) Object.assign(append(listRoot,{show}),{click:()=>{limit=40;state.setUnreadOnly(show==='unread')}})
    append(listRoot,{reportMenu:'kind'});append(listRoot,{titleFilter:''})
    if(state.kind==='scheduled')append(listRoot,{reportMenu:'category'})
    if(state.routineId){const control=append(listRoot,{});control.attrs.set('aria-label','Show reports from all routines');Object.assign(control,{click:clearRoutine})}
    if(state.title){const control=append(listRoot,{});control.attrs.set('aria-label','Clear the search');Object.assign(control,{click:()=>chooseTitle('')})}
    for(const row of visible)append(listRoot,{reportRow:row.id})
    if(list.length>visible.length)append(listRoot,{reportMore:''})
    releaseList=commitReportList(root as unknown as HTMLElement,{reports:state.inbox.reports,filtered:list,kind:state.kind,category:state.category,routine:state.routineId,title:state.title,unread:state.unreadOnly,counts,categories,rows:visible.map(row=>row.id),remaining:list.length-visible.length,selected:report?.id??null,chooseKind,chooseCategory,chooseTitle,more})
    releaseBriefing();drop(briefingNode);briefingNode=undefined
    if(!report&&renderBriefing) {
      const now=Date.now(), read=state.inbox.read
      briefingNode=append(root,{reportBriefing:''})
      releaseBriefing=commitBriefing(briefingNode as unknown as HTMLElement,{list,read,receipt:briefingReceipt({summary:summarize(list,read),fresh:sinceLastLook(list,read,[]),sources:needsAttention(list,read),days:outcomeWeek(list,now),now,offered:catchUpOffered(list,read),actionItems:0,agents:[],held:[]})})
    }
    page.changed()
    if((report?.id??null)===mountedReport) {
      if(report && article && mountedPublication!==report){releasePage();releasePage=commitReportPage(article as unknown as HTMLElement,report,shortOf(report));mountedPublication=report}
      return
    }
    clearReader()
    if(!report)return
    mountedReport=report.id;mountedPublication=report;expanded=false;root.dataset.uiDriveSelection=report.id;root.dataset.uiDriveEntityId=report.id
    reader=append(root,{reader:report.id});
    const at=list.findIndex(row=>row.id===report!.id);for(const [delta,label] of [[-1,'Newer report'],[1,'Older report']] as const){const button=append(reader,{});button.attrs.set('aria-label',label);button.disabled=at<0||!list[at+delta];Object.assign(button,{click:()=>{const next=list[at+delta];if(next)state.open(next.id)}})}
    const discuss=append(reader,{});discuss.attrs.set('title','Discuss with hobkin (r)');Object.assign(discuss,{click:()=>replyToReport(report)});const close=append(reader,{});close.attrs.set('aria-label','Close the report');Object.assign(close,{click:()=>{state.close();queueMicrotask(()=>reportCloseRow(root as unknown as HTMLElement,report.id)?.focus())}});const readerPage=append(reader,{readerPage:report.id})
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
    if(report.id===second) {
      const fold=append(article,{});const foldMatches=fold.matches;fold.matches=selector=>selector==='details'||foldMatches(selector)
      Object.assign(fold,{open:false})
      const summary=append(fold,{});const summaryMatches=summary.matches;summary.matches=selector=>selector===':scope > summary'||summaryMatches(selector);summary.textContent='Error details';Object.assign(summary,{click:()=>{const detail=fold as Node&{open:boolean};detail.open=!detail.open;page.changed()}})
    }
    releasePage=commitReportPage(article as unknown as HTMLElement,report,nativeShort)
    stopDwell=watchReportRead(report.id,realDwell?undefined:scheduleDwell)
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
  // A real public command must land on the mounted Briefing, not a reader or retained model.
  const stopVisit=watchFirstReport({read:()=>useView.getState().screen,subscribe:changed=>useView.subscribe(changed)})
  const beforeBriefingReads=new Set(useReports.getState().inbox.read)
  const briefingResult=await run('open','reports','--briefing')
  assert.equal(briefingResult.code,0,briefingResult.err)
  const briefing=JSON.parse(briefingResult.out).view.reportBriefing
  assert.equal(useReports.getState().openId,null)
  assert.deepEqual(useReports.getState().inbox.read,beforeBriefingReads)
  assert.ok(briefing.attention.some((row:{destination:{id:string}})=>row.destination.id===second))
  assert.equal(briefing.days.length,7);assert.ok(briefing.days.every((day:{destination:unknown})=>day.destination===null))
  assert.deepEqual(briefing.now[0].destination,{kind:'screen',id:'actions'})
  renderBriefing=false;commit()
  await failure(/timeout|not observed|unavailable/i,'open','reports','--briefing')
  renderBriefing=true;commit();stopVisit()
  // Retained catch-up evidence is inspected on a separate isolated home (no host or model run).
  const requestHome=join(temp,'request-home');initialize(requestHome,{cwd:temp});mkdirSync(join(requestHome,'runtime'),{recursive:true})
  const status=(...args:string[])=>run('reports','catch-up','status','--home',requestHome,...args)
  const readStatus=async()=>{const result=await status();assert.equal(result.code,0,result.err);return JSON.parse(result.out)}
  assert.equal((await readStatus()).state,'unavailable')
  const queue=join(requestHome,'runtime/catch-up-asked.json'), retained=join(requestHome,'runtime/catch-up-request.json')
  writeFileSync(join(requestHome,'runtime/telemetry.jsonl'),`${JSON.stringify({type:'tracking_started',at:new Date(Date.now()-60_000).toISOString()})}\n`)
  const saved=join(requestHome,'runtime/view.json')
  writeFileSync(saved,JSON.stringify({version:1,reports:[{id:'routine:fixture',title:'Routine fixture',scheduleId:'fixture',outcome:'completed',at:new Date().toISOString(),body:'Useful: fixture only'}]}))
  // Only queue into the disposable offline home: there is no host to consume it.
  const queued=await new Promise<{code:number,out:string,err:string}>(resolve=>execFile(process.execPath,[cli,'reports','catch-up','--home',requestHome],{cwd:temp,timeout:12000,env:{HOME:temp,XDG_CONFIG_HOME:temp,HOBKIN_HOME:requestHome,PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err})))
  assert.equal(queued.code,0,queued.err);assert.match(JSON.parse(queued.out).message,/Asked hobkin/)
  const queuedBytes=readFileSync(queue,'utf8'), request=JSON.parse(queuedBytes)
  assert.equal((await readStatus()).state,'pending');assert.equal(readFileSync(queue,'utf8'),queuedBytes)
  const malformed=await run('reports','catch-up','status','--title','oops','--home',requestHome)
  assert.notEqual(malformed.code,0);assert.equal(readFileSync(queue,'utf8'),queuedBytes)
  const {rmSync}=await import('node:fs');rmSync(queue)
  const {lockHome,liveHomeLock}=await import('hobkin/src/cli/home-lock.mjs')
  const releaseLock=await lockHome(requestHome,{onCompromised:error=>{throw error}})
  const exact='catch-up:requested', latest='catch-up:unrelated'
  try {
    writeFileSync(retained,JSON.stringify({...request,state:'running',lock:liveHomeLock(requestHome),runId:exact}))
    assert.equal((await readStatus()).state,'running')
  } finally {await releaseLock()}
  assert.equal((await readStatus()).state,'unavailable')
  const available=(id:string,at:string)=>({id,title:'Catch-up',scheduleId:'catch-up',outcome:'completed',at,body:'Fixture only'})
  writeFileSync(saved,JSON.stringify({version:1,reports:[available(latest,'2026-12-02T12:00:00Z')]}))
  assert.equal((await readStatus()).state,'unavailable')
  writeFileSync(saved,JSON.stringify({version:1,reports:[available(latest,'2026-12-02T12:00:00Z'),available(exact,'2026-12-01T12:00:00Z')]}))
  const result=await readStatus();assert.equal(result.state,'result');assert.deepEqual(result.destination,{kind:'report',id:exact})
  assert.equal(existsSync(queue),false)
  const browse=async(...args:string[]) => (await success('open','reports',...args)).view.reportBrowse
  let native=await browse('--inspect')
  assert.deepEqual(native.counts,{all:45,scheduled:2,done:43,'catch-up':0});assert.equal(native.unread,false);assert.equal(native.rows.length,40);assert.equal(native.remaining,5)
  native=await browse('--more');assert.equal(native.rows.length,45);assert.equal(native.remaining,0)
  native=await browse('--kind','done');assert.equal(native.rows.length,40);assert.equal(native.remaining,3)
  native=await browse('--kind','scheduled');assert.deepEqual(native.rows,[second,first]);assert.deepEqual(native.counts,{all:45,scheduled:2,done:43,'catch-up':0});assert.equal(native.remaining,0)
  native=await browse('--title','does not match');assert.deepEqual(native.rows,[]);assert.deepEqual(native.counts,{all:0,scheduled:0,done:0,'catch-up':0})
  native=await browse('--title','Same fixture');assert.deepEqual(native.rows,[second,first])
  await browse('--kind','all')
  await browse('--clear-title')
  native=await browse('--kind','catch-up');assert.deepEqual(native.rows,[]);assert.equal(native.counts.all,45)
  // A category narrows routines, so choosing one shows them, and a category no routine has cannot be chosen.
  await failure(/unavailable/i,'open','reports','--category','work')
  const scoped=await browse('--category','general');assert.equal(scoped.kind,'scheduled');assert.equal(scoped.category,'general');assert.deepEqual(scoped.rows,[second,first]);assert.deepEqual(scoped.counts,{all:45,scheduled:2,done:43,'catch-up':0})
  native=await browse('--clear-category');assert.equal(native.kind,'scheduled');assert.equal(native.category,null)
  await browse('--category','general')
  native=await browse('--kind','all');assert.equal(native.category,null);assert.equal(native.rows.length,40)
  native=await browse('--unread');assert.equal(native.unread,true);assert.deepEqual([native.rows.length,native.remaining],[40,5],'no fixture report was read')
  native=await browse('--clear-unread');assert.equal(native.unread,false);assert.equal(native.counts.all,45)
  useView.getState().openScreen('routines');await Promise.resolve()
  native=await browse('--routine','fixture-routine');assert.equal(native.routine,'fixture-routine');assert.deepEqual(native.rows,[second,first]);assert.deepEqual(native.counts,{all:2,scheduled:2,done:0,'catch-up':0})
  await browse('--clear-routine');assert.equal((await browse('--inspect')).routine,null)
  // The native routine route opens its first report, so close before the no-dwell assertions.
  const scopedReader=useReports.getState().openId
  if(scopedReader)await success('open','report',scopedReader,'--close')
  await browse('--title','Same fixture')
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
  await open(first,'short','short');assert.equal(pendingDwell.size,1);takeoverOnToggle=true
  await failure(/stale|unavailable/i,'open','report',first,'--part','full')
  assert.equal(page.mounted(),'home')
  assert.equal(pendingDwell.size,0,'leaving the reader cancels its pending dwell timer')
  assert.deepEqual(reads(),[],'leaving an independently committed reader before dwell must not record it')
  assert.equal(badge(),rows.length,'filters, previews and navigation have not read anything')
  realDwell=true
  await open(second,'full','full')
  assert.deepEqual(reads(),[])
  // WAIT FOR native host publication, not an injected read command or fake timer.
  await new Promise<void>((resolve,reject)=>{
    const finish=()=>{if((store.getState().snapshot.reports as {id:string,readState?:string}[]|undefined)?.some(row=>row.id===second&&row.readState==='read')){clearTimeout(timer);stop();resolve()}}
    const stop=store.subscribe(finish);const timer=setTimeout(()=>{stop();reject(Error('native report dwell was not published'))},8000);finish()
  })
  assert.deepEqual(reads().map(row=>[row.id,row.dwellMs]),[[second,3000]])
  assert.equal(badge(),rows.length-1)
  const reopened=await run('reports','list','--unread')
  assert.equal(reopened.code,0,reopened.err)
  const unread=JSON.parse(reopened.out).map((row:{id:string})=>row.id)
  assert.equal(unread.length,badge(),'a fresh process sees the same total on disk')
  assert.ok(unread.includes(first) && !unread.includes(second))
  const inspected=(await success('open','report',second,'--inspect')).view.reportBrowse
  assert.equal(inspected.selected,second);assert.equal(inspected.reader.short,false);assert.equal(inspected.reader.shortAvailable,false)
  assert.deepEqual(inspected.reader.folds,[{index:1,label:'Error details',open:false}])
  const expandedFold=(await success('open','report',second,'--fold','1')).view.reportBrowse;assert.equal(expandedFold.reader.folds[0].open,true)
  await failure(/unavailable/i,'open','report',first,'--close')
  const older=(await success('open','report',second,'--older')).view.reportBrowse;assert.equal(older.selected,first);assert.equal(older.title,'Same fixture');assert.equal(older.reader.newer,true);assert.equal(older.reader.older,false);assert.equal(older.counts.all,2)
  const newer=(await success('open','report',first,'--newer')).view.reportBrowse;assert.equal(newer.selected,second);assert.equal(newer.title,'Same fixture');assert.equal(newer.reader.newer,false);assert.equal(newer.reader.older,true);assert.equal(newer.counts.all,2)
  const discussed=(await success('open','report',second,'--discuss')).view.reportBrowse
  assert.equal(discussed.reader.discussed,true);assert.equal(useReportReply.getState().report?.id,second)
  const closed=(await success('open','report',second,'--close')).view.reportBrowse
  assert.equal(closed.selected,null);assert.equal(closed.title,'Same fixture');assert.equal(page.activeElement().dataset.reportRow,second)
  await failure(/stale/i,'open','reports','--inspect','--home',wrong)
  assert.deepEqual(Object.fromEntries(readdirSync(join(home,'reports')).map(name=>[name,readFileSync(join(home,'reports',name),'utf8')])),reportsBefore)
  assert.equal(readFileSync(join(home,'config.json'),'utf8'),configBefore)
  assert.equal(JSON.stringify(store.getState().messages),messagesBefore,'nothing was sent to chat')
  assert.equal(modelCalls,0)
  const observation=await success('ui','state')
  assert.equal(opened.windowId,observation.windowId)
  assert.equal(observation.view.report,undefined,'no request-local report receipt is cached on the window')
})
