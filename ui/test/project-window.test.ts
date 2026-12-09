import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { UiDrive } from '../../host/src/ui-drive.ts'
import { createUiDrive } from '../src/app/ui-drive.ts'
import { parseUiDrive, runUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'
import type { UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useView } from '../src/app/view-store.ts'
import { openMountedGoal } from '../src/app/project-goal-window.ts'
import { hobkinAgentId, type HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { WorkGoal } from '#shared/protocol/work.ts'
import { openMountedProject } from '../src/app/project-window.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { sampleWork } from '../src/features/work/sample.ts'

const when='2026-01-01T00:00:00.000Z'
function fixture(shellFactory?:typeof import('../src/app/shell-window.ts').mountedShell) {
  const oldHost=hostStore.getState(),oldView=useView.getState()
  const sample=sampleWork()
  const goal:WorkGoal={id:'0aa0bb',words:'Fixture goal',state:'active',phase:'planning',hobkin:'a1b2c3d4',tasks:{total:0,finished:0,working:0},at:when}
  const planner:HobkinSummary={id:'a1b2c3d4',title:'Fixture planner',cwd:'/fixture',engine:{kind:'tier',tier:'high'},state:'waiting',turns:1,run:null,last:null,waiting:{since:when,seen:false},createdAt:when}
  const projects=sample.projects.slice(0,3).map((p,i)=>({...p,slug:`island-${i}`,state:'chosen' as const,...(i===0?{goals:[goal]}:{})}))
  assert.equal(projects.length,3)
  const work={...sample,projects,enabled:false,agents:0}
  const run={id:'exact-worker',title:'same name',state:'running',kind:'background' as const,startedAt:when,work:{slug:'island-0'}}
  hostStore.setState({home:'/project-fixture',epoch:1,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected',runs:[run],hobkins:[planner]},work})
  useView.setState({screen:'work',trail:[],openAgent:null})
  let covered=false,danger=0,active:unknown=null,lastSection:string|null=null
  const mark=(attrs:Record<string,string>={},dataset:Record<string,string>={},click=()=>{})=>({dataset,getAttribute:(name:string)=>attrs[name],isConnected:true,closest:()=>null,matches:()=>false,scrollIntoView:()=>{},focus:()=>{active=dataset},click})
  const launch=mark({}, {},()=>useView.getState().openScreen('world'))
  const island=mark({}, {worldIsland:'island-0'},()=>useView.getState().openProject('island-0'))
  const worker=mark({}, {worldAgent:run.id,worldSlug:'island-0',worldStartedAt:when},()=>useView.getState().openAgentCanvas(run.id))
  const globe={...mark({'data-world-drive-root':JSON.stringify(['/project-fixture',1])}),querySelectorAll:(selector:string)=>selector==='button[data-world-island]'?[island]:selector==='button[data-world-agent]'?[worker]:[]}
  const primary=mark({}, {},()=>danger++)
  const plannerButton=mark({},{goalConversation:planner.id},()=>useView.getState().openAgentCanvas(hobkinAgentId(planner.id)))
  const goalRow={...mark({},{goal:goal.id,goalProject:'island-0',goalPlanner:planner.id},()=>danger++),querySelectorAll:(selector:string)=>selector==='button[data-goal-conversation]'?[plannerButton]:[]}
  const section={...mark(),id:'project-goals',querySelector:()=>primary,querySelectorAll:(selector:string)=>selector==='[data-goal]'?[goalRow]:[]}
  const review=(id:string)=>mark({'aria-label':'Same label'}, {projectHandoffRow:`island-0:${id}`,projectHandoffTarget:`change:island-0:${id}`},()=>danger++)
  let reviews=[review('one'), review('two')]
  const waiting={...mark(),id:'project-waiting',scrollIntoView:()=>{lastSection='project-waiting'},querySelector:()=>reviews[0],querySelectorAll:()=>reviews}
  const pr=mark({'aria-label':'Open PR','href':'https://github.com/org/repo/pull/123'},{projectHandoffRow:'proofs',projectHandoffTarget:'https://github.com/org/repo/pull/123'},()=>danger++)
  const readiness={...mark(),id:'project-readiness',querySelectorAll:()=>[pr]}
  const mergedReview=mark({'aria-label':'Already merged'},{projectHandoffRow:'merged-one',projectHandoffTarget:'change:island-0:merged-one',projectHandoffVersion:'old-head'},()=>danger++)
  const merged={...mark(),id:'project-merged',scrollIntoView:()=>{lastSection='project-merged'},querySelector:()=>mergedReview,querySelectorAll:()=>[mergedReview]}
  const flows=['project-queue','project-at-work','project-models'].map(id=>({...mark(),id,scrollIntoView:()=>{lastSection=id},querySelector:()=>null,querySelectorAll:()=>[]}))
  const project={...mark({}, {projectDriveSlug:'island-0',projectDriveKind:'taken'}),querySelectorAll:(selector:string)=>selector==='section[id]'?[section,waiting,readiness,merged,...flows]:[]}
  const content={querySelectorAll:(selector:string)=>selector==='button[data-opens="world"]'?[launch]:selector==='[data-world-drive-root]'?[globe]:selector==='[data-project-drive-slug]'?[project]:selector==='section[id]'?[section]:[]}
  const page={get activeElement(){return active===primary.dataset?primary:active===goalRow.dataset?goalRow:reviews.find(row=>row.dataset===active)??(active===pr.dataset?pr:active===mergedReview.dataset?mergedReview:null)}} as unknown as Document
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node
  const observe=():UiDriveObservation=>{const view=useView.getState();return {screen:view.screen,routeKey:view.screen==='project'?`project:${view.project}`:view.screen==='agent'?`agent:${view.openAgent}`:view.screen,owner:content,visible:true,focus:page.activeElement?'screen':null,overlay:covered?'dialog':null,selection:view.screen==='agent'?`agent:${view.openAgent}`:view.screen==='project'?`project:${view.project}`:null,controls:[]}}
  let clock=0
  const mounted=createUiDrive({shell:shellFactory?.(page,drawn,()=>true).shell,observe,currentScreen:()=>observe().screen,currentRoute:()=>observe().routeKey!,subscribeView:useView.subscribe,navigate:()=>{throw Error('unexpected generic navigation')},openProjectWindow:(action,before,mayAct)=>openMountedProject(action,before,page,drawn,()=>true,mayAct),openGoalWindow:({kind,...action},before,mayAct)=>openMountedGoal(action,before,page,drawn,()=>true,mayAct),now:()=>clock,wait:async()=>{clock+=100}})
  return {mounted,work,run,observe,waiting,readiness,scrolledSection:()=>lastSection,replaceReview:()=>{reviews=[review('one'),review('two')]},focused:()=>page.activeElement,open:(action:Parameters<typeof openMountedProject>[0])=>openMountedProject(action,observe(),page,drawn,()=>true),cover:()=>{covered=true},replace:()=>hostStore.setState({snapshot:{...hostStore.getState().snapshot,runs:[{...run,startedAt:'2026-01-02T00:00:00.000Z'}]}}),fewer:()=>hostStore.setState({work:{...work,projects:work.projects.slice(0,2)}}),danger:()=>danger,close:()=>{mounted.dispose();hostStore.setState(oldHost,true);useView.setState(oldView,true)}}
}

test('Work off: World island opens only its mounted project, and exact project section does not click an action',()=>{
  const f=fixture()
  try {
    const land=f.open({screen:'world',island:'island-0'})!
    assert.equal(land(f.observe()),false)
    assert.equal(land(f.observe()),false)
    assert.equal(land(f.observe()),true)
    assert.deepEqual(land.receipt,{screen:'world',island:'island-0'})
    const section=f.open({screen:'project',project:'island-0',section:'goals'})!
    assert.equal(section(f.observe()),false)
    assert.equal(section(f.observe()),true)
    assert.equal(f.danger(),0)
    assert.equal(hostStore.getState().work,f.work)
    assert.equal(f.work.enabled,false);assert.equal(f.work.agents,0)
    assert.equal(f.open({screen:'project',project:'unknown'}),undefined)
  }finally{f.close()}
})

test('World refuses fewer than three chosen projects, covers and replacement turns',()=>{
  const f=fixture()
  try {
    const exact={screen:'world' as const,island:'island-0',worker:f.run.id,startedAt:when}
    const land=f.open(exact)!
    assert.equal(land(f.observe()),false)
    assert.equal(land(f.observe()),false)
    f.replace()
    assert.equal(land(f.observe()),false)
    assert.equal(land.receipt,undefined)
    assert.equal(f.open(exact),undefined)
    f.fewer();assert.equal(f.open({screen:'world'}),undefined)
    f.cover();assert.equal(f.open({screen:'project',project:'island-0'}),undefined)
  }finally{f.close()}
})

/** Public CLI wire, authenticated owner and mounted verifier in one disposable window. No actual network service. */
test('public exact World/project/worker roundtrip and unrelated receipts are refused', async()=>{
  const previousLocation=Object.getOwnPropertyDescriptor(globalThis,'location')
  if(!previousLocation)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  const {mountedShell}=await import('../src/app/shell-window.ts')
  const f=fixture(mountedShell)
  const home=realpathSync(mkdtempSync(join(tmpdir(),'project-window-public-')))
  mkdirSync(join(home,'client'));writeFileSync(join(home,'client','host.json'),JSON.stringify({port:1234,token:'disposable-token'}))
  const server=new UiDrive({root:home,captureEpoch:()=> 'fixture-epoch',goalBinding:action=>action.goal==='0aa0bb'?{identity:'goal-fixture',planner:action.planner?'a1b2c3d4':null}:null})
  let alter:(view:Record<string,unknown>)=>object = view=>view
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(raw:string)=>{
    const req=JSON.parse(raw)
    void f.mounted.run(req.action).then(result=>{
      const receipt=result.ok?{type:'ui-receipt',id:req.id,ok:true,view:alter(result.view as unknown as Record<string,unknown>)}:{type:'ui-receipt',id:req.id,...result}
      server.receipt(socket,receipt,JSON.stringify(receipt))
    })
  }}) as unknown as WebSocket
  server.open(socket,'/?ui=1')
  const oldFetch=globalThis.fetch
  globalThis.fetch=(async (_url,options)=>{
    assert.equal(new Headers(options?.headers).get('authorization'),'Bearer disposable-token')
    const {action}=JSON.parse(String(options?.body)) as {action:UiDriveAction}
    const result=await server.run(action,home)
    return new Response(JSON.stringify(result),{status:result.ok?200:409,headers:{'content-type':'application/json'}})
  }) as typeof fetch
  const open=async (...args:string[])=>{const parsed=parseUiDrive('open',[...args,'--json']);assert.ok('action' in parsed);return JSON.parse(await runUiDrive(home,parsed))}
  try {
    assert.equal((await open('world')).view.screen,'world')
    assert.deepEqual((await open('world','--island','island-0')).view.projectWindow,{screen:'world',island:'island-0'})
    assert.deepEqual((await open('project','island-0','--section','goals')).view.projectWindow,{screen:'project',project:'island-0',section:'goals'})
    assert.deepEqual((await open('project','island-0','--goal','0aa0bb')).view.goalWindow,{screen:'project',project:'island-0',goal:'0aa0bb'})
    assert.deepEqual((await open('project','island-0','--goal','0aa0bb','--planner')).view.goalWindow,{screen:'project',project:'island-0',goal:'0aa0bb',planner:'a1b2c3d4'})
    assert.equal(useView.getState().openAgent,'hobkin:a1b2c3d4')
    await open('project','island-0')
    for(const section of ['queue','working','waiting','merged','models']) {
      assert.deepEqual((await open('project','island-0','--section',section)).view.projectWindow,{screen:'project',project:'island-0',section})
      assert.equal(f.scrolledSection(),section==='working'?'project-at-work':`project-${section}`)
    }
    const inspect=async (section:string)=>(await open('project','island-0','--section',section,'--inspect')).view.projectWindow.offers
    const follow=(section:string,offer:{ref:string;row:string;target:string})=>open('project','island-0','--section',section,'--follow',offer.ref,'--row',offer.row,'--target',offer.target)
    const offers=await inspect('waiting')
    assert.deepEqual(offers.map(({row,target}: {row:string;target:string})=>({row,target})),[{row:'island-0:one',target:'change:island-0:one'},{row:'island-0:two',target:'change:island-0:two'}])
    await assert.rejects(follow('waiting',{...offers[1],target:offers[0].target}))
    const followed=await follow('waiting',offers[1]);assert.deepEqual(followed.view.projectWindow.handoff,offers[1]);assert.equal(followed.view.focus,'screen');assert.equal((f.focused() as HTMLElement).dataset.projectHandoffRow,'island-0:two');assert.equal(f.danger(),0)
    await assert.rejects(follow('waiting',offers[1]))
    const replaced=await inspect('waiting');f.replaceReview();await assert.rejects(follow('waiting',replaced[1]))
    const sameNode=await inspect('waiting');hostStore.setState({work:{...f.work}});await assert.rejects(follow('waiting',sameNode[0]));hostStore.setState({work:f.work})
    const oldRevision=await inspect('waiting');await open('world');await open('project','island-0');await assert.rejects(follow('waiting',oldRevision[0]))
    const merges=await inspect('merged');assert.equal(merges.length,1);assert.deepEqual((await follow('merged',merges[0])).view.projectWindow.handoff,merges[0]);assert.equal((f.focused() as HTMLElement).dataset.projectHandoffRow,'merged-one');assert.equal(f.danger(),0)
    const prs=await inspect('readiness');assert.equal(prs.length,1)
    assert.deepEqual((await follow('readiness',prs[0])).view.projectWindow.handoff,prs[0]);assert.equal((f.focused() as HTMLElement).dataset.projectHandoffTarget,'https://github.com/org/repo/pull/123');assert.equal(f.danger(),0)
    const agent=await open('agent',f.run.id);assert.equal(agent.view.selection,f.run.id);assert.equal(useView.getState().openAgent,f.run.id)
    alter=view=>({...view,goalWindow:{screen:'project',project:'island-0',goal:'0aa0bb',planner:'bbccddaa'}})
    await assert.rejects(open('project','island-0','--goal','0aa0bb','--planner'))
    alter=view=>view
    await assert.rejects(open('project','island-0','--goal','bbbbbb','--planner'))
    assert.deepEqual((await open('world','--island','island-0','--worker',f.run.id,'--started-at',when)).view.projectWindow,{screen:'world',island:'island-0',worker:f.run.id,startedAt:when})
    f.replace();await assert.rejects(open('world','--island','island-0','--worker',f.run.id,'--started-at',when))
    alter=view=>({...view,projectWindow:{screen:'world',island:'island-1'}})
    await assert.rejects(open('world','--island','island-0'))
    assert.equal(hostStore.getState().work,f.work);assert.equal(f.work.enabled,false);assert.equal(f.work.agents,0);assert.equal(f.danger(),0)
  } finally {globalThis.fetch=oldFetch;server.close();f.close();rmSync(home,{recursive:true,force:true});if(!previousLocation)Reflect.deleteProperty(globalThis,'location')}
})
