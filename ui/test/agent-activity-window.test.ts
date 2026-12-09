import { test, expect } from 'bun:test'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { isUiDriveAction, isUiDriveView } from '#shared/protocol/ui-drive.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'

const id='deadbeef', owner=`durable:${id}`, agent=`hobkin:${id}`, run=`${agent}:1`, child=`teams:${run}/call:one`
test('exact mounted step, child navigator, and turn file-card controls attest only requested native selection', async()=>{
  const prior=Object.getOwnPropertyDescriptor(globalThis,'location')
  if(!prior)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  const {agentActivityLanding}=await import('../src/app/agent-activity-window.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  const {useNavigator}=await import('../src/features/teams/use-activity.ts')
  const beforeHost=hostStore.getState(), beforeNav=useNavigator.getState()
  const route=`agent:${agent}`, durable={id,title:'Twin',state:'waiting',turns:1,run:null,createdAt:'2026-01-01T00:00:00Z'}
  const snapshot={connection:'connected',hobkins:[durable],runs:[],jobActivity:{[run]:[{id:'entry:one',kind:'tool'},{id:'entry:two',kind:'tool'}]},teamsAgents:{[run]:[{key:'call:one',name:'Twin',lifecycle:'life-one',state:'running'}]}} as unknown as WireSnapshot
  let expanded=false,focused=0,scrolled=0
  let activeNode:unknown=null
  const answer={getAttribute:(key:string)=>key==='data-agent-answer-run'?run:'1'}
  const strip={getAttribute:()=>agent}
  const row={dataset:{stepRun:run,stepEntries:'entry:one\nentry:two'},scrollIntoView:()=>{scrolled++},focus:()=>{focused++;activeNode=row}}
  const card={scrollIntoView:()=>{scrolled++},getAttribute:()=>String(expanded),click:()=>{expanded=!expanded},closest:()=>answer}
  const childRow={dataset:{agentNavigatorRow:child},closest:()=>strip}
  const popup={dataset:{agentNavigatorOwner:agent,agentNavigatorChild:child}}
  let duplicates=false
  const active={dataset:{activeCanvasScreen:route},querySelectorAll:(selector:string)=>selector.includes('agent-navigator-row')?[childRow]:selector.includes('agent-answer-turn')?[card]:selector.includes('step-key')?(duplicates?[row,{...row}]:[row]):[]}
  const page={querySelector:()=>active,querySelectorAll:()=>[popup],get activeElement(){return activeNode}} as unknown as Document
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node
  const obs:UiDriveObservation={screen:'agent',routeKey:route,owner:{},visible:true,focus:null,overlay:null,overlayStack:[],selection:`agent:${agent}`,controls:[]}
  try{
    hostStore.setState({home:'fixture',link:'open',snapshotReady:true,owner:{state:'live',limits:{images:4,imageBytes:1024}},snapshot})
    useNavigator.setState({rows:{[agent]:[child]},open:null})
    const step=agentActivityLanding(page,drawn,owner,{kind:'step',id:'entry:two'})
    expect(step?.(obs)).toBe(true);expect(focused).toBe(1);expect(scrolled).toBe(1)
    expect(agentActivityLanding(page,drawn,owner,{kind:'step',id:'missing'})).toBeUndefined()
    duplicates=true;expect(agentActivityLanding(page,drawn,owner,{kind:'step',id:'entry:one'})?.(obs)).toBe(false);expect(focused).toBe(1);duplicates=false
    expect(agentActivityLanding(page,drawn,owner,{kind:'files-open',id:'1'})?.(obs)).toBe(true);expect(expanded).toBe(true)
    expect(agentActivityLanding(page,drawn,owner,{kind:'files-fold',id:'1'})?.(obs)).toBe(true);expect(expanded).toBe(false)
    expect(agentActivityLanding(page,drawn,owner,{kind:'files-open',id:'2'})?.(obs)).toBe(false)
    const select=agentActivityLanding(page,drawn,owner,{kind:'child',id:child})
    // The native navigator opens exactly this row; the receipt is withheld until its independently visible popup.
    expect(select?.(obs)).toBe(false);expect(useNavigator.getState().open?.at).toBe(child)
    expect(select?.({...obs,overlay:'dialog',overlayStack:['popover']})).toBe(true)
    expect(select?.({...obs,overlay:'dialog',overlayStack:['popover','dialog']})).toBe(false)
    hostStore.setState({link:'lost'});expect(select?.({...obs,overlay:'dialog',overlayStack:['popover']})).toBe(false)
  } finally {hostStore.setState(beforeHost,true);useNavigator.setState(beforeNav,true);if(!prior)Reflect.deleteProperty(globalThis,'location')}
})

test('agent selection receipt is narrow, observed and never leaks covered controls',async()=>{
  let clock=0,stage=0
  const base:UiDriveObservation={screen:'agent',routeKey:'agent',visible:true,owner:{},overlay:null,overlayStack:[],selection:'agent',focus:null,controls:[]}
  const drive=createUiDrive({observe:()=>stage?{...base,overlay:'dialog',overlayStack:['popover'],owner:null}:base,currentScreen:()=> 'agent',currentRoute:()=> 'agent',subscribeView:()=>()=>{},navigate:()=>{},now:()=>clock,wait:async()=>{clock+=40;stage=1},shell:()=>observed=>observed.overlay==='dialog'})
  const action={kind:'shell',op:'open-target',target:'agent',id:owner,detail:{kind:'child',id:child}} as const
  expect(isUiDriveAction(action)).toBe(true)
  const receipt=await drive.run(action);expect(receipt).toMatchObject({ok:true,view:{screen:'agent',overlay:'dialog',selection:null,agentDetail:{owner,kind:'child',id:child}}})
  if(receipt.ok){expect(isUiDriveView(receipt.view)).toBe(true);expect(receipt.view.controls).toBeUndefined()}
  expect(await drive.run({kind:'read'})).toMatchObject({ok:true,view:{overlay:'dialog',controls:[]}})
})
