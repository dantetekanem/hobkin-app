import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { UiDrive } from '../../host/src/ui-drive.ts'
import { uiDriveHttp } from '../../host/src/ui-drive-http.ts'
import { parseUiDrive, runUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'
import { hostStore } from '../src/lib/host/client.ts'
import { useView } from '../src/app/view-store.ts'
import { useWorkTab } from '../src/features/work/tab.ts'
import { isStatisticsDestination } from '../../packages/hobkin/src/cli/work/statistics-contract.mjs'
import { sampleWork } from '../src/features/work/sample.ts'
import { openMountedStatistics } from '../src/app/statistics-window.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'

function fixture(kind: 'merged'|'ai-reviews'|'projects'='merged',follow=false) {
  const oldHost=hostStore.getState(),oldView=useView.getState(),oldTabs=useWorkTab.getState(),sample=sampleWork()
  const projects=sample.projects.slice(0,2).map(p=>({...p,name:'Twin'}))
  const work={...sample,projects,enabled:false,agents:0}
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'},work})
  useView.setState({screen:'home',trail:[]})
  useWorkTab.setState({tab:'work',period:30,listing:null,keptListing:null})
  let active:unknown,opened=false,blocked=false,actions=0,tabSelected=false,period=30,version='fold-1',picked='2026-11-21:2026-11-21'
  interface Mark {
    dataset:Record<string,string>; isConnected:boolean; closest:()=>null; matches:()=>boolean;scrollIntoView:()=>void;focus:()=>void;click:()=>void
    getAttribute:(name:string)=>string|null;querySelectorAll:(selector:string)=>Mark[];id:string
  }
  function control(dataset:Record<string,string>={},click=()=>{}):Mark {
    const n:Mark={dataset,isConnected:true,closest:()=>null,matches:()=>false,scrollIntoView:()=>{},focus:()=>{active=n},click,getAttribute:()=>null,querySelectorAll:()=>[],id:''}
    return n
  }
  const tab=control({},()=>{tabSelected=true;useWorkTab.getState().choose('numbers')})
  const reviewPanel=control()
  tab.getAttribute=()=>String(tabSelected)
  const seven=control({order:'7'},()=>{period=7;board.dataset.statisticsPeriod='7';useWorkTab.getState().setPeriod(7)})
  const chart=control({statisticsPicked:picked},()=>{if(kind==='ai-reviews'){useView.getState().openScreen('reviews');return}opened=true;sheet.dataset.statisticsFrom=picked.split(':')[0]??'';sheet.dataset.statisticsTo=picked.split(':')[1]??'';useWorkTab.getState().openList({chart:'merged',...(picked?{from:picked.split(':')[0]!,to:picked.split(':')[1]!}:{})})})
  Object.assign(chart,{dispatchEvent:(event:KeyboardEvent)=>{if(event.key==='ArrowLeft')picked='2026-11-20:2026-11-20';else if(event.key==='Home')picked='';chart.dataset.statisticsPicked=picked;return true}})
  chart.getAttribute=n=>n==='role'?'button':null
  const area=control();area.id=`numbers-${kind}`;area.querySelectorAll=()=>kind==='projects'?[rowA,rowB]:[chart]
  const board=control({statisticsPeriod:String(period),statisticsState:'ready',statisticsAt:version,statisticsFrom:'2026-11-15',statisticsTo:'2026-11-21',statisticsMembers:JSON.stringify(projects.map(p=>({slug:p.slug,item:'same',at:new Date(2026,10,20,12).toISOString(),outcome:'declined'})))})
  board.querySelectorAll=s=>s==='[id]'?[area]:[seven]
  const root=control();root.querySelectorAll=s=>s==='[data-statistics-period]'?[board]:[tab]
  const content=control();content.querySelectorAll=s=>s==='[data-work-drive-root]'&&opened?[]:[root]
  const reviewContent=control();reviewContent.querySelectorAll=s=>s==='[data-review-queue]'?[reviewPanel]:[]
  const projectContent=control()
  const openRow=(slug:string)=>{actions++;if(follow){if(kind==='merged')useWorkTab.getState().listed('same',slug);useView.getState().openProject(slug)}}
  const rowA=control({decided:'same',statisticsProject:projects[0]!.slug},()=>openRow(projects[0]!.slug))
  const rowB=control({decided:'same',statisticsProject:projects[1]!.slug},()=>openRow(projects[1]!.slug))
  rowA.getAttribute=rowB.getAttribute=n=>n==='role'?'button':null
  const close=control({},()=>{opened=false})
  const sheet=control({statisticsList:'merged',statisticsState:'ready',statisticsAt:version,statisticsListed:'true',statisticsFrom:'',statisticsTo:''})
  sheet.getAttribute=n=>n==='data-ui-drive-overlay'?'detail-decided':n==='data-open'&&opened?'':null
  sheet.querySelectorAll=s=>s==='[data-decided]'?[rowA,rowB]:[close]
  const page={get activeElement(){return active},querySelectorAll:(s:string)=>s.includes('data-ui-drive-overlay')?opened?[sheet]:[]:[content]} as unknown as Document
  const observe=():UiDriveObservation=>{const view=useView.getState(),project=view.screen==='project',sheetOpen=opened&&!project&&sheet.getAttribute('data-open')!==null;return {screen:view.screen,routeKey:project?`project:${view.project}`:view.screen,owner:project?projectContent:view.screen==='reviews'?reviewContent:content,visible:true,focus:active?'screen':null,overlay:blocked?'dialog':sheetOpen?'detail':null,overlayStack:blocked?['dialog']:sheetOpen?['detail-decided']:[],workSheet:sheetOpen?'detail-decided':undefined,selection:null,...(project?{selectedEntity:{kind:'project' as const,id:view.project!}}:{}),controls:[]}}
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node
  return {projects,work,observe,active:()=>active,rowB,actions:()=>actions,close,opened:()=>opened,replace:()=>{version='fold-2';board.dataset.statisticsAt=version},replaceMembers:()=>{board.dataset.statisticsMembers='[]'},replaceProject:(slug:string)=>hostStore.setState({work:{...work,projects:work.projects.map(p=>p.slug===slug?{...p,repo:'different/source'}:p)}}),block:()=>{blocked=true},open:(action:Parameters<typeof openMountedStatistics>[0],before=observe(),mayAct=()=>true)=>openMountedStatistics(action,before,page,drawn,()=>true,mayAct),restore:()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true);useWorkTab.setState(oldTabs,true)}}
}

