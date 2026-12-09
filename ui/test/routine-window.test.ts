import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountedRoutineWindow } from '../src/app/routine-window.ts'
import { useRoutines, routinesHost } from '../src/features/routines/store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { createElement } from 'react'
import { matchesRoutineWindowReceipt } from 'hobkin/src/cli/routine-window-contract.mjs'
import type { RoutineEntityWindowAction, RoutineListWindowAction, RoutineWindowReceipt } from 'hobkin/src/cli/routine-window-contract.mjs'
import { factsOf } from '../src/features/routines/rules.ts'
import type { Routine, RoutinesData } from '../src/features/routines/types.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

test('mounted routine handoff focuses an exact visible control without executing or toggling; inspect only mounted occurrences',t=>{
  const routine={id:'fixture',title:'Fixture',enabled:false,cadence:'daily',at:'12:00',timezone:'UTC',effort:'medium',harness:'pi',model:null,cwd:'/fixture',path:'/fixture/routines/daily/fixture.md',prompt:'Fixture only',context:[],expectedDefinition:'a'.repeat(64)}
  const prevRun=routinesHost.run,prevTemplates=routinesHost.templates
  routinesHost.run=(async()=>assert.fail('must not execute native commands')) as never
  routinesHost.templates=(async()=>({templates:[]})) as never
  hostStore.setState({...initialHostState,home:'/fixture',link:'open',owner:{state:'live',limits:{images:4,imageBytes:1000000}},snapshotReady:true,snapshot:{connection:'connected',schedules:[routine]}},true)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[routine]}}))
  useRoutines.getState().open(routine.id,'fixture')
  t.after(()=>{useRoutines.getState().close();hostStore.setState(initialHostState,true);routinesHost.run=prevRun;routinesHost.templates=prevTemplates})
  const page={activeElement:null as unknown,hasFocus:()=>true}
  let hidden=false, reachable=true, ambiguous=false, busy=false
  const control=(name:string)=>({dataset:{routineDriveControl:name},tabIndex:0,ownerDocument:page,matches:()=>busy,getAttribute:()=>String(routine.enabled),focus(){page.activeElement=this},click(){assert.fail('must never click a routine control')}})
  const run=control('run'),toggle=control('switch'),occurrence={dataset:{routineDriveOccurrence:'2026-07-01T12:00:00.000Z'}}
  const detail={dataset:{routineDriveDetail:'fixture'},querySelectorAll:(sel:string)=>sel==='[data-routine-drive-control]'?[run,toggle,...(ambiguous?[toggle]:[])]:[occurrence]}
  const owner={querySelectorAll:()=>[detail]};const before:UiDriveObservation={screen:'routines',routeKey:'routines',owner,visible:true,focus:null,overlay:null,selection:'routines:fixture',controls:[]}
  const open=mountedRoutineWindow((node):node is HTMLElement=>!!node&&(!hidden||node!==toggle as unknown)&&(node!==null),()=>reachable)
  const act=(op:RoutineEntityWindowAction['op'])=>open({kind:'routine-window',op,id:'fixture'},before,()=>true)!(before)
  assert.deepEqual(act('inspect'),{id:'fixture',op:'inspect',status:'read-only',enabled:false,occurrences:['2026-07-01T12:00:00.000Z']});assert.equal(page.activeElement,null)
  assert.equal((act('enable') as {status:string}).status,'requires your click');assert.equal(page.activeElement,toggle)
  assert.equal((act('run') as {status:string}).status,'requires your click');assert.equal(page.activeElement,run)
  assert.equal(act('disable'),'unavailable');assert.equal(routine.enabled,false)
  hidden=true;assert.equal(act('enable'),'unavailable');hidden=false
  reachable=false;assert.equal(act('enable'),'unavailable');reachable=true
  ambiguous=true;assert.equal(act('enable'),'unavailable');ambiguous=false
  busy=true;assert.equal(act('enable'),'unavailable');busy=false
  const pending=open({kind:'routine-window',op:'run',id:'fixture'},before,()=>true)!
  assert.equal(pending({...before,owner:{}}),'unavailable')
  assert.equal(pending({...before,overlay:'dialog'}),'unavailable')
})


