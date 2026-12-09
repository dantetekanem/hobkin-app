import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createStore } from 'zustand/vanilla'
import { act, createElement } from 'react'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountView, readViews, passing } from './view-draws.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import type { HomeInput } from '../src/features/home/types.ts'

const cli=fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
test('click the exact Home card, inspect the real committed saved run, and return through its reader',{timeout:45000},async t=>{
  const home=process.env.HOBKIN_HOME!, temp=process.env.HOME!
  assert.ok(process.env.HOBKIN_HOME_JOURNEY_FIXTURE==='1' && temp.includes('home-report-journey-'))
  assert.equal(home,join(temp,'home'))
  const dir=join(home,'routines','daily');mkdirSync(dir,{recursive:true})
  const routine={id:'fixture',title:'Same title',at:'09:00',timezone:'UTC',enabled:false,harness:'pi',effort:'medium',cwd:home,context:[]}
  writeFileSync(join(dir,'fixture.md'),`---\n${JSON.stringify(routine)}\n---\nFixture job.\n`)
  let calls=0
  const host=await hostFor(t,{root:home,keychain:false,integrationFolder:[],scripted:{reply:()=>{calls++;return {text:'Fixture result'}}}})
  const client=await Client.connect(host);afterTest(t,()=>client.close());await client.live()
  const seed=async()=>{
    const {run}=await client.run<{run:string}>('routine.run',{id:routine.id})
    await client.until(({snapshot})=>!!snapshot.completedJobReports?.[run]&&!!snapshot.telemetry?.runs.some(row=>row.runId===run&&row.status==='completed'&&row.sessionId),'fixture finished')
    return {run,id:client.view.snapshot.completedJobReports![run]!.id,session:client.view.snapshot.telemetry!.runs.find(row=>row.runId===run)!.sessionId!}
  }
  const first=await seed(), second=await seed(), beforeCalls=calls
  const job=join(home,'jobs',`${second.session}.jsonl`)
  const branch=[{type:'session',version:3,id:second.session},{type:'message',id:'root',parentId:null,message:{role:'user',content:'fixture root'}},{type:'message',id:'sibling',parentId:'root',message:{role:'assistant',content:'excluded sibling'}},{type:'message',id:'leaf',parentId:'root',message:{role:'assistant',content:'exact fixture leaf'}}].map(row=>JSON.stringify(row)).join('\n')+'\n'
  writeFileSync(job,branch)
  const store=createStore(()=>initialHostState)
  let drive:ReturnType<typeof import('../src/app/ui-drive.ts').createUiDrive>|undefined
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:m=>store.setState(s=>applyHostMessage(s,m),true),onLink:l=>store.setState(s=>applyLink(s,l),true),createUiDrive:()=>drive!})
  Object.assign(globalThis,{location:{search:''},__hobkinHost:{store,connection,holds:0},CSS:{escape:(value:string)=>value},requestAnimationFrame:(callback:()=>void)=>setTimeout(callback,0),cancelAnimationFrame:clearTimeout})
  const box=({children,ref,...props}:any)=>createElement('div',{ref,...Object.fromEntries(Object.entries(props).filter(([k])=>k.startsWith('data-')||k.startsWith('aria-')))},children)
  readViews({'motion/react':{motion:new Proxy({},{get:()=>box}),AnimatePresence:passing,useReducedMotionConfig:()=>true},'app/Reveal.tsx':{Rise:passing,Hero:passing},'avatar/Hob.tsx':{Hob:()=>null},'components/ui/button.tsx':{Button:({children,...props}:any)=>createElement('button',props,children),buttonVariants:()=>''},'features/review/code/use-highlighted.ts':{useHighlighted:()=>({lines:[],styles:[],done:true})}})
  const {HomeView}=await import('../src/features/home/HomeView.tsx')
  const {observedHome,homeControl}=await import('../src/features/home/window.ts')
  const {homeParts,withAgents}=await import('../src/features/home/model.ts')
  const {boardOf}=await import('../src/features/home/board.ts')
  const {Reader}=await import('../src/features/reports/Reader.tsx')
  const {useReports,publishedReport}=await import('../src/features/reports/store.ts')
  const {useView}=await import('../src/app/view-store.ts')
  const {createUiDrive}=await import('../src/app/ui-drive.ts')
  const {openMountedReport}=await import('../src/app/report-window.ts')
  const {mountedShell}=await import('../src/app/shell-window.ts')
  useView.setState({screen:'home',trail:[],spotlight:false,veil:null}) // initial route only
  const input:HomeInput={now:Date.now(),reports:[],read:new Set(),attention:null,waiting:[],question:null,work:null,live:true,contributions:[],routines:[],agents:[],wins:null,integrations:null,dismissed:new Set(),thoughts:null}
  const model=withAgents(homeParts(input),[])
  const card={kind:'today' as const,label:'Report',reason:'new',tone:'ok' as const,mood:'happy' as const,title:'Same title',detail:null,next:null,facts:[],choices:[],pick:null,why:null,secondary:null}
  model.stack=[first,second].map(row=>({...card,id:row.id,primary:{label:'Read report',target:{to:'report',id:row.id}}}))
  const board={...boardOf(null),widgets:boardOf(null).widgets.filter(w=>w.kind==='stage')}
  function Fixture(){
    const screen=useView(s=>s.screen), id=useReports(s=>s.openId), report=useReports(s=>s.inbox.reports.find(r=>r.id===id))
    return createElement('div',{'data-ui-drive-content':screen,key:screen},screen==='home'?createElement(HomeView,{model,board}):report?createElement('div',{'data-report-drive-root':true},createElement(Reader,{report,at:1,of:2,onStep:()=>{},onClose:()=>useReports.getState().close(),onReply:()=>{throw Error('Unexpected reply')}})):null)
  }
  const mounted=await mountView(()=>createElement(Fixture),true)
  try {
    type N=typeof mounted.container
    type Q=N&{querySelectorAll(selector:string):N[];getAttribute(key:string):string|null;open:boolean}
    const proto=Object.getPrototypeOf(mounted.container)
    const oldMatch=proto.matches
    proto.matches=function(this:N,selector:string){return selector.split(',').some(part=>{part=part.trim();if(part===':disabled')return this.disabled;if(part==='details:not([open])')return this.tagName==='DETAILS'&&!('open'in this.attributes);const match=/^(\w+)?\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);return match?(!match[1]||this.tagName===match[1].toUpperCase())&&(match[3]===undefined?match[2]! in this.attributes:String(this.attributes[match[2]!])===match[3]):oldMatch.call(this,part)})}
    proto.querySelectorAll=function(this:N,selector:string):N[]{return this.childNodes.flatMap(child=>[...(child.matches(selector)?[child]:[]),...(child as Q).querySelectorAll(selector)])}
    proto.getAttribute=function(this:N,key:string){return key in this.attributes?String(this.attributes[key]):null}
    proto.focus=function(this:N){Object.assign(document,{activeElement:this})}
    proto.dispatchEvent=()=>true
    Object.defineProperty(proto,'open',{get(this:N){return 'open'in this.attributes}})
    const oldClick=proto.click;proto.click=function(this:N){void act(()=>oldClick.call(this))}
    Object.assign(document,{querySelector:(s:string)=>mounted.container.querySelector(s),querySelectorAll:(s:string)=>s.startsWith('[data-active-canvas-screen=')?[mounted.container.firstChild]: (mounted.container as Q).querySelectorAll(s)})
    const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node?.isConnected
    const shell=mountedShell(document,drawn,()=>true)
    const driveShell=(action:Parameters<typeof shell.shell>[0],before:Parameters<typeof shell.shell>[1],control?:Parameters<typeof shell.shell>[2])=>{
      let landing:ReturnType<typeof shell.shell>|undefined
      act(()=>{landing=shell.shell(action,before,control)})
      return landing
    }
    const observe=():UiDriveObservation=>{
      const owner=mounted.container.firstChild!, reader=owner.querySelector('[data-reader]'), id=reader?.attributes['data-reader']
      const screen=useView.getState().screen
      return {screen,routeKey:screen,owner,visible:true,overlay:null,controls:[],focus:owner.contains(document.activeElement as unknown as N)?'screen':null,selection:id?`reports:${id}`:null,selectedEntity:id?{kind:'report',id}:undefined}
    }
    drive=createUiDrive({observe,currentScreen:()=>useView.getState().screen,subscribeView:useView.subscribe,navigate:s=>useView.getState().openMenuScreen(s),wait:()=>new Promise(resolve=>setTimeout(resolve,16)),readHome:observedHome,homeControl:(owner,w,id,d)=>homeControl(owner,w,id,d,()=>true),openReport:(a,b,m)=>openMountedReport(a,b,document,drawn,()=>true,m),shell:driveShell})
    afterTest(t,()=>connection.stop());connection.start()
    await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{stop();reject(Error('window not live'))},5000);const stop=store.subscribe(s=>{if(isLive(s)&&s.snapshotReady&&s.snapshot.connection==='connected'){clearTimeout(timer);stop();resolve()}})})
    assert.equal(publishedReport(first.id)?.title,publishedReport(second.id)?.title)
    const reads=()=>{const file=join(home,'runtime','telemetry.jsonl');return existsSync(file)?readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(row=>row.type==='report_read'):[]}
    const reports=()=>Object.fromEntries(readdirSync(join(home,'reports')).map(name=>[name,readFileSync(join(home,'reports',name),'utf8')]))
    const beforeReports=reports(), beforeMessages=JSON.stringify(store.getState().messages), beforeRuns=JSON.stringify(store.getState().snapshot.telemetry?.runs)
    const run=(...args:string[])=>new Promise<{code:number,out:string,err:string}>(resolve=>execFile(process.execPath,[cli,...args,'--json','--home',home],{cwd:temp,timeout:10000,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err})))
    const ok=async(...args:string[])=>{const r=await run(...args);assert.equal(r.code,0,r.err);return JSON.parse(r.out)}
    const headless=await ok('reports','show',first.id);assert.equal(headless.id,first.id);assert.equal(headless.body,publishedReport(first.id)?.body);assert.deepEqual(reads(),[])
    const show=()=>ok('home','show')
    const entries=(await show()).view.home.sections[0].entries
    assert.deepEqual(entries.slice(0,2).map((e:any)=>e.title),['Same title','Same title'])
    await ok('home','choose',entries[1].actions.find((a:any)=>a.label==='Choose card').ref)
    const selected=(await show()).view.home;assert.equal(selected.selectedCard,second.id)
    const receipt=await ok('home','choose',selected.sections[0].entries[1].actions.find((a:any)=>a.label==='Read report').ref)
    assert.equal(receipt.view.homeChoice.destination,`report:${second.id}`)
    assert.equal(observe().selection,`reports:${second.id}`);assert.deepEqual(reads(),[])
    await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{stop();reject(Error('reader dwell missing'))},8000);const stop=store.subscribe(s=>{if(Array.isArray(s.snapshot.reports)&&s.snapshot.reports.some(row=>row.id===second.id&&row.readState==='read')){clearTimeout(timer);stop();resolve()}})})
    assert.deepEqual(reads().map(r=>[r.id,r.dwellMs]),[[second.id,3000]])
    assert.equal((await ok('open','report',second.id,'--saved-run')).view.report.part,'saved-run')
    const panel=mounted.container.querySelector('[data-saved-run]')!
    const nestedBack=await run('ui','back');assert.notEqual(nestedBack.code,0);assert.equal(nestedBack.out,'');assert.match(nestedBack.err,/unavailable/i)
    assert.equal(useView.getState().screen,'reports');assert.equal(mounted.container.querySelector('[data-saved-run]'),panel)
    assert.match(panel.textContent,new RegExp(second.run));assert.match(panel.textContent,/exact fixture leaf/);assert.doesNotMatch(panel.textContent,/excluded sibling/)
    const inspected=await ok('open','report',second.id,'--saved-inspect');assert.equal(inspected.view.report.inspection.steps,2)
    assert.equal((await ok('open','report',second.id,'--back')).view.report.id,second.id)
    assert.equal(mounted.container.querySelector('[data-saved-run]'),null)
    assert.equal(observe().selection,`reports:${second.id}`)
    assert.equal(document.activeElement,mounted.container.querySelector('[data-reader]') as unknown as Element)
    assert.equal(useView.getState().trail.at(-1)?.screen,'home')
    const leave=await run('ui','leave');assert.notEqual(leave.code,0);assert.equal(leave.out,'');assert.match(leave.err,/unavailable/i)
    assert.equal(useView.getState().screen,'reports');assert.equal(useView.getState().trail.at(-1)?.screen,'home')
    const returned=await ok('ui','back');assert.equal(returned.view.screen,'home')
    assert.equal(useView.getState().screen,'home');assert.equal(useView.getState().trail.length,0)
    const homeOwner=mounted.container.querySelector('[data-ui-drive-content="home"]')
    assert.ok(homeOwner);assert.equal(observe().owner,homeOwner);assert.equal(observe().screen,'home')
    assert.equal(returned.view.focus,null);assert.equal(returned.view.selection,null)
    assert.deepEqual(reports(),beforeReports);assert.equal(readFileSync(job,'utf8'),branch);assert.equal(JSON.stringify(store.getState().messages),beforeMessages);assert.equal(calls,beforeCalls);assert.equal(JSON.stringify(store.getState().snapshot.telemetry?.runs),beforeRuns)
  } finally {drive?.dispose();await mounted.unmount()}
})