test('mounted statistics selects a real day and exact project item without pressing its native project link',()=>{
  const f=fixture()
  // Bun's non-browser test environment needs only the key event shape consumed by the native control.
  const old=globalThis.KeyboardEvent
  if(!old)Object.defineProperty(globalThis,'KeyboardEvent',{configurable:true,value:class {key:string;constructor(_:string,init:{key:string}){this.key=init.key}}})
  try{
    const land=f.open({tab:'statistics',days:7,chart:'merged',from:'2026-11-20',to:'2026-11-20',project:f.projects[1]!.slug,item:'same'})!
    for(let i=0;i<8&&!land.receipt;i++)land(f.observe())
    assert.deepEqual(land.receipt,{tab:'statistics',days:7,chart:'merged',from:'2026-11-20',to:'2026-11-20',project:f.projects[1]!.slug,item:'same'})
    assert.equal(f.active(),f.rowB);assert.equal(f.actions(),0);assert.equal(f.opened(),true)
    f.close.click();assert.equal(f.opened(),false);assert.equal(useView.getState().trail.at(-1)?.screen,'home')
    assert.equal(hostStore.getState().work,f.work)
  }finally{f.restore();if(!old)Reflect.deleteProperty(globalThis,'KeyboardEvent')}
})
test('a replaced numbers fold cannot certify the stale selected day',()=>{
  const f=fixture()
  try{
    const land=f.open({tab:'statistics',days:7,chart:'merged',from:'2026-11-21',to:'2026-11-21'})!
    assert.equal(land(f.observe()),false);assert.equal(land(f.observe()),false);assert.equal(land(f.observe()),false)
    f.replace();assert.equal(land(f.observe()),false);assert.equal(land.receipt,undefined);assert.equal(f.opened(),false)
  }finally{f.restore()}
})


