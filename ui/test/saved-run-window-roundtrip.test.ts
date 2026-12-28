import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { openMountedReport } from '../src/app/report-window.ts'
import { useView } from '../src/app/view-store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { publishedReport, useReports } from '../src/features/reports/store.ts'
import { commitReportPage, commitSavedRun } from '../src/features/reports/report-drive-binding.ts'
import { savedDrive } from '../src/features/reports/saved-drive.ts'
import { loadSavedRun, savedRunAccepted, savedRunScope } from '../src/features/reports/saved-run.ts'
import type { Report } from '../src/features/reports/report.ts'
import type { SavedJobSession } from '#shared/commands/registry.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

// Mount-only stand-in: real route selection, real load scope, real host human command,
// native control events and committed binding. No provider or real desktop is involved.
// It runs the real CLI again and again, one after another, and nearly all of its time is those runs. On a busy Mac they take
// longer than 50 seconds, so it has the time CI gives a test.
test('public CLI opens only the exact admitted saved branch and its native back control', { timeout: 120000 }, async t => {
  const root = join(temporaryDirectory(t), 'home'), dir = join(root, 'routines', 'daily')
  mkdirSync(dir, {recursive:true})
  const routine = {id:'saved-run-fixture',title:'Duplicate title',at:'09:00',timezone:'UTC',enabled:false,harness:'pi',effort:'medium',cwd:root,context:[]}
  writeFileSync(join(dir,'fixture.md'),`---\n${JSON.stringify(routine)}\n---\nFixture job.\n`)
  let modelCalls = 0
  const host = await hostFor(t,{root,integrationFolder:[],keychain:false,scripted:{reply:()=>{modelCalls++;return {text:'Fixture'}}}})
  const client = await Client.connect(host)
  afterTest(t,()=>client.close())
  await client.live()
  const seed = async () => {
    const {run}=await client.run<{run:string}>('routine.run',{id:routine.id})
    await client.until(({snapshot})=>!!snapshot.completedJobReports?.[run] && !!snapshot.telemetry?.runs.some(row=>row.runId===run&&row.status==='completed'&&row.sessionId),'fixture job ended')
    const {snapshot}=client.view
    return {report:snapshot.completedJobReports![run]!.id,run,session:snapshot.telemetry!.runs.find(row=>row.runId===run)!.sessionId!}
  }
  const a=await seed(), b=await seed()
  const jobs=join(root,'jobs'); mkdirSync(jobs,{recursive:true})
  const job=(session:string)=>join(jobs,`${session}.jsonl`)
  const limit=2*1024*1024
  const branch=(session:string,size:number)=>{
    const data=[{type:'session',version:3,id:session},{type:'message',id:'root',parentId:null,message:{role:'user',content:'private-window-fixture'}},{type:'message',id:'sibling',parentId:'root',message:{role:'assistant'}},{type:'message',id:'leaf',parentId:'root',message:{role:'assistant',content:'PAD'}}].map(row=>JSON.stringify(row)).join('\n')+'\n'
    return data.replace('PAD','x'.repeat(size-Buffer.byteLength(data)+3))
  }
  writeFileSync(job(a.session),branch(a.session,limit))
  writeFileSync(job(b.session),branch(b.session,limit+1))
  const address=JSON.parse(readFileSync(join(root,'client','host.json'),'utf8'))
  const oldHost=hostStore.getState(), oldView=useView.getState()
  afterTest(t,()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true)})
  useView.setState({screen:'home',trail:[]})
  let state=initialHostState, ready!:()=>void
  const live=new Promise<void>(resolve=>{ready=resolve})
  let visible=true, covered=false, takeover=0, painted:Report|undefined, panel:Node|undefined, readCount=0, backCount=0, releasePage=()=>{}, releasePanel=()=>{}, stopLoad=()=>{}
  let mounted:SavedJobSession|undefined
  let loadGate: Promise<void> | undefined, beginLoad: (()=>void)|undefined
  let ownerChanged=false, focused:Node|undefined, foldClicks=0, pageClicks=0
  const details={tagName:'DETAILS',open:false}
  interface Node { isConnected:boolean; getAttribute(key:string):string|null; closest(selector?:string):Node|null; matches():boolean; scrollIntoView():void; querySelectorAll(selector:string):Node[]; contains(node:Node):boolean; click?():void; focus?():void; parentElement?:typeof details }
  const mark=(query:(selector:string)=>Node[]=()=>[],attrs:Record<string,string>={}):Node=>({isConnected:true,getAttribute:key=>attrs[key]??null,closest:()=>null,matches:()=>false,scrollIntoView:()=>{},querySelectorAll:query,contains:node=>node===panel})
  const full=mark(), article=mark(selector=>selector==='[data-report-drive-part="full"]'?[full]:[])
  const back=Object.assign(mark(),{click:()=>{backCount++;clearPanel()}})
  function clearPanel(){releasePanel();stopLoad();panel=undefined;mounted=undefined}
  const step1=Object.assign(mark(()=>[],{'data-saved-step':'1'}),{focus:()=>{focused=step1}})
  const step2=Object.assign(mark(()=>[],{'data-saved-step':'2'}),{focus:()=>{focused=step2}})
  const fields=Object.assign(mark(()=>[],{'data-saved-fold':'fields'}),{parentElement:details,closest:(selector?:string)=>selector==='[data-saved-step]'?step1:null,click:()=>{details.open=!details.open;foldClicks++}})
  const boxAttrs={'data-saved-control-box':'fields','data-saved-presses':'0'}
  const pageBox=mark(()=>[],boxAttrs)
  const pageBase={'data-saved-control':'fields-more','data-step-left':'400','aria-expanded':'false'}
  const pageMore=Object.assign(mark(()=>[],pageBase),{closest:(selector?:string)=>selector==='[data-saved-step]'?step1:selector==='[data-saved-control-box]'?pageBox:selector==='details:not([open])'&&!details.open?fields:null,click:()=>{pageClicks++;boxAttrs['data-saved-presses']='1';pageBase['data-step-left']='200';pageBase['aria-expanded']='true'}})
  const open=Object.assign(mark(),{click:()=>{
    assert.ok(painted); const report=painted; readCount++; mounted=undefined
    const node=panel=mark(s=>s==='button[data-report-drive-saved-back]'?[back]:s==='[data-saved-step], summary[data-saved-fold], [data-saved-field], button[data-saved-control]'?[step1,fields,pageMore,step2]:[])
    node.contains=child=>[step1,fields,pageBox,pageMore,step2].includes(child as typeof fields)
    releasePanel=commitSavedRun(node as unknown as HTMLElement,report,false)
    beginLoad?.()
    stopLoad=loadSavedRun(report.id,async id=>{await loadGate;return client.run<SavedJobSession>('agent.session',{report:id})},next=>{
      if(panel!==node)return
      releasePanel(); mounted=next.phase==='ready'?next.session:undefined
      releasePanel=commitSavedRun(node as unknown as HTMLElement,report,savedRunAccepted(next,report.id),next.phase==='ready'?savedDrive(node as unknown as HTMLElement,next.session,()=>client.run<SavedJobSession>('agent.session',{report:report.id})):undefined)
    },savedRunScope(report.id,hostStore.getState(),report))
  }})
  const readerPage=mark(s=>s==='[data-report-drive-page]'?[article]:s==='button[data-report-drive-saved-open]'?[open]:[])
  const reader=mark(s=>s==='[data-reader-page]'?[readerPage]:[])
  for(const [node,key] of [[reader,'data-reader'],[readerPage,'data-reader-page']] as const) node.getAttribute=name=>name===key?painted?.id??null:null
  const readerRoot=mark(s=>s==='[data-reader]'&&painted?[reader]:s==='[data-saved-run]'&&panel?[panel]:[])
  const owner=mark(s=>s==='[data-report-drive-root]'?[readerRoot]:[])
  const newOwner=mark(s=>s==='[data-report-drive-root]'?[readerRoot]:[])
  const page={get activeElement(){return focused},querySelectorAll:()=>[ownerChanged?newOwner:owner]} as unknown as Document
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node
  const render=()=>{
    const id=useReports.getState().openId, next=id?publishedReport(id):undefined
    if(next===painted)return
    clearPanel(); releasePage(); painted=next
    if(next)releasePage=commitReportPage(article as unknown as HTMLElement,next,null)
  }
  afterTest(t,useReports.subscribe(render)); afterTest(t,()=>{clearPanel();releasePage()})
  const observe=():UiDriveObservation=>({screen:useView.getState().screen,routeKey:useView.getState().screen,owner:ownerChanged?newOwner:owner,visible,overlay:covered?'dialog':null,focus:null,selection:painted?`reports:${painted.id}`:null,controls:[]})
  const connection=new HostConnection({discover:async()=>({url:host.url,token:address.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,
    onMessage:message=>{state=applyHostMessage(state,message);sync()},onLink:link=>{state=applyLink(state,link);sync()},
    createUiDrive:()=>createUiDrive({observe,currentScreen:()=>useView.getState().screen,navigate(){},subscribeView:useView.subscribe,takeover:()=>takeover,wait:()=>new Promise(resolve=>setTimeout(resolve,16)),openReport:(action,before,mayAct)=>openMountedReport(action,before,page,drawn,()=>true,mayAct)})})
  function sync(){if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){if(hostStore.getState().home!==state.home)hostStore.setState({...state,snapshotReady:false,snapshot:{...state.snapshot,reports:[]}},true);hostStore.setState(state,true);ready()}}
  afterTest(t,()=>connection.stop()); connection.start()
  const timer=setTimeout(()=>ready(),5000); await live; clearTimeout(timer)
  assert.ok(isLive(state)&&state.snapshotReady)
  assert.ok(publishedReport(a.report)&&publishedReport(b.report))
  assert.equal(publishedReport(a.report)?.title,publishedReport(b.report)?.title,'equal report titles')
  const calls=modelCalls
  const siblingRead=publishedReport(b.report)?.readState
  const run=(...args:string[])=>new Promise<{status:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,...args,'--json',...(args.includes('--home')?[]:['--home',root])],{cwd:root,env:{HOME:root,HOBKIN_HOME:root,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']})
    let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))
  })
  const success=async (...args:string[])=>{const r=await run('open','report',...args);assert.equal(r.status,0,r.stderr);assert.doesNotMatch(r.stdout+r.stderr,/private-window-fixture|sibling|xxxxxxxx/);return JSON.parse(r.stdout).view.report}
  const fail=async (...args:string[])=>{const r=await run('open','report',...args);assert.notEqual(r.status,0);assert.equal(r.stdout,'');assert.doesNotMatch(r.stderr,/private-window-fixture|sibling|xxxxxxxx/)}
  assert.deepEqual(await success(a.report,'--saved-run'),{id:a.report,part:'saved-run'})
  assert.equal(mounted?.run,a.run);assert.deepEqual(mounted?.entries.map(row=>row.id),['root','leaf'])
  const inspection = await success(a.report,'--saved-inspect')
  assert.equal(publishedReport(b.report)?.readState,siblingRead)
  assert.equal(inspection.part,'saved-run-inspect')
  assert.equal(inspection.inspection.steps,2)
  const {controls}=inspection.inspection
  assert.deepEqual(controls.map(({kind,step,open}:any)=>({kind,step,open})),[{kind:'step',step:1,open:null},{kind:'fields',step:1,open:false},{kind:'step',step:2,open:null}])
  await fail(b.report,'--saved-inspect')
  await fail(b.report,'--saved-focus',controls[0].ref)
  await success(a.report,'--saved-focus',controls[2].ref);assert.equal(focused,step2)
  await fail(a.report,'--saved-toggle',controls[1].ref);assert.equal(foldClicks,0)
  const refreshed=await success(a.report,'--saved-inspect')
  await success(a.report,'--saved-toggle',refreshed.inspection.controls[1].ref);assert.equal(details.open,true)
  const expanded=await success(a.report,'--saved-inspect');assert.equal(expanded.inspection.controls[1].open,true)
  const nested=expanded.inspection.controls.find((c:any)=>c.kind==='fields-more');assert.ok(nested);assert.equal(nested.open,false)
  await success(a.report,'--saved-toggle',nested.ref);assert.equal(pageClicks,1)
  await fail(a.report,'--saved-toggle',nested.ref);assert.equal(pageClicks,1)
  covered=true;await fail(a.report,'--saved-inspect');covered=false
  writeFileSync(job(a.session),branch(a.session,limit).replace('private-window-fixture','changed-window-fixture'))
  await fail(a.report,'--saved-toggle',expanded.inspection.controls[1].ref);assert.equal(foldClicks,1)
  writeFileSync(job(a.session),branch(a.session,limit))
  await fail(b.report,'--back');assert.equal(backCount,0)
  assert.deepEqual(await success(a.report,'--back'),{id:a.report,part:'full'})
  assert.equal(backCount,1);assert.equal(panel,undefined)
  assert.equal(publishedReport(b.report)?.readState,siblingRead)
  await fail(b.report,'--saved-run');assert.equal(mounted,undefined)
  assert.equal(readCount,2)
  assert.deepEqual(await success(b.report,'--back'),{id:b.report,part:'full'})
  writeFileSync(job(b.session),branch(a.session,limit));await fail(b.report,'--saved-run');assert.equal(mounted,undefined)
  assert.deepEqual(await success(b.report,'--back'),{id:b.report,part:'full'})
  unlinkSync(job(b.session));await fail(b.report,'--saved-run');assert.equal(mounted,undefined)
  assert.deepEqual(await success(b.report,'--back'),{id:b.report,part:'full'})
  await fail(b.report,'--back');assert.equal(panel,undefined)
  const duringLoad=async (change:()=>void)=>{
    let release!:()=>void;loadGate=new Promise<void>(resolve=>{release=resolve})
    const started=new Promise<void>(resolve=>{beginLoad=resolve})
    const pending=fail(a.report,'--saved-run');await started;beginLoad=undefined
    change();release();loadGate=undefined;await pending;clearPanel()
  }
  await duringLoad(()=>{takeover++})
  await duringLoad(()=>{ownerChanged=true});ownerChanged=false
  // A mounted but uncommitted load cannot acknowledge. Its late result cannot revive the old CLI call.
  let releaseTimeout!:()=>void;loadGate=new Promise<void>(resolve=>{releaseTimeout=resolve})
  const timedOut=await run('open','report',a.report,'--saved-run');assert.notEqual(timedOut.status,0);assert.match(timedOut.stderr,/timeout/);assert.equal(timedOut.stdout,'')
  releaseTimeout();loadGate=undefined;clearPanel()
  const wrongHome=join(root,'wrong-home');mkdirSync(join(wrongHome,'client'),{recursive:true});writeFileSync(join(wrongHome,'client','host.json'),JSON.stringify(address))
  await fail(a.report,'--saved-run','--home',wrongHome)
  const originalHome=hostStore.getState().home
  await duringLoad(()=>{hostStore.setState({home:'/other-fixture-home'})});hostStore.setState({...state,home:originalHome},true)
  if(!publishedReport(a.report)){hostStore.setState({...state,snapshot:{...state.snapshot,reports:[]}},true);hostStore.setState(state,true)}
  covered=true;await fail(a.report,'--saved-run');covered=false
  visible=false;await fail(a.report,'--saved-run');visible=true
  assert.equal(modelCalls,calls)
  assert.equal(readFileSync(job(a.session),'utf8').length,limit)
})