test('typed UI driver refuses route, stale owner, covered and forged handoff receipts', async()=>{
  let calls=0, observation:UiDriveObservation={screen:'routines',routeKey:'routines',owner:{},visible:true,focus:null,overlay:null,selection:'routines:fixture',controls:[]}, invalid=false, replace=false
  const drive=createUiDrive({observe:()=>observation,currentScreen:()=>observation.screen,currentRoute:()=>observation.routeKey!,navigate:()=>assert.fail('must not navigate or invoke generic commands'),subscribeView:()=>()=>{},wait:async()=>{},openRoutineWindow:(action,before,mayAct)=>next=>{
    assert.equal(action.op,'enable'); assert.equal(before.owner,next.owner); assert.equal(mayAct(),true); calls++
    if(replace) observation={...observation,owner:{}}
    return {id:invalid?'other':action.id,op:'enable',status:'requires your click',enabled:false,occurrences:[]}
  }})
  const action={kind:'routine-window',op:'enable',id:'fixture'} as const
  assert.equal((await drive.run(action)).ok,true)
  invalid=true;assert.equal((await drive.run(action)).ok,false);invalid=false
  observation={...observation,overlay:'dialog'};assert.equal((await drive.run(action)).ok,false);assert.equal(calls,2)
  observation={...observation,overlay:null};replace=true;assert.equal((await drive.run(action)).ok,false)
  drive.dispose()
})

test('fixed native regions and unique grouped/timeline/sky targets can be focused without a click', t=>{
  const routine={id:'fixture',title:'Fixture',enabled:false,cadence:'daily',at:'12:00',timezone:'UTC',effort:'medium',harness:'pi',model:null,cwd:'/fixture',path:'/fixture/routines/daily/fixture.md',prompt:'Fixture only',context:[],expectedDefinition:'b'.repeat(64)}
  const reports=[{id:'other-report',scheduleId:'other'},{id:'fixture-report',scheduleId:'fixture'}]
  const prevRun=routinesHost.run,prevTemplates=routinesHost.templates
  routinesHost.run=(async()=>assert.fail('must not execute native commands')) as never
  routinesHost.templates=(async()=>({templates:[]})) as never
  hostStore.setState({...initialHostState,home:'/fixture',link:'open',owner:{state:'live',limits:{images:4,imageBytes:1000000}},snapshotReady:true,snapshot:{connection:'connected',schedules:[routine],reports}},true)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[routine]}}))
  useRoutines.getState().open('fixture','fixture')
  const originalView=useRoutines.getState().view
  t.after(()=>{useRoutines.getState().close();useRoutines.getState().setView(originalView);hostStore.setState(initialHostState,true);routinesHost.run=prevRun;routinesHost.templates=prevTemplates})
  const page={activeElement:null as unknown,hasFocus:()=>true}
  const node=(dataset:Record<string,string>)=>({dataset,tabIndex:0,ownerDocument:page,matches:()=>false,focus(){page.activeElement=this},scrollIntoView(){},click(){assert.fail('must not click anything')}})
  const names=['schedule','prompt','history','latest-report','scratch-memory','warm-memory','compiled-memory'] as const
  const regions=names.map(name=>node({routineDriveRegion:name,...(name==='latest-report'?{routineDriveReport:'fixture-report'}:{})}))
  const detail={dataset:{routineDriveDetail:'fixture',routineDriveLoaded:'true'},querySelectorAll:(sel:string)=>sel==='[data-routine-drive-region]'?regions:[]}
  const row=node({routineDriveTarget:'row',routineDriveId:'fixture'}), other=node({routineDriveTarget:'row',routineDriveId:'fixture-other'}), timeline=node({routineDriveTarget:'timeline',routineDriveId:'fixture'}),sky=node({routineDriveTarget:'sky',routineDriveId:'fixture'})
  const targets=[row,other,timeline,sky]
  const owner={querySelectorAll:(sel:string)=>sel==='[data-routine-drive-target]'?targets:[detail]}
  let before:UiDriveObservation={screen:'routines',routeKey:'routines',owner,visible:true,focus:null,overlay:null,selection:'routines:fixture',controls:[]}
  const mounted=mountedRoutineWindow((v):v is HTMLElement=>!!v,()=>true)
  const act=(op:RoutineEntityWindowAction['op'],id='fixture')=>mounted({kind:'routine-window',op,id},before,()=>true)?.(before)
  for (const [i,name] of names.entries()) {
    const receipt=act(name)
    assert.deepEqual(receipt,{id:'fixture',op:name,status:'read-only',enabled:false,occurrences:[],...(name==='latest-report'?{reportId:'fixture-report'}:{})})
    assert.equal(page.activeElement,regions[i])
  }
  const warm=regions.splice(5,1)[0]!;assert.equal(act('warm-memory'),'unavailable');regions.splice(5,0,warm)
  regions[3]!.dataset.routineDriveReport='other-report'
  assert.equal(act('latest-report'),'unavailable')
  regions[3]!.dataset.routineDriveReport='fixture-report'
  useRoutines.getState().close()
  before={...before,selection:null}
  useRoutines.getState().setView('all')
  assert.equal((act('row') as {status:string}).status,'read-only');assert.equal(page.activeElement,row)
  assert.equal(act('row','fixture-other'),undefined)
  assert.equal(act('timeline'),undefined)
  assert.equal((act('sky') as {status:string}).status,'read-only');assert.equal(page.activeElement,sky)
  targets.push(node({routineDriveTarget:'sky',routineDriveId:'fixture'}));assert.equal(act('sky'),'unavailable')
  useRoutines.getState().setView('week')
  assert.equal((act('timeline') as {status:string}).status,'read-only');assert.equal(page.activeElement,timeline)
  assert.equal(act('row'),undefined)
  const pending=mounted({kind:'routine-window',op:'timeline',id:'fixture'},before,()=>true)!
  useRoutines.getState().setView('all');assert.equal(pending(before),'unavailable')
})

