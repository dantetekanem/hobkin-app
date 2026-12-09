import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRoutineOutcomeSlot, routineOutcomeSlot } from '../src/app/routine-outcome.ts'
import { createUiDrive } from '../src/app/ui-drive.ts'
import { matchesRoutineOutcome, parseRoutineOutcomeArgs } from 'hobkin/src/cli/routine-outcome-contract.mjs'
import { matchesRoutineWindowReceipt, parseRoutineWindowArgs } from 'hobkin/src/cli/routine-window-contract.mjs'
import type { RoutineOutcomeAction } from 'hobkin/src/cli/routine-outcome-contract.mjs'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { mountedRoutineWindow } from '../src/app/routine-window.ts'
import { mountedRoutineDefinitionWindow } from '../src/app/routine-definition-window.ts'
import { useRoutines, routinesHost } from '../src/features/routines/store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { initialHostState } from '../src/lib/host/state.ts'

const id='fixture', op='run' as const
const first='00000000-0000-4000-8000-000000000001', second='00000000-0000-4000-8000-000000000002'
const args=(handoff=first)=>parseRoutineOutcomeArgs(['outcome','run',id,handoff,'--json']).action
const runId='once:'+'a'.repeat(64)

test('inert exact-control evidence is one-shot, expiring and not inferred from other runs',()=>{
  let tick=0, live=true, next=first
  const slot=createRoutineOutcomeSlot(()=>tick,()=>next), control={}
  assert.equal(slot.read(args()).status,'unobserved')
  slot.issue({id,op},control,()=>live)
  assert.equal(slot.bind(first,'seat'),true)
  assert.equal(slot.read(args(),control,'other-seat').status,'unobserved')
  const read=()=>slot.read(args(),control,'seat')
  assert.equal(slot.begin({id,op},{}),undefined)
  assert.equal(slot.begin({id:'elsewhere',op},control),undefined)
  assert.equal(read().status,'unobserved')
  const finish=slot.begin({id,op},control)!
  assert.equal(read().status,'pending')
  assert.equal(slot.begin({id,op},control),undefined)
  finish({status:'run-returned',runId})
  assert.deepEqual(read(),{id,op,handoff:first,status:'run-returned',runId})
  finish({status:'refused'})
  assert.equal(read().status,'run-returned')
  tick=120_000
  assert.equal(read().status,'unobserved')
  next=second;slot.issue({id,op},control,()=>live)
  const refusal=slot.begin({id,op},control)!
  finish({status:'run-returned',runId})
  assert.equal(slot.read(args(second)).status,'pending')
  refusal({status:'refused'})
  assert.equal(slot.read(args(second)).status,'refused')
  live=false;slot.invalidate();live=true
  assert.equal(slot.read(args(second)).status,'unobserved')
  slot.issue({id,op},control,()=>live);assert.equal(slot.bind(second,'seat'),true)
  slot.observeSeat('seat',{},true)
  assert.equal(slot.begin({id,op},control),undefined)
})

test('outcome reads never acquire controls, change navigation or expose arbitrary response text',async()=>{
  const drive=createUiDrive({observe:()=>({screen:'routines',routeKey:'routines',owner:{},visible:true,focus:null,overlay:null,selection:null,controls:[]}),currentScreen:()=> 'routines',currentRoute:()=> 'routines',subscribeView:()=>()=>{},navigate:()=>assert.fail('read must not navigate'),wait:async()=>assert.fail('read must not wait'),openRoutineWindow:()=>assert.fail('read must not issue a handoff')})
  const result=await drive.run(args())
  assert.equal(result.ok,true)
  if(result.ok) assert.equal(result.view.routineOutcome?.status,'unobserved')
  drive.dispose()
  assert.equal(matchesRoutineOutcome(args(),{id,op,handoff:first,status:'refused',message:'secret'}),false)
  assert.equal(matchesRoutineOutcome(args(),{id,op,handoff:first,status:'run-returned',runId:'unknown'}),false)
  assert.throws(()=>parseRoutineOutcomeArgs(['outcome','run',id,'no']))
})