test('follow leaves native AI Reviews open until an explicit return to the source chart',()=>{
  const f=fixture('ai-reviews',true)
  try {
    const land=f.open({tab:'statistics',days:7,chart:'ai-reviews',from:'2026-11-21',to:'2026-11-21',follow:true})!
    let reviews=false
    for(let i=0;i<12&&!land.receipt;i++){land(f.observe());reviews ||= useView.getState().screen==='reviews'}
    assert.equal(reviews,true)
    assert.equal(useView.getState().screen,'reviews')
    assert.equal(useWorkTab.getState().tab,'numbers')
    assert.deepEqual(land.receipt,{tab:'statistics',days:7,chart:'ai-reviews',from:'2026-11-21',to:'2026-11-21',follow:true})
    const back=f.open({tab:'statistics',days:7,chart:'ai-reviews',from:'2026-11-21',to:'2026-11-21',return:true})!
    for(let i=0;i<12&&!back.receipt;i++)back(f.observe())
    assert.equal(useWorkTab.getState().tab,'numbers')
    assert.deepEqual(back.receipt,{tab:'statistics',days:7,chart:'ai-reviews',from:'2026-11-21',to:'2026-11-21',return:true})
  } finally {f.restore()}
})

test('follow exact twin project row and its native Work return trail',()=>{
  const f=fixture('projects',true)
  try {
    const slug=f.projects[1]!.slug
    const land=f.open({tab:'statistics',days:7,chart:'projects',project:slug,follow:true})!
    let visited=false
    for(let i=0;i<12&&!land.receipt;i++){land(f.observe());if(useView.getState().screen==='project'){assert.equal(useView.getState().project,slug);visited=true}}
    assert.equal(visited,true);assert.equal(f.actions(),1);assert.equal(useView.getState().trail.at(-1)?.screen,'work')
    assert.equal(useView.getState().screen,'project')
    assert.deepEqual(land.receipt,{tab:'statistics',days:7,chart:'projects',project:slug,follow:true})
    const back=f.open({tab:'statistics',days:7,chart:'projects',project:slug,return:true})!
    for(let i=0;i<12&&!back.receipt;i++)back(f.observe())
    assert.equal(f.active(),f.rowB);assert.equal(useView.getState().screen,'work');assert.equal(useView.getState().trail.at(-1)?.screen,'home')
    assert.deepEqual(back.receipt,{tab:'statistics',days:7,chart:'projects',project:slug,return:true})
  } finally {f.restore()}
})

test('follow rejects an item outside the requested exact day',()=>{
  const f=fixture('merged',true)
  try {
    const slug=f.projects[1]!.slug
    const land=f.open({tab:'statistics',days:7,chart:'merged',from:'2026-11-21',to:'2026-11-21',project:slug,item:'same',follow:true})!
    // The selected day in the fixture is the 20th; no matching membership on the 21st.
    for(let i=0;i<12&&!land.receipt;i++)land(f.observe())
    assert.equal(land.receipt,undefined);assert.equal(f.actions(),0)
  } finally {f.restore()}
})

test('proof and token readouts cannot request native follow',()=>{
  for(const chart of ['proofs','tokens','projects','merged']) assert.equal(isStatisticsDestination({tab:'statistics',chart,follow:true}),false)
})


test('follow returned Decided list verifies the same exact row and fold',()=>{
  const f=fixture('merged',true)
  const old=globalThis.KeyboardEvent
  if(!old)Object.defineProperty(globalThis,'KeyboardEvent',{configurable:true,value:class {key:string;constructor(_:string,init:{key:string}){this.key=init.key}}})
  try {
    const slug=f.projects[1]!.slug
    const land=f.open({tab:'statistics',days:7,chart:'merged',from:'2026-11-20',to:'2026-11-20',project:slug,item:'same',follow:true})!
    let visited=false
    for(let i=0;i<15&&!land.receipt;i++){land(f.observe());if(useView.getState().screen==='project'){assert.equal(useView.getState().project,slug);visited=true}}
    assert.equal(visited,true);assert.equal(f.actions(),1);assert.equal(useView.getState().screen,'project')
    assert.deepEqual(land.receipt,{tab:'statistics',days:7,chart:'merged',from:'2026-11-20',to:'2026-11-20',project:slug,item:'same',follow:true})
    assert.equal(f.observe().selectedEntity?.kind,'project')
    const back=f.open({tab:'statistics',days:7,chart:'merged',from:'2026-11-20',to:'2026-11-20',project:slug,item:'same',return:true})!
    for(let i=0;i<15&&!back.receipt;i++)back(f.observe())
    assert.equal(f.active(),f.rowB);assert.equal(f.opened(),true);assert.equal(useView.getState().screen,'work')
    assert.deepEqual(back.receipt,{tab:'statistics',days:7,chart:'merged',from:'2026-11-20',to:'2026-11-20',project:slug,item:'same',return:true})
    assert.equal(useWorkTab.getState().listing?.slug,slug)
  } finally {f.restore();if(!old)Reflect.deleteProperty(globalThis,'KeyboardEvent')}
})

