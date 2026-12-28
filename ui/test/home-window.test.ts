import { expect, test } from 'bun:test'
import { test as nodeTest } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import type { UiDriveView } from '../../shared/protocol/ui-drive.ts'
import { projectHome } from '../src/features/home/window.ts'
import { boardOf } from '../src/features/home/board.ts'
import { homeParts, withAgents } from '../src/features/home/model.ts'
import type { HomeInput } from '../src/features/home/types.ts'
import { parseUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'

const input: HomeInput = {now: 1700000000000, reports: [], read: new Set(), attention: null, waiting: [], question: null, work: null, live: true, contributions: [], routines: [], agents: [], wins: null, integrations: null, dismissed: new Set(), thoughts: null}
test('Home show observes the actual board order without invoking widgets', () => {
  expect(parseUiDrive('home', ['show', '--json'])).toEqual({action:{kind:'home-show'},json:true})
  const board = boardOf(null)
  board.widgets.reverse()
  board.widgets.push({id:'shell',kind:'command',size:'half',title:'Example',run:'PRIVATE COMMAND',every:'15m'})
  const first = projectHome(withAgents(homeParts(input), []), board)
  expect(first.sections.map(section=>section.id)).toEqual(board.widgets.map(widget=>widget.id))
  expect(JSON.stringify(first)).not.toContain('PRIVATE COMMAND')
  expect(projectHome(withAgents(homeParts(input), []), board)).toEqual(first)
})

import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { isHomeWindowView } from '../../packages/hobkin/src/cli/home-window-contract.mjs'
import { isUiDriveAction } from '../../shared/protocol/ui-drive.ts'

test('request-only Home receipt refuses covered, replaced and wrong-screen owners', async () => {
  let executions = 0
  const model = withAgents(homeParts(input), [])
  const card = {id:'report-one',kind:'today' as const,label:'Report',reason:'new',tone:'ok' as const,mood:'happy' as const,title:'Same title',detail:null,next:null,facts:[],choices:[],pick:null,why:null,primary:{label:'Read report',target:{to:'report' as const,id:'exact-one'}},secondary:null}
  model.stack = [card,{...card,id:'report-two',primary:{...card.primary,target:{to:'report',id:'exact-two'}}}]
  const projection = projectHome(model,boardOf(null))
  const owner = {}
  let observed: UiDriveObservation = {screen:'home',routeKey:'home',owner,visible:true,focus:null,overlay:null,selection:null,controls:[]}
  const drive = createUiDrive({observe:()=>observed,currentScreen:()=>observed.screen,subscribeView:()=>()=>{},navigate:()=>{executions++},wait:async()=>{},readHome:actual=>actual===owner ? projection : undefined})
  expect(isUiDriveAction({kind:'home-show'})).toBe(true)
  expect(isUiDriveAction({kind:'home-show',execute:true})).toBe(false)
  const first = await drive.run({kind:'home-show'})
  expect(first.ok).toBe(true)
  if (!first.ok) throw Error('Expected receipt')
  expect(isHomeWindowView(first.view)).toBe(true)
  expect(first.view.home?.sections[0]?.entries.map(e=>[e.id,e.actions[0]?.destination])).toEqual([['report-one','report:exact-one'],['report-two','report:exact-two']])
  expect(await drive.run({kind:'home-show'})).toEqual(first)
  observed = {...observed,overlay:'question'}
  expect((await drive.run({kind:'home-show'})).ok).toBe(false)
  observed = {...observed,overlay:null,owner:{}}
  expect((await drive.run({kind:'home-show'})).ok).toBe(false)
  observed = {...observed,owner,screen:'reports'}
  expect((await drive.run({kind:'home-show'})).ok).toBe(false)
  expect(executions).toBe(0)
  drive.dispose()
})

import { act, createElement } from 'react'
import { mountView, readViews, passing, stillMotion } from './view-draws.ts'

test('a real HomeView commit is observable only until unmount', async () => {
  const tourMotion = (props:any) => props['data-ui-home-tour'] ? createElement('div',{ref:props.ref,'data-ui-home-tour':props['data-ui-home-tour'],'data-ui-home-tour-title':props['data-ui-home-tour-title'],'data-ui-home-tour-at':props['data-ui-home-tour-at'],'data-ui-home-tour-stops':props['data-ui-home-tour-stops']},props.children) : props.children
  readViews({'motion/react':{motion:new Proxy(stillMotion,{get:(_target,key)=>key==='div'?tourMotion:passing}),AnimatePresence:passing,useReducedMotionConfig:()=>null},'app/Reveal.tsx':{Rise:passing,Hero:passing},'avatar/Hob.tsx':{Hob:()=>null},'components/ui/button.tsx':{Button:({children,...props}:any)=>createElement('button',props,children),buttonVariants:()=>''}})
  const { HomeView } = await import('../src/features/home/HomeView.tsx')
  const { observedHome } = await import('../src/features/home/window.ts')
  const model = withAgents(homeParts(input), [])
  const board = {...boardOf(null),widgets:[{id:'fixture-command',kind:'command' as const,size:'half' as const,title:'Fixture',run:'never-run-fixture-command',every:'15m'}]}
  const mounted = await mountView(()=>createElement(HomeView,{model,board}),true)
  const boardNode = mounted.container.querySelector('[data-ui-home-board]')
  expect(boardNode).not.toBeNull()
  Object.assign(mounted.container,{querySelectorAll:(selector:string)=>selector==='[data-ui-home-board]' && boardNode ? [boardNode] : []})
  expect(observedHome(mounted.container)?.sections[0]?.id).toEqual('fixture-command')
  expect(JSON.stringify(observedHome(mounted.container))).not.toContain('never-run-fixture-command')
  await mounted.unmount()
  // Use the original owner's route node while the fake DOM retains a detached pointer.
  expect(observedHome(mounted.container)).toBeUndefined()
})

// It runs the real CLI more than eighty times, one after another, and nearly all of its time is those runs. On a busy Mac they
// take longer than a minute, so it has the time CI gives a test.
nodeTest('real CLI through scripted host uses the mounted Home card, not the title, revokes prior refs and returns Home', {timeout:120000}, async t => {
  const home=temporaryDirectory(t)
  let modelCalls=0
  const host=await hostFor(t,{root:home,keychain:false,integrationFolder:[],scripted:{reply:()=>{modelCalls++;return {text:'unexpected'}}}})
  const priorLocation=Object.getOwnPropertyDescriptor(globalThis,'location')
  if(!priorLocation)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  afterTest(t,()=>{if(!priorLocation)Reflect.deleteProperty(globalThis,'location')})
  const { HomeView } = await import('../src/features/home/HomeView.tsx')
  const { observedHome, homeControl } = await import('../src/features/home/window.ts')
  const { useReports } = await import('../src/features/reports/store.ts')
  const { useDismissals } = await import('../src/features/home/dismissals.ts')
  const oldDismissals=useDismissals.getState()
  const oldReports=useReports.getState()
  afterTest(t,()=>{useDismissals.setState(oldDismissals);useReports.setState(oldReports)})
  const { useView } = await import('../src/app/view-store.ts')
  const model = withAgents(homeParts(input), [])
  const card = {id:'report-one',kind:'today' as const,label:'Report',reason:'new',tone:'ok' as const,mood:'happy' as const,title:'Same title',detail:null,next:null,facts:[],choices:[],pick:null,why:null,primary:{label:'Read report',target:{to:'report' as const,id:'exact-one'}},secondary:null}
  model.stack = [card,{...card,id:'report-two',secondary:{label:'Open project',target:{to:'project',slug:'fixture-project'}},primary:{...card.primary,target:{to:'report',id:'exact-two'}}}]
  model.stack.push({...card,id:'away-card',kind:'away',label:'While away',title:'Catch up',primary:{label:'Catch up',target:{to:'screen',screen:'reports'}}},{...card,id:'reminder:fixture',kind:'reminder',label:'Reminder',title:'Fixture reminder',reminder:{home,id:'fixture'}})
  model.upcoming.day.marks=[{at:input.now-1000,state:'done',title:'Earlier run',target:{to:'report',id:'exact-one'}},{at:input.now+1000,state:'next',title:'Fixture routine',target:{to:'routine',id:'fixture-routine'}}]
  model.week.days[0]={...model.week.days[0]!,openId:'exact-one'}
  model.projects.rows=[{id:'fixture-project',title:'Fixture project',tone:'ok',detail:null,aside:null,action:{label:'Open',target:{to:'project',slug:'fixture-project'}}}]
  model.problems.rows=[{id:'broken-proof',title:'Broken proof',tone:'bad',detail:null,aside:null,action:{label:'Open proof',target:{to:'proof',id:'fixture-proof'}}}]
  model.running.rows=[{id:'agent-row',title:'Fixture agent',tone:'ok',detail:null,aside:null,action:{label:'Open agent',target:{to:'agent',id:'fixture-agent'}}}]
  model.connections={...model.connections,known:true,summary:'1 connected'}
  const { useRoutines }=await import('../src/features/routines/store.ts')
  const { keptOf }=await import('../src/features/proofs/kept.ts')
  const oldRoutines=useRoutines.getState();afterTest(t,()=>useRoutines.setState(oldRoutines))
  const change={key:'fixture:item',slug:'fixture',project:'Fixture',item:'item',title:'Same review',grade:null,branch:null,head:'aabbcc',pr:null,about:null,proof:null,review:'fixture',yes:'not a CLI action',reason:'ready',safety:null,size:null,behind:0,conflict:null,landing:'merge' as const,choices:[]}
  model.needs.rows=[{id:'finished-change',kind:'review',title:'Same review',detail:null,tone:'accent',aside:null,action:{label:'Review',target:{to:'review',change}}},{id:'contributed-pull',kind:'integration',title:'Same review',detail:null,tone:'accent',aside:null,action:{label:'Review',target:{to:'pull',url:'https://github.com/Fixture/Repo/pull/7'}}}]
  const board = {...boardOf(null),widgets:[...boardOf(null).widgets.filter(w=>['stage','needs','today','week','projects','problems','yolo'].includes(w.kind)),{id:'fixture-clock',kind:'clock' as const,size:'half' as const,zone:'UTC'},{id:'fixture-mac',kind:'computer' as const,size:'half' as const},{id:'fixture-widget',kind:'command' as const,size:'half' as const,title:'Fixture widget',run:'never-execute-this',every:'15m'}],values:{'fixture-widget':{id:'fixture-widget',at:'2026-01-01T00:00:00Z',ms:3,error:'fixture failure',body:{view:'list' as const,rows:[{title:'Cached item',url:'https://example.invalid/item'}]},bodyAt:'2026-01-01T00:00:00Z'}}}
  const { useChat } = await import('../src/features/chat/chat-store.ts')
  const { HomeTour } = await import('../src/features/tour/HomeTour.tsx')
  const { DiscoveryCard } = await import('../src/features/discovery/DiscoveryCard.tsx')
  readViews({'@base-ui/react/dialog':{Dialog:{Root:({open,children}:any)=>open?children:null,Portal:passing,Backdrop:()=>null,Popup:({children,...props}:any)=>createElement('div',{...props,role:'dialog'},children),Title:passing,Description:passing}},'components/ui/dialog.tsx':{Dialog:()=>null,DialogContent:passing,DialogHeader:passing,DialogTitle:passing},'features/onboarding/NeedsReview.tsx':{NeedsReview:()=>{throw Error('Fixture must not inspect permissions')}}})
  const { LinkHandoffDialog } = await import('../src/features/viewer/LinkHandoffDialog.tsx')
  const { useLinkHandoff } = await import('../src/features/viewer/link-handoff.ts')
  const { mountedFiles } = await import('../src/app/file-window.ts')
  const { SetupAgainTile } = await import('../src/features/settings/SetupAgainTile.tsx')
  let externalCalls=0
  const linkActions={environment:()=>({inMacWindow:false,hasHost:false}),openFile:()=>{externalCalls++},openAddress:()=>{externalCalls++},openInApp:()=>{externalCalls++},openReview:()=>{externalCalls++}}

  const hostUi = await import('../src/lib/host/index.ts')
  const savedHost=hostUi.hostStore.getState()
  const GB=1024**3
  let metricReads=0
  const fixtureMetrics={cpuPercent:12.4,cpu:{model:'Fixture CPU',cores:4,arch:'arm64'},os:'fixture OS',uptimeSeconds:86400,loadAverage:[1,1,1],memory:{usedBytes:8*GB,totalBytes:16*GB},swap:null,battery:{percent:87,charging:true},disk:{usedBytes:412*GB,totalBytes:994*GB},host:{node:'fixture',pid:1,rssBytes:1,uptimeSeconds:1}}
  readViews({'lib/host/index.ts':{...hostUi,runCommand:async(name:string)=>{if(name!=='system.metrics')throw Error('Fixture refuses non-metric window commands');metricReads++;return fixtureMetrics}}})
  hostUi.hostStore.setState({home,snapshotReady:true,link:'open',owner:{state:'live',limits:{images:4,imageBytes:1}},snapshot:{...savedHost.snapshot,connection:'connected'}})
  afterTest(t,()=>hostUi.hostStore.setState(savedHost))
  const { useTour } = await import('../src/features/tour/store.ts')
  const { observedHomeGuide } = await import('../src/features/home/guide-window.ts')
  const { TOUR_STEPS } = await import('../src/features/tour/steps.ts')
  const oldTour=useTour.getState()
  const fixtureGlobals={innerWidth:1200,innerHeight:800,addEventListener:()=>{},removeEventListener:()=>{},requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{},MutationObserver:class {observe(){} disconnect(){}}}
  const globalsBefore=Object.fromEntries(Object.keys(fixtureGlobals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  for(const [key,value] of Object.entries(fixtureGlobals))Object.defineProperty(globalThis,key,{configurable:true,value})
  afterTest(t,()=>{for(const [key,descriptor] of Object.entries(globalsBefore)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)};useTour.setState(oldTour)})
  const { askAboutWidget } = await import('../src/features/home/board.ts')
  const oldChat=useChat.getState()
  afterTest(t,()=>useChat.setState(oldChat))
  function FixtureHome(){const ids=useDismissals(s=>s.ids);const screen=useView(s=>s.screen);return createElement('div',null,screen==='settings'?createElement(SetupAgainTile):createElement(HomeView,{model:{...model,stack:model.stack.filter(card=>!ids.has(card.id)),needs:{...model.needs,rows:model.needs.rows.filter(row=>!ids.has(row.id))}},board}),createElement(HomeTour),createElement(DiscoveryCard,{home,quiet:true}),createElement(LinkHandoffDialog,{actions:linkActions}))}
  const mounted = await mountView(()=>{if(!document.querySelector)Object.assign(document,{querySelector:()=>null});return createElement(FixtureHome)},true)
  try {
    // The fixture renderer uses plain nodes. Supply DOM's universal query methods, and native aria lookup.
    type N = typeof mounted.container
    type QueryNode=N&{querySelectorAll(selector:string):N[]}
    function patch(node:N) {
      for(const key of Object.keys(node.attributes))node.attributes[key]=String(node.attributes[key])
      const matches=node.matches.bind(node)
      if(!(node as N&{matching?:boolean}).matching)Object.assign(node,{matching:true,matches:(selector:string)=>selector.split(',').some(part=>{part=part.trim();const exact=/^\[([^=]+)="([^"]+)"\]$/.exec(part);return exact?node.attributes[exact[1]!]===exact[2]:part.startsWith('button[')?node.tagName==='BUTTON'&&matches(part.slice(6)):matches(part)})})
      Object.assign(node,{hasAttribute:(name:string)=>name in node.attributes,querySelectorAll:(selector:string):N[]=>node.childNodes.flatMap(child=>[...(child.matches(selector)?[child]:[]),...((child as QueryNode).querySelectorAll?.(selector) ?? [])]), getAttribute:(name:string)=>name in node.attributes ? String(node.attributes[name]) : null})
      if(node.tagName==='BUTTON' && !(node as N & {wrapped?:boolean}).wrapped){const click=node.click.bind(node);Object.assign(node,{wrapped:true,click:()=>{void act(()=>click())}})}
      node.childNodes.forEach(patch)
    }
    patch(mounted.container)
    const selectors=new Set(TOUR_STEPS.flatMap(step=>step.target?[step.target]:[]))
    Object.assign(document,{querySelector:(selector:string)=>selectors.has(selector)?{getBoundingClientRect:()=>({left:10,top:10,width:120,height:50}),querySelectorAll:()=>[]}:null,querySelectorAll:(selector:string)=>{patch(mounted.body);patch(mounted.container);return [...(mounted.body as QueryNode).querySelectorAll(selector),...(mounted.container as QueryNode).querySelectorAll(selector)]}})
    const owner = mounted.container
    let observed: UiDriveObservation={screen:'home',routeKey:'home',owner,visible:true,focus:null,overlay:null,selection:null,controls:[]}
    useReports.setState(state=>({inbox:{...state.inbox,reports:['exact-one','exact-two'].map(id=>({id,title:'Same title',body:'fixture',outcome:'completed'}))},sample:true}))
    const oldView=useView.getState()
    useView.setState({screen:'home',trail:[],veil:null,spotlight:false})
    afterTest(t,()=>useView.setState(oldView))
    let state=initialHostState,ready!:()=>void
    const live=new Promise<void>(resolve=>{ready=resolve})
    const check=()=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')ready()}
    const drawn=(node:Element|null|undefined):node is HTMLElement=>Boolean(node)
    const files=mountedFiles(document,drawn,()=>true)
    const drive=createUiDrive({files,observe:()=>useTour.getState().open?{...observed,overlay:'tour',overlayStack:['tour']}:useLinkHandoff.getState().request?{...observed,overlay:'dialog',overlayStack:['dialog']}:observed.owner===owner?files.inspect(observed):observed,currentScreen:()=>useView.getState().screen,subscribeView:useView.subscribe,navigate:screen=>useView.getState().openMenuScreen(screen),wait:async()=>{await new Promise(resolve=>setTimeout(resolve,10))},homeGuide:(surface,before)=>observedHomeGuide(document,surface,before,()=>true,()=>true),readHome:observedHome,homeDraft:()=>useChat.getState().draft.text,homeControl:(owner,w,id,d)=>homeControl(owner,w,id,d,()=>true)})
    const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:m=>{state=applyHostMessage(state,m);check()},onLink:l=>{state=applyLink(state,l);check()},createUiDrive:()=>drive})
    afterTest(t,()=>connection.stop());connection.start();await live
    const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
    const invoke=async(...args:string[])=>{
      const child=spawn(process.execPath,[cli,...args,'--json','--home',home],{cwd:home,env:{HOME:home,HOBKIN_HOME:home,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']})
      const out:Buffer[]=[],err:Buffer[]=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',b=>err.push(b));const [status]=await once(child,'close');return {status,out:Buffer.concat(out).toString(),err:Buffer.concat(err).toString()}
    }
    const success=async(...args:string[]):Promise<UiDriveView>=>{const r=await invoke(...args);if(r.status!==0)throw Error(r.err);return JSON.parse(r.out).view}
    const fail=async(...args:string[])=>{const r=await invoke(...args);expect(r.status).not.toBe(0);expect(r.out).toBe('')}
    const tip=(await success('home','tip','show')).homeGuide!
    expect(tip.status).toBe('available')
    expect(tip.actions).toEqual(['close'])
    expect((await success('home','tip','close')).homeGuide?.status).toBe('closed')
    expect((await success('home','tip','show')).homeGuide?.status).toBe('unavailable')
    const shown=await success('home','show')
    const clock=shown.home!.sections.find(s=>s.id==='fixture-clock')!
    expect(clock.status).toBe('available')
    expect(clock.reading?.lines.at(-1)).toBe('UTC')
    expect(clock.reading?.asOf).toBeGreaterThan(0)
    const mac=shown.home!.sections.find(s=>s.id==='fixture-mac')!
    expect(mac.reading?.lines).toEqual(['CPU: 12%','Memory: 8.0 GB of 16.0 GB','Disk: 412 GB of 994 GB','Battery: 87%, charging','Uptime: 86400 seconds'])
    expect(mac.reading?.asOf).toBeGreaterThan(0)
    expect(metricReads).toBeGreaterThan(0)
    const cached=shown.home!.sections.find(s=>s.id==='fixture-widget')!
    expect(cached.entries[0]?.id).toBe('fixture-widget:0')
    const cachedRef=cached.entries[0]!.actions[0]!.ref!
    expect(cachedRef).toBeTruthy()
    const handed=await success('home','choose',cachedRef)
    expect(handed.homeChoice).toEqual({ref:cachedRef,id:'fixture-widget:0',destination:'external:human'})
    expect(handed.overlay).toBe('dialog')
    expect(useLinkHandoff.getState().request?.target).toBe('https://example.invalid/item')
    expect(externalCalls).toBe(0)
    await fail('home','show')
    const cancel=(document.querySelectorAll('[data-ui-link-handoff]')[0] as unknown as QueryNode).querySelectorAll('button').find(button=>button.textContent==='Cancel')!
    await mounted.change(()=>cancel.click())
    expect(useLinkHandoff.getState().request).toBeNull()
    expect(externalCalls).toBe(0)
    await fail('home','choose',cachedRef)
    expect(JSON.stringify(shown)).not.toContain('never-execute-this')
    const previous=(await success('home','show')).home!.sections[0]!.entries[0]!.actions.find(a=>a.label==='Previous card')!.ref!
    expect((await success('home','choose',previous)).homeChoice?.destination).toBe('local-prev:reminder:fixture')
    patch(mounted.container)
    expect(observedHome(owner)?.selectedCard).toBe('reminder:fixture')
    const reminder=(await success('home','show')).home!.sections[0]!.entries[3]!
    expect(reminder.actions.find(a=>a.label==='Done / Dismiss')).toEqual({label:'Done / Dismiss',destination:'human',availability:'human-only'})
    expect(reminder.actions.find(a=>a.label==='Later')).toBeUndefined()
    const next=(await success('home','show')).home!.sections[0]!.entries[3]!.actions.find(a=>a.label==='Next card')!.ref!
    expect((await success('home','choose',next)).homeChoice?.destination).toBe('local-next:report-one')
    patch(mounted.container)
    expect(observedHome(owner)?.selectedCard).toBe('report-one')
    const refreshed=await success('home','show')
    const second=refreshed.home!.sections[0]!.entries[1]!
    expect(second.actions.find(a=>a.label==='Read report')?.ref).toBeUndefined()
    const choose=second.actions.find(a=>a.label==='Choose card')!.ref!
    expect(choose).toBeTruthy()
    expect((await success('home','choose',choose)).homeChoice?.destination).toBe('local-select')
    patch(mounted.container)
    expect(observedHome(owner)?.selectedCard).toBe('report-two')
    await fail('home','choose',choose)
    const oldShow=await success('home','show')
    const oldRef=oldShow.home!.sections[0]!.entries[1]!.actions.find(a=>a.label==='Read report')!.ref!
    observed={...observed,overlay:'dialog'}
    await fail('home','choose',oldRef)
    await fail('home','show')
    observed={...observed,overlay:null}
    const hiddenRef=(await success('home','show')).home!.sections[0]!.entries[1]!.actions.find(a=>a.label==='Read report')!.ref!
    observed={...observed,visible:false}
    await fail('home','choose',hiddenRef)
    observed={...observed,visible:true}
    const replacedRef=(await success('home','show')).home!.sections[0]!.entries[1]!.actions.find(a=>a.label==='Read report')!.ref!
    observed={...observed,owner:{}}
    await fail('home','choose',replacedRef)
    observed={...observed,owner}
    const selected=await success('home','show')
    const opened=selected.home!.sections[0]!.entries[1]!.actions.find(a=>a.label==='Read report')!.ref!
    expect(opened).toBeTruthy()
    // Real reports action invokes Reports store and view navigation. Model that route's mounted observation
    // only from the exact store state; a separate replacement token is not accepted.
    const unsub=useView.subscribe(()=>{if(useView.getState().screen==='reports') observed={...observed,owner:{},screen:'reports',routeKey:'reports',selection:`reports:${useReports.getState().openId}`,selectedEntity:{kind:'report',id:useReports.getState().openId!},controls:[{key:'home',owner:{},role:'button',label:'Home',disabled:false}]} ;else if(useView.getState().screen==='home')observed={...observed,owner,screen:'home',routeKey:'home',selection:null,selectedEntity:undefined,controls:[]};else if(['routines','project','proof','agent','integrations','yolo'].includes(useView.getState().screen)){const view=useView.getState();const screen=view.screen;const entity=screen==='routines'?{kind:'routine' as const,id:useRoutines.getState().openId!}:screen==='project'?{kind:'project' as const,id:view.project!}:screen==='proof'?{kind:'proof' as const,id:view.openProof!}:screen==='agent'?{kind:'agent' as const,id:view.openAgent!}:undefined;observed={...observed,owner:{},screen,routeKey:screen,selection:entity?`${screen}:${entity.id}`:null,selectedEntity:entity,controls:[{key:'home',owner:{},role:'button',label:'Home',disabled:false}]}}else if(useView.getState().screen==='review')observed={...observed,owner:{},screen:'review',routeKey:'review',selection:`review:${useView.getState().openReview}`,selectedEntity:{kind:'review',id:useView.getState().openReview!},controls:[{key:'home',owner:{},role:'button',label:'Home',disabled:false}]};else if(useView.getState().screen==='settings')observed={...observed,owner,screen:'settings',routeKey:'settings',selection:null,selectedEntity:undefined,controls:[]}})
    try {
      const receipt=await success('home','choose',opened)
      expect(receipt.homeChoice?.destination).toBe('report:exact-two')
      expect(useReports.getState().openId).toBe('exact-two')
      expect(useView.getState().screen).toBe('reports')
      expect((await success('open','home')).screen).toBe('home')
      const restored=await success('home','show')
      expect(restored.home?.selectedCard).toBe('report-two')
      const secondary=restored.home!.sections[0]!.entries[1]!.actions.find(a=>a.label==='Open project')!.ref!
      expect((await success('home','choose',secondary)).homeChoice?.destination).toBe('project:fixture-project')
      expect(useView.getState().project).toBe('fixture-project')
      await success('open','home');patch(mounted.container)
      const later=(await success('home','show')).home!.sections[0]!.entries[1]!.actions.find(a=>a.label==='Later')!.ref!
      expect((await success('home','choose',later)).homeChoice?.destination).toBe('local-dismiss')
      expect(useDismissals.getState().ids.has('report-two')).toBe(true)
      expect((await success('home','show')).home?.sections[0]?.entries.filter(e=>e.actions.some(a=>a.label==='Choose card')).map(e=>e.id)).toEqual(['report-one','away-card','reminder:fixture'])
      for(const [id,review] of [['finished-change','change:fixture:item'],['contributed-pull','pr:fixture/repo/7']]){
        const row=(await success('home','show')).home!.sections.find(s=>s.kind==='needs')!.entries.find(e=>e.id===id)!
        expect(row.actions[0]!.destination).toBe(`review:${review}`)
        const receipt=await success('home','choose',row.actions[0]!.ref!)
        expect(receipt.homeChoice?.destination).toBe(`review:${review}`)
        expect(useView.getState().openReview).toBe(review)
        expect(useView.getState().screen).toBe('review')
        expect((await success('open','home')).screen).toBe('home')
        patch(mounted.container)
      }
      const chooseHome = async(kind:string,id:string,label:string)=>{
        const row=(await success('home','show')).home!.sections.find(s=>s.kind===kind)!.entries.find(e=>e.id===id)!
        const ref=row.actions.find(a=>a.label===label)!.ref!
        expect(ref).toBeTruthy()
        return success('home','choose',ref)
      }
      await chooseHome('stage','away-card','Choose card');patch(mounted.container)
      expect((await chooseHome('stage','away-card','Catch up')).screen).toBe('reports')
      expect(modelCalls).toBe(0)
      await success('open','home');patch(mounted.container)
      const runId=`${input.now+1000}:1`
      expect((await chooseHome('today',runId,'Choose run')).homeChoice?.destination).toBe('local-select')
      patch(mounted.container)
      expect((await chooseHome('today',runId,'See routine')).homeChoice?.destination).toBe('routine:fixture-routine')
      expect(useRoutines.getState().openId).toBe('fixture-routine')
      await success('open','home');patch(mounted.container)
      expect((await chooseHome('week',model.week.days[0]!.key,'Read report')).homeChoice?.destination).toBe('report:exact-one')
      expect(useReports.getState().openId).toBe('exact-one')
      await success('open','home');patch(mounted.container)
      expect((await chooseHome('projects','fixture-project','Open')).homeChoice?.destination).toBe('project:fixture-project')
      expect(useView.getState().project).toBe('fixture-project')
      await success('open','home');patch(mounted.container)
      expect((await chooseHome('problems','broken-proof','Open proof')).homeChoice?.destination).toBe('proof:fixture-proof')
      expect(keptOf('fixture-proof').landing).toBe('break')
      await success('open','home');patch(mounted.container)
      expect((await chooseHome('stage','agent-row','Open agent')).homeChoice?.destination).toBe('agent:fixture-agent')
      expect(useView.getState().openAgent).toBe('fixture-agent')
      await success('open','home');patch(mounted.container)
      expect((await chooseHome('projects','connections','Connections')).screen).toBe('integrations')
      await success('open','home');patch(mounted.container)
      const dismissed=(await success('home','show')).home!.sections.find(s=>s.kind==='needs')!.entries.find(e=>e.id==='contributed-pull')!.actions.find(a=>a.label==='Dismiss')!.ref!
      expect((await success('home','choose',dismissed)).homeChoice?.destination).toBe('local-dismiss')
      expect(useDismissals.getState().ids.has('contributed-pull')).toBe(true)
      const beforeDraft=useChat.getState().draft.text
      const repair=(await success('home','show')).home!.sections.find(s=>s.id==='fixture-widget')!.entries.find(e=>e.id==='fixture-widget:repair')!.actions[0]!.ref!
      expect((await success('home','choose',repair)).homeChoice?.destination).toBe('draft:unsent')
      expect(useChat.getState().draft.text).toBe([beforeDraft.trimEnd(),askAboutWidget('Fixture widget','fixture-widget','fixture failure')].filter(Boolean).join('\n\n'))
      expect(modelCalls).toBe(0)
      const ask=(await success('home','show')).home!.sections.find(s=>s.id==='ask-for-widget')!.entries[0]!.actions[0]!.ref!
      expect((await success('home','choose',ask)).homeChoice?.destination).toBe('draft:unsent')
      expect(useChat.getState().draft.text).toEndWith('Add a widget to Home that shows ')
      // Fixture represents the existing post-setup launch; the CLI walks the native overlay, not store shortcuts.
      await mounted.change(()=>useTour.getState().startWith({work:false,firstRun:{routineId:'fixture-routine',title:'Fixture first report',startedAt:input.now}}))
      let tour=(await success('home','tour','show')).homeGuide!
      expect(tour.id).toBe('chat')
      expect(tour.actions).not.toContain('back')
      expect((await success('home','tour','next')).homeGuide?.id).toBe('memory')
      expect((await success('home','tour','back')).homeGuide?.id).toBe('chat')
      const stops=[tour.id]
      for(let count=0;count<tour.stops!-1;count++){tour=(await success('home','tour','next')).homeGuide!;stops.push(tour.id)}
      expect(stops).toContain('first-report')
      expect(stops).not.toContain('work')
      expect(tour.id).toBe('end')
      expect((await success('home','tour','done')).homeGuide?.status).toBe('closed')
      expect(useTour.getState().open).toBe(false)
      await mounted.change(()=>useView.getState().openScreen('settings'))
      patch(mounted.container)
      expect((await success('home','tour','show')).homeGuide?.actions).toEqual(['open'])
      expect((await success('home','tour','open')).homeGuide?.stops).toBe(TOUR_STEPS.length)
      expect((await success('home','tour','skip')).homeGuide?.status).toBe('closed')
      expect(useTour.getState().open).toBe(false)
      expect(modelCalls).toBe(0)
    } finally {unsub();drive.dispose()}
  } finally {await mounted.unmount()}
})