test('native list view and group actions switch and disclose only their exact mounted controls', async (t) => {
  const previous = useRoutines.getState()
  const day: Routine = {id:'daily-fixture',title:'Daily fixture',enabled:true,cadence:'daily',at:'09:00',timezone:'UTC',effort:'medium',harness:'pi',model:null,cwd:'/fixture',path:'/fixture/routines/daily/daily-fixture.md',prompt:'Fixture only',context:[],expectedDefinition:'c'.repeat(64)}
  const week: Routine = {id:'weekly-fixture',title:'Weekly fixture',enabled:true,cadence:'weekly',weekday:1,at:'10:00',timezone:'UTC',effort:'medium',harness:'pi',model:null,cwd:'/fixture',path:'/fixture/routines/weekly/weekly-fixture.md',prompt:'Fixture only',context:[],expectedDefinition:'d'.repeat(64)}
  const data: RoutinesData = {routines:[day,week],errors:[],logs:{},memory:{},reports:{},running:{},changedAt:{},templates:[]}
  const prevRun = routinesHost.run, prevTemplates = routinesHost.templates
  routinesHost.run = (async () => assert.fail('view and group controls must not run a routine')) as never
  routinesHost.templates = (async () => ({templates:[]})) as never
  hostStore.setState({...initialHostState,home:'/fixture',link:'open',owner:{state:'live',limits:{images:4,imageBytes:1000000}},snapshotReady:true,snapshot:{connection:'connected',schedules:[day,week]}},true)
  hostStore.setState(({snapshot}) => ({snapshot:{...snapshot,schedules:[day,week]}}))
  useRoutines.setState({data,sample:null,view:'all',groups:{daily:false,weekly:false},openId:null})
  let unmount: (() => Promise<void>) | undefined
  t.after(async () => {
    await unmount?.()
    useRoutines.setState(previous,true)
    hostStore.setState(initialHostState,true)
    routinesHost.run=prevRun
    routinesHost.templates=prevTemplates
  })

  readViews({
    'motion/react': {AnimatePresence:passing,motion:stillMotion},
    'lucide-react': {ChevronRight:()=>null,FileText:()=>null,Play:()=>null},
    'components/ui/button.tsx': {Button:({children,...props}:{children?:unknown;[key:string]:unknown})=>createElement('button',props,children as never)},
    'components/ui/switch.tsx': {Switch:({checked,onCheckedChange:_onCheckedChange,...props}:{checked?:boolean;onCheckedChange?:unknown;[key:string]:unknown})=>createElement('span',{'aria-checked':String(checked),...props})},
    'components/Mark.tsx': {AgentHood:()=>null},
    'features/reports/store.ts': {useReports:(select:(state:{inbox:{reports:never[]}})=>unknown)=>select({inbox:{reports:[]}})},
  })

  const { AllRoutines } = await import('../src/features/routines/Lists.tsx')
  const { Choice } = await import('../src/features/routines/parts.tsx')
  const facts = factsOf(data,Date.parse('2026-07-01T12:00:00.000Z'))
  let viewClicks=0
  const onView=(value:string)=>{
    if(value==='all'||value==='week'){viewClicks++;useRoutines.getState().setView(value)}
  }
  function Fixture() {
    const view = useRoutines(state=>state.view)
    return createElement('div',null,
      createElement(Choice,{label:'Show',value:view,options:[{value:'all' as const,label:'All routines'},{value:'week' as const,label:'Next 7 days'}],onChoose:onView}),
      view==='all'?createElement(AllRoutines,{facts,marks:[],openId:null,now:Date.parse('2026-07-01T12:00:00.000Z'),zone:'UTC',walkable:true,pending:{},refused:{},onOpen:()=>{},onRun:()=>{},onEnable:()=>{},onLight:()=>{}}):null,
    )
  }
  const mounted = await mountView(()=>createElement(Fixture))
  unmount=()=>mounted.unmount()

  type TestNode = {nodeType:number;tagName:string;attributes:Record<string,string>;childNodes:TestNode[];parentNode:TestNode|null;ownerDocument:Record<string,unknown>;isConnected:boolean;disabled:boolean;dataset:Record<string,string>;tabIndex:number;getAttribute(name:string):string|null;matches(selector:string):boolean;querySelectorAll(selector:string):TestNode[];click():void}
  const root = mounted.container as unknown as TestNode
  const page = root.ownerDocument
  page.hasFocus = () => true
  page.activeElement = null
  const descendants = (node:TestNode):TestNode[] => node.childNodes.flatMap(child=>[child,...descendants(child)])
  const matched = (node:TestNode,selector:string):boolean => selector.split(',').some((part)=>{
    part=part.trim()
    if(part===':disabled')return node.disabled
    const tag=part.match(/^[A-Za-z][A-Za-z0-9-]*/)?.[0]
    if(tag&&node.tagName!==tag.toUpperCase())return false
    const attrs=[...part.matchAll(/\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/g)]
    return attrs.length>0&&attrs.every((match)=>{
      const value=node.attributes[match[1]!]
      const expected=match[2]??match[3]??match[4]?.trim()
      return value!==undefined&&(expected===undefined||value===expected)
    })
  })
  const enhance=(node:TestNode):void=>{
    node.getAttribute=(name)=>node.attributes[name]===undefined?null:String(node.attributes[name])
    Object.defineProperty(node,'tabIndex',{configurable:true,get:()=>Number(node.attributes.tabindex??-1)})
    node.matches=(selector)=>matched(node,selector)
    node.querySelectorAll=(selector)=>descendants(node).filter(child=>child.nodeType===1&&matched(child,selector))
    for(const child of node.childNodes)enhance(child)
  }
  enhance(root)
  const owner=root as unknown as HTMLElement
  const drawn=(node:Element|null|undefined):node is HTMLElement=>Boolean(node?.isConnected)
  const adapter=mountedRoutineWindow(drawn,()=>true)
  const before:UiDriveObservation={screen:'routines',routeKey:'routines',owner,visible:true,focus:null,overlay:null,selection:null,controls:[]}
  const act=async (action:RoutineListWindowAction,next=before):Promise<RoutineWindowReceipt|'pending'|'unavailable'>=>{
    const landing=adapter(action,before,()=>true)
    assert.ok(landing,'the live native list owner should accept the bounded operation')
    let result:ReturnType<typeof landing>='pending'
    await mounted.change(()=>{result=landing(next)})
    if(result==='pending'){
      enhance(root)
      await mounted.change(()=>{result=landing(before)})
    }
    return result
  }

  const switchAction={kind:'routine-window',op:'view',id:'week'} as const
  const switched=await act(switchAction)
  assert.deepEqual(switched,{id:'week',op:'view',status:'read-only',view:'week',groups:[]})
  assert.equal(matchesRoutineWindowReceipt(switchAction,switched),true)
  assert.equal(useRoutines.getState().view,'week','the actual All/Next seven days radio callback changed the mounted screen state')
  assert.equal(viewClicks,1)
  const alreadyWeek=await act({kind:'routine-window',op:'view',id:'week'})
  assert.deepEqual(alreadyWeek,switched)
  assert.equal(viewClicks,1,'already-selected view actions are idempotent and do not click again')
  const readAction={kind:'routine-window',op:'view',id:null} as const
  const read=await act(readAction)
  assert.deepEqual(read,{id:null,op:'view',status:'read-only',view:'week',groups:[]})
  assert.equal(matchesRoutineWindowReceipt(readAction,read),true)
  const back=await act({kind:'routine-window',op:'view',id:'all'})
  assert.equal((back as {view:string}).view,'all')
  assert.deepEqual((back as {groups:{ref:string;group:string;expanded:boolean}[]}).groups.map(({ref,group,expanded})=>({ref,group,expanded})),[
    {ref:'routine-group-daily',group:'daily',expanded:false},
    {ref:'routine-group-weekly',group:'weekly',expanded:false},
  ])

  const expand={kind:'routine-window',op:'group-expand',id:'routine-group-weekly'} as const
  const expanded=await act(expand)
  assert.equal(matchesRoutineWindowReceipt(expand,expanded),true)
  assert.equal((expanded as {groups:{ref:string;expanded:boolean}[]}).groups.find(({ref})=>ref===expand.id)?.expanded,true)
  assert.equal(useRoutines.getState().groups.weekly,true)
  assert.equal((await act(expand) as {groups:{ref:string;expanded:boolean}[]}).groups.find(({ref})=>ref===expand.id)?.expanded,true,'already-expanded group actions do not click again')
  assert.equal(useRoutines.getState().groups.daily,false,'the other same-styled header remains folded')
  const collapse={kind:'routine-window',op:'group-collapse',id:'routine-group-weekly'} as const
  const collapsed=await act(collapse)
  assert.equal((collapsed as {groups:{ref:string;expanded:boolean}[]}).groups.find(({ref})=>ref===collapse.id)?.expanded,false)
  assert.equal(useRoutines.getState().groups.weekly,false)
  assert.deepEqual(await act(collapse),collapsed,'already-collapsed group actions are idempotent')
  assert.equal(useRoutines.getState().groups.weekly,false)
  assert.equal(await act({kind:'routine-window',op:'group-expand',id:'routine-group-annual'} as const),'unavailable','an absent native group is refused')
  const covered=adapter({kind:'routine-window',op:'view',id:'week'},before,()=>true)!
  assert.equal(covered({...before,overlay:'dialog'}),'unavailable')
  assert.equal(useRoutines.getState().view,'all','covered actions never switch the view')
})