test('window seat owns its issued observation, never another seat or stale owner',async()=>{
  const control={}, owner={}
  let observed:UiDriveObservation={screen:'routines',routeKey:'routines',owner,visible:true,focus:null,overlay:null,selection:'routines:fixture',controls:[]}
  const port={observe:()=>observed,currentScreen:()=> 'routines',currentRoute:()=> 'routines',subscribeView:()=>()=>{},navigate:()=>assert.fail('read must not navigate'),wait:async()=>assert.fail('read must not wait')}
  const issuer=createUiDrive({...port,openRoutineWindow:(action)=>()=>{
    assert.equal(action.op,'run'); assert.equal(action.id,id)
    const handoff=routineOutcomeSlot.issue({id,op},control,()=>true,owner)
    return {id,op,status:'requires your click',enabled:true,occurrences:[],handoff}
  }})
  const other=createUiDrive(port)
  const handoff=await issuer.run({kind:'routine-window',id,op})
  assert.equal(handoff.ok,true)
  if(!handoff.ok || handoff.view.routineWindow?.op!=='run' || !handoff.view.routineWindow.handoff) assert.fail('issued handoff required')
  const action=args(handoff.view.routineWindow.handoff)
  // Directly model an inert result sink; no fabricated trusted DOM/OS event or command invocation.
  const sink=routineOutcomeSlot.begin({id,op},control)!
  sink({status:'run-returned',runId})
  const own=await issuer.run(action), wrong=await other.run(action)
  assert.equal(own.ok&&own.view.routineOutcome?.status,'run-returned')
  assert.equal(wrong.ok&&wrong.view.routineOutcome?.status,'unobserved')
  observed={...observed,owner:{}}
  const stale=await issuer.run(action)
  assert.equal(stale.ok&&stale.view.routineOutcome?.status,'unobserved')
  issuer.dispose(); other.dispose()
})

test('delete distinguishes pending and native acknowledgement; unsupported switch cannot claim persistence',()=>{
  const slot=createRoutineOutcomeSlot(()=>0,()=>first), control={}
  const action:RoutineOutcomeAction={kind:'routine-outcome',id,op:'confirm',handoff:first}
  slot.issue(action,control,()=>true)
  const done=slot.begin(action,control)!
  assert.equal(slot.read(action).status,'pending')
  done({status:'deleted'})
  assert.equal(slot.read(action).status,'deleted')
  const switchAction:RoutineOutcomeAction={...action,op:'enable'}
  assert.equal(matchesRoutineOutcome(switchAction,{id,op:'enable',handoff:first,status:'persisted'}),false)
  assert.equal(matchesRoutineOutcome(action,{id,op:'confirm',handoff:first,status:'deleted',runId}),false)
})

test('routine list grammar accepts only fixed view and qualified native disclosure refs',()=>{
  const read=parseRoutineWindowArgs(['view','--json']).action
  const switchView=parseRoutineWindowArgs(['view','week']).action
  const group=parseRoutineWindowArgs(['group','routine-group-daily','expand']).action
  const groups=[{ref:'routine-group-daily',group:'daily',expanded:true}]
  assert.deepEqual(read,{kind:'routine-window',op:'view',id:null})
  assert.deepEqual(switchView,{kind:'routine-window',op:'view',id:'week'})
  assert.equal(matchesRoutineWindowReceipt(read,{id:null,op:'view',status:'read-only',view:'all',groups}),true)
  assert.equal(matchesRoutineWindowReceipt(switchView,{id:'week',op:'view',status:'read-only',view:'all',groups}),false)
  assert.equal(matchesRoutineWindowReceipt(group,{id:'routine-group-daily',op:'group-expand',status:'read-only',view:'all',groups}),true)
  assert.equal(matchesRoutineWindowReceipt(group,{id:'routine-group-daily',op:'group-expand',status:'read-only',view:'all',groups:[{...groups[0],expanded:false}]}),false)
  assert.throws(()=>parseRoutineWindowArgs(['group','daily','expand']))
  assert.throws(()=>parseRoutineWindowArgs(['view','unexpected']))
  assert.throws(()=>parseRoutineWindowArgs(['group-expand','routine-group-daily']))
})