test('a return cannot certify an identically named replacement project or stale fold',()=>{
  for(const change of ['project','members','overlay'] as const){
    const f=fixture('projects',true)
    try {
      const slug=f.projects[1]!.slug
      const request={tab:'statistics' as const,days:7,chart:'projects',project:slug}
      const land=f.open({...request,follow:true})!
      for(let i=0;i<12&&!land.receipt;i++)land(f.observe())
      assert.ok(land.receipt);assert.equal(useView.getState().screen,'project')
      if(change==='project')f.replaceProject(slug)
      else if(change==='members')f.replaceMembers()
      else f.block()
      const back=f.open({...request,return:true})
      if(change==='members'){
        assert.ok(back)
        for(let i=0;i<12&&!back.receipt;i++)back(f.observe())
        assert.equal(back.receipt,undefined)
      }else{
        assert.equal(back,undefined)
        assert.equal(useView.getState().screen,'project')
      }
      assert.equal(f.actions(),1)
    }finally{f.restore()}
  }
})


test('public parser, host loopback and retained mounted Work follow/return acknowledge the actual destination', async t => {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'work-statistics-drive-')))
  const f=fixture('merged',true)
  const old=globalThis.KeyboardEvent
  if(!old)Object.defineProperty(globalThis,'KeyboardEvent',{configurable:true,value:class {key:string;constructor(_:string,init:{key:string}){this.key=init.key}}})
  const drive=createUiDrive({observe:f.observe,currentScreen:()=>f.observe().screen,currentRoute:()=>f.observe().routeKey!,navigate:screen=>useView.getState().openScreen(screen),subscribeView:useView.subscribe,wait:async()=>{},openWork:f.open})
  const host=new UiDrive({root:home,captureEpoch:()=> 'fixture-owner'})
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{
    const {id,action}=JSON.parse(text)
    void drive.run(action).then(result=>{const message={type:'ui-receipt',id,...result};host.receipt(socket,message,JSON.stringify(message))})
  }}) as unknown as WebSocket
  host.open(socket,'/?ui=1')
  const serve=uiDriveHttp('fixture-token',host)
  const server=createServer((req,res)=>{if(!serve(req,res))res.writeHead(404).end()})
  t.after(()=>{server.close();host.close();drive.dispose();f.restore();rmSync(home,{recursive:true,force:true});if(!old)Reflect.deleteProperty(globalThis,'KeyboardEvent')})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  mkdirSync(join(home,'client'));writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as {port:number}).port,token:'fixture-token'}))
  const slug=f.projects[1]!.slug
  const words=['work','--tab','statistics','--days','7','--chart','merged','--from','2026-11-20','--to','2026-11-20','--project',slug,'--item','same','--json']
  const run=async(flag:string)=>{const parsed=parseUiDrive('open',[...words,flag]);assert.ok('action' in parsed);return JSON.parse(await runUiDrive(home,parsed))}
  const moved=await run('--follow')
  assert.equal(moved.view.screen,'project');assert.equal(moved.view.selection,slug);assert.deepEqual(moved.view.selectedEntity,{kind:'project',id:slug})
  assert.equal(moved.view.work.follow,true);assert.equal(moved.view.work.item,'same');assert.equal(f.actions(),1)
  assert.equal(useView.getState().screen,'project') // Follow must leave the real project open, not round-trip silently.
  const restored=await run('--return')
  assert.equal(restored.windowId,moved.windowId);assert.equal(restored.view.screen,'work');assert.equal(restored.view.selection,null);assert.deepEqual(restored.view.overlayStack,['detail-decided']);assert.equal(restored.view.work.return,true)
  assert.equal(f.active(),f.rowB);assert.equal(f.actions(),1);assert.equal(useView.getState().trail.at(-1)?.screen,'home');assert.equal(hostStore.getState().work,f.work)
})
