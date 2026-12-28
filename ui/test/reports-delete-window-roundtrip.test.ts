import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { parseUiDrive } from 'hobkin/src/cli/ui-drive.mjs'
import { deletedReportIds } from 'hobkin/src/cli/reports.mjs'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { openMountedReport } from '../src/app/report-window.ts'
import { useView } from '../src/app/view-store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { publishedReport, useReports } from '../src/features/reports/store.ts'
import * as reportBindings from '../src/features/reports/report-drive-binding.ts'
import { UNDO_MS } from '../src/features/reports/inbox.ts'
import type { Report } from '../src/features/reports/report.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('stage and undo are separate exact-ID report actions', () => {
  assert.deepEqual(parseUiDrive('open',['report','local:fixture:1','--delete']),{action:{kind:'open-report',id:'local:fixture:1',navigation:'delete'},json:false})
  assert.deepEqual(parseUiDrive('open',['report','local:fixture:1','--undo']),{action:{kind:'open-report',id:'local:fixture:1',navigation:'undo'},json:false})
  assert.throws(()=>parseUiDrive('open',['report','local:fixture:1','--delete','--undo']))
})

// The CLI and host are real; the desktop is a committed mount fixture and the clock is disposable.
test('CLI stages the current exact report and undoes only the latest native pending delete', { timeout: 120000 }, async t => {
  const root = join(temporaryDirectory(t), 'home')
  initialize(root, { cwd: root })
  const a = 'local:fixture:1', b = 'local:fixture:2', c = 'local:fixture:3'
  const rows = [a,b,c].map((id,index)=>({id,title:'Same title',body:`Fixture ${index}`,at:`2026-11-10T0${index}:00:00Z`,outcome:'imported',origin:'legacy-state',path:`/fixture-${index}.md`,readState:index === 0 ? 'read' : 'unread'}))
  mkdirSync(join(root,'runtime'),{recursive:true})
  writeFileSync(join(root,'runtime','imported-reports.json'),JSON.stringify({version:1,reports:rows}),{mode:0o600})
  let modelCalls=0
  const host = await hostFor(t,{root,integrationFolder:[],keychain:false,scripted:{reply:()=>{modelCalls++;return {text:'Unexpected model call'}}}})
  const address=JSON.parse(readFileSync(join(root,'client','host.json'),'utf8'))
  const oldHost=hostStore.getState(), oldView=useView.getState()
  afterTest(t,()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true)})
  useView.setState({screen:'reports',trail:[]})
  const realNow = Date.now
  let offset = 0
  t.mock.method(Date,'now',()=>realNow()+offset)
  const originalCommand = HostConnection.prototype.command
  let connection: HostConnection
  const deleted: string[] = [], commandDone: Promise<unknown>[] = []
  // Use the actual fixture host for the store's native delete command, not its disconnected global socket.
  t.mock.method(HostConnection.prototype,'command',function(this:HostConnection,name:Parameters<HostConnection['command']>[0],args:Parameters<HostConnection['command']>[1]) {
    if(name==='report.delete') {
      const id=(args as {id:string}).id
      deleted.push(id)
      const result=originalCommand.bind(connection)('report.delete',{id});commandDone.push(result);return result
    }
    return originalCommand.call(this,name,args)
  })
  let state=initialHostState, ready!:()=>void
  const live=new Promise<void>(resolve=>{ready=resolve})
  let painted:Report|undefined, releasePage=()=>{}, releaseUndo=()=>{}, covered=false
  let stageClicks=0, undoClicks=0
  interface Node { isConnected:boolean; getAttribute(key:string):string|null; closest():null; matches():boolean; scrollIntoView():void; querySelectorAll(selector:string):Node[]; contains(node:Node):boolean; click?():void }
  const mark=(query:(selector:string)=>Node[]=()=>[],attrs:Record<string,string>={}):Node=>({isConnected:true,getAttribute:key=>attrs[key]??null,closest:()=>null,matches:()=>false,scrollIntoView:()=>{},querySelectorAll:query,contains:()=>true})
  const full=mark(), article=mark(selector=>selector==='[data-report-drive-part="full"]'?[full]:[])
  const stage=Object.assign(mark(),{click:()=>{stageClicks++;assert.ok(painted);useReports.getState().remove(painted.id)}})
  let undo:Node|undefined
  const readerPage=mark(s=>s==='[data-report-drive-page]'?[article]:[])
  const reader=mark(s=>s==='[data-reader-page]'?[readerPage]:s==='button[data-report-drive-delete]'?[stage]:[])
  for(const [node,key] of [[reader,'data-reader'],[readerPage,'data-reader-page']] as const) node.getAttribute=name=>name===key?painted?.id??null:null
  const readerRoot=mark(s=>s==='[data-reader]'&&painted?[reader]:s==='button[data-report-drive-undo]'&&undo?[undo]:[])
  const owner=mark(s=>s==='[data-report-drive-root]'?[readerRoot]:[])
  const page={querySelectorAll:()=>[owner]} as unknown as Document
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node
  let previousRemoved: ReturnType<typeof useReports.getState>['inbox']['removed']=null
  const render=()=>{
    const reportState=useReports.getState(), id=reportState.openId, next=id?publishedReport(id):undefined
    if(next!==painted){releasePage();painted=next;if(next)releasePage=reportBindings.commitReportPage(article as unknown as HTMLElement,next,null)}
    const pending=reportState.inbox.removed
    if(pending!==previousRemoved){
      releaseUndo();previousRemoved=pending;undo=undefined
      if(pending){undo=Object.assign(mark(),{click:()=>{undoClicks++;useReports.getState().undo(pending)}});releaseUndo=reportBindings.commitReportUndo(undo as unknown as HTMLElement,pending)}
    }
  }
  afterTest(t,useReports.subscribe(render));afterTest(t,()=>{releasePage();releaseUndo()})
  const observe=():UiDriveObservation=>({screen:useView.getState().screen,routeKey:useView.getState().screen,owner,visible:true,overlay:covered?'dialog':null,focus:null,selection:painted?`reports:${painted.id}`:null,controls:[]})
  connection=new HostConnection({discover:async()=>({url:host.url,token:address.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,
    onMessage:message=>{state=applyHostMessage(state,message);sync()},onLink:link=>{state=applyLink(state,link);sync()},
    createUiDrive:()=>createUiDrive({observe,currentScreen:()=>useView.getState().screen,navigate(){},subscribeView:useView.subscribe,wait:()=>new Promise(resolve=>setTimeout(resolve,16)),openReport:(action,before,mayAct)=>openMountedReport(action,before,page,drawn,()=>true,mayAct)})})
  function sync(){if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){if(hostStore.getState().home!==state.home)hostStore.setState({...state,snapshotReady:false,snapshot:{...state.snapshot,reports:[]}},true);hostStore.setState(state,true);ready()}}
  afterTest(t,()=>connection.stop());connection.start()
  const timer=setTimeout(()=>ready(),5000);await live;clearTimeout(timer)
  assert.ok(publishedReport(a)&&publishedReport(b)&&publishedReport(c))
  assert.equal(publishedReport(a)?.title,publishedReport(b)?.title)
  const run=(...args:string[])=>new Promise<{status:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'open','report',...args,'--json',...(args.includes('--home')?[]:['--home',root])],{cwd:root,env:{HOME:root,HOBKIN_HOME:root,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']})
    let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))
  })
  const success=async (...args:string[])=>{const result=await run(...args);assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout).view.report}
  const fail=async (...args:string[])=>{const result=await run(...args);assert.notEqual(result.status,0);assert.equal(result.stdout,'')}
  const removed=()=>useReports.getState().inbox.removed
  await success(a)
  await fail(b,'--delete')
  assert.equal(stageClicks,0)
  const beforeStage=Date.now(), stageReceipt=await success(a,'--delete')
  assert.deepEqual(stageReceipt,{id:a,part:'pending-delete',until:removed()!.until})
  assert.ok(stageReceipt.until >= beforeStage+UNDO_MS && stageReceipt.until <= Date.now()+UNDO_MS)
  assert.equal(removed()?.report.id,a);assert.equal(deleted.length,0)
  const oldPending=removed()!
  // An unrelated snapshot may arrive during the pending window. Keep read state.
  assert.ok(Array.isArray(state.snapshot.reports))
  hostStore.setState({snapshot:{...state.snapshot,reports:state.snapshot.reports.map(row=>row.id===a?{...row,readState:'read'}:row)}})
  await fail(b,'--undo')
  assert.deepEqual(await success(a,'--undo'),{id:a,part:'undone'})
  assert.ok(useReports.getState().inbox.read.has(a));assert.equal(deleted.length,0)
  await success(a);await success(a,'--delete')
  useReports.getState().undo(oldPending)
  assert.equal(removed()?.report.id,a,'stale instance of the same ID is not the current undo')
  await success(b);await success(b,'--delete')
  await Promise.all(commandDone)
  assert.deepEqual(deleted,[a]);assert.deepEqual([...deletedReportIds(root)],[a])
  await fail(a,'--undo');assert.equal(removed()?.report.id,b)
  offset+=removed()!.until-Date.now()
  await fail(b,'--undo')
  // Native expiry is not cancelled by a refused late undo.
  useReports.getState().undo(removed()!)
  await Promise.all(commandDone)
  assert.deepEqual(deleted,[a,b]);assert.deepEqual([...deletedReportIds(root)].sort(),[a,b].sort())
  await success(c)
  covered=true;await fail(c,'--delete');covered=false
  const wrongHome=join(root,'wrong-home');mkdirSync(join(wrongHome,'client'),{recursive:true});writeFileSync(join(wrongHome,'client','host.json'),JSON.stringify(address))
  await fail(c,'--delete','--home',wrongHome)
  assert.equal(stageClicks,3);assert.equal(undoClicks,1)
  await success(c,'--delete');const stalePending=removed()!
  // If the live publication changes under the same identifier, its old undo is not authority to restore it.
  assert.ok(Array.isArray(state.snapshot.reports))
  hostStore.setState({snapshot:{...state.snapshot,reports:state.snapshot.reports.map(row=>row.id===c?{...row,body:'Replacement fixture'}:row)}})
  assert.equal(removed(),null);await fail(c,'--undo');useReports.getState().undo(stalePending)
  assert.equal(publishedReport(c)?.body,'Replacement fixture')
  assert.deepEqual(deleted,[a,b]);assert.equal(stageClicks,4);assert.equal(undoClicks,1)
  assert.equal(modelCalls,0)
})