test('native store adapters project only their own exact inert command response',async t=>{
  const routine={id,title:'Fixture',enabled:false,cadence:'daily',at:'12:00',timezone:'UTC',effort:'medium',harness:'pi',model:null,cwd:'/fixture',path:'/fixture/routines/daily/fixture.md',prompt:'Fixture only',context:[],expectedDefinition:'a'.repeat(64)}
  const previousRun=routinesHost.run, previousTemplates=routinesHost.templates
  let calls=0
  routinesHost.templates=(async()=>({templates:[]})) as never
  const deferred=<T>()=>{ let resolve!:(value:T)=>void; const promise=new Promise<T>(done=>{resolve=done}); return {promise,resolve} }
  const run=deferred<{run:string;definition:string;admission:'running'}>(), deletion=deferred<{id:string;deleted:true}>()
  routinesHost.run=((name:string,payload:unknown)=>{
    calls++
    if(name==='routine.run'){ assert.deepEqual(payload,{id}); return run.promise }
    if(name==='routine.delete'){ assert.deepEqual(payload,{id,expectedDefinition:routine.expectedDefinition}); return deletion.promise }
    return assert.fail('unexpected fixture command')
  }) as never
  hostStore.setState({...initialHostState,home:'/fixture',link:'open',owner:{state:'live',limits:{images:4,imageBytes:1000000}},snapshotReady:true,snapshot:{connection:'connected',schedules:[routine]}},true)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[routine]}}))
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[routine]}}))
  useRoutines.getState().open(id,'fixture')
  t.after(()=>{useRoutines.getState().close();hostStore.setState(initialHostState,true);routinesHost.run=previousRun;routinesHost.templates=previousTemplates})
  const page={activeElement:null as unknown,hasFocus:()=>true}
  const node=(dataset:Record<string,string>)=>({dataset,isConnected:true,tabIndex:0,ownerDocument:page,matches:()=>false,closest:(selector:string)=>selector==='[data-routine-delete-id]'?{getAttribute:()=>id}:null,focus(){page.activeElement=this},click(){assert.fail('handoff must only focus')}})
  const runButton=node({routineDriveControl:'run'}), deleteButton=node({})
  const detail={dataset:{routineDriveDetail:id},querySelectorAll:(selector:string)=>selector==='[data-routine-drive-control]'?[runButton]:[]}
  const owner={contains:(value:unknown)=>value===runButton||value===deleteButton,querySelectorAll:(selector:string)=>selector==='[data-routine-drive-detail]'?[detail]:selector==='[data-routine-definition="confirm"]'?[deleteButton]:[]}
  const view=():UiDriveObservation=>({screen:'routines',routeKey:'routines',owner,visible:true,focus:null,overlay:null,selection:useRoutines.getState().openId?`routines:${id}`:null,controls:[]})
  const drive=createUiDrive({observe:view,currentScreen:()=> 'routines',currentRoute:()=> 'routines',subscribeView:()=>()=>{},navigate:()=>assert.fail('read must not navigate'),wait:async()=>{},openRoutineWindow:mountedRoutineWindow((node):node is HTMLElement=>!!node,()=>true),openRoutineDefinition:mountedRoutineDefinitionWindow((node):node is HTMLElement=>!!node)})
  t.after(()=>drive.dispose())
  const focused=await drive.run({kind:'routine-window',op:'run',id})
  if(!focused.ok || focused.view.routineWindow?.op!=='run'||!focused.view.routineWindow.handoff) assert.fail('Run receipt required')
  assert.equal(calls,0)
  const readRun=args(focused.view.routineWindow.handoff)
  const running=useRoutines.getState().runNow(id,routineOutcomeSlot.begin({id,op:'run'},runButton))
  const pending=await drive.run(readRun)
  assert.equal(pending.ok&&pending.view.routineOutcome?.status,'pending')
  run.resolve({run:runId,definition:routine.expectedDefinition,admission:'running'}); await running
  const returned=await drive.run(readRun)
  assert.equal(returned.ok&&returned.view.routineOutcome?.status,'run-returned')
  useRoutines.getState().askDelete(id)
  const confirmation=await drive.run({kind:'routine-definition',op:'confirm',id})
  if(!confirmation.ok||!confirmation.view.routineDefinition?.handoff) assert.fail('Confirm receipt required')
  assert.equal(calls,1)
  const readDelete:RoutineOutcomeAction={kind:'routine-outcome',op:'confirm',id,handoff:confirmation.view.routineDefinition.handoff}
  const deleting=useRoutines.getState().confirmDelete(routineOutcomeSlot.begin({id,op:'confirm'},deleteButton))
  const waiting=await drive.run(readDelete)
  assert.equal(waiting.ok&&waiting.view.routineOutcome?.status,'pending')
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[]}}))
  deletion.resolve({id,deleted:true});await deleting
  const deleted=await drive.run(readDelete)
  assert.equal(deleted.ok&&deleted.view.routineOutcome?.status,'deleted')
  assert.equal(calls,2)
  // A recreated definition is another selection lifetime, even if it repeats the old digest.
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[routine]}}))
  const stale=await drive.run(readDelete)
  assert.equal(stale.ok&&stale.view.routineOutcome?.status,'unobserved')
})


test('switch receipts accept only canonical versioned response, not old-host or later row', async t => {
  const routine={id,title:'Fixture',enabled:false,cadence:'daily',at:'12:00',timezone:'UTC',effort:'medium',harness:'pi',model:null,cwd:'/fixture',path:'/fixture/routines/daily/fixture.md',prompt:'Fixture only',context:[],expectedDefinition:'a'.repeat(64)}
  const definition='b'.repeat(64)
  const previousRun=routinesHost.run, previousTemplates=routinesHost.templates
  routinesHost.templates=(async()=>({templates:[]})) as never
  hostStore.setState({...initialHostState,home:'/fixture',link:'open',owner:{state:'live',limits:{images:4,imageBytes:1000000}},snapshotReady:true,snapshot:{connection:'connected',schedules:[routine]}},true)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[routine]}}))
  useRoutines.getState().open(id,'fixture')
  t.after(()=>{useRoutines.getState().close();hostStore.setState(initialHostState,true);routinesHost.run=previousRun;routinesHost.templates=previousTemplates})
  const page={activeElement:null as unknown,hasFocus:()=>true}
  const control={dataset:{routineDriveControl:'switch'},isConnected:true,tabIndex:0,ownerDocument:page,matches:()=>false,getAttribute:()=>String(routine.enabled),focus(){page.activeElement=this},click(){assert.fail('must never click')}}
  const detail={dataset:{routineDriveDetail:id},querySelectorAll:(selector:string)=>selector==='[data-routine-drive-control]'?[control]:[]}
  const owner={contains:(node:unknown)=>node===control,querySelectorAll:(selector:string)=>selector==='[data-routine-drive-detail]'?[detail]:[]}
  const view=():UiDriveObservation=>({screen:'routines',routeKey:'routines',owner,visible:true,focus:null,overlay:null,selection:`routines:${id}`,controls:[]})
  const drive=createUiDrive({observe:view,currentScreen:()=> 'routines',currentRoute:()=> 'routines',subscribeView:()=>()=>{},navigate:()=>assert.fail('must never navigate'),wait:async()=>{},openRoutineWindow:mountedRoutineWindow((node):node is HTMLElement=>!!node,()=>true)})
  t.after(()=>drive.dispose())
  let actual:unknown, calls=0
  routinesHost.run=(async (name:string,payload:unknown)=>{assert.equal(name,'routine.enable');assert.deepEqual(payload,{id,enabled:true});calls++;return actual}) as never
  const press=async (response:unknown)=>{
    actual=response
    const focused=await drive.run({kind:'routine-window',op:'enable',id})
    if(!focused.ok || focused.view.routineWindow?.op!=='enable' || !focused.view.routineWindow.handoff) assert.fail('Switch handoff required')
    const action:RoutineOutcomeAction={kind:'routine-outcome',id,op:'enable',handoff:focused.view.routineWindow.handoff}
    await useRoutines.getState().setEnabled(id,true,routineOutcomeSlot.begin(action,control))
    const result=await drive.run(action)
    if(!result.ok || !result.view.routineOutcome) assert.fail('Outcome required')
    return result.view.routineOutcome
  }
  assert.equal((await press({ok:true})).status,'unobserved')
  assert.equal((await press({ok:true,previousDefinition:'c'.repeat(64),definition,enabled:true})).status,'unobserved')
  const saved=await press({ok:true,previousDefinition:routine.expectedDefinition,definition,enabled:true})
  const read:RoutineOutcomeAction={kind:'routine-outcome',id,op:'enable',handoff:saved.handoff}
  assert.deepEqual(saved,{id,op:'enable',handoff:saved.handoff,status:'switch-saved',enabled:true,definition})
  assert.equal(calls,3)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[{...routine,enabled:true,expectedDefinition:definition}]}}))
  assert.equal((await drive.run(read)).ok,true)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[{...routine,enabled:true,expectedDefinition:'d'.repeat(64)}]}}))
  const stale=await drive.run(read)
  assert.equal(stale.ok&&stale.view.routineOutcome?.status,'unobserved')
  assert.equal(calls,3)
})
