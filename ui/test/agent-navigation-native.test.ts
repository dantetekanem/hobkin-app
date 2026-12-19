import { test, expect, mock } from 'bun:test'
import { createElement } from 'react'
import { AGENT_REPORT, type ActivityEntry } from '#shared/protocol/activity.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { mountView } from './view-draws.ts'

// The real native rows draw and receive React clicks; only the host I/O, geometry/focus and color effects are sinks.
test('native grouped command opens exactly its member and a saved Teams report reads only its file', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis,'location')
  if (!prior) Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  const { hostStore } = await import('../src/lib/host/client.ts')
  const hostExports = await import('../src/lib/host/index.ts')
  const reads: unknown[] = []
  mock.module('@/lib/host/index.ts',()=>({...hostExports,runCommand:async (name:string,args:unknown)=>{
    if (name === 'slash.list') return {commands:[]};
    reads.push({name,args}); return name === 'teams.report' ? {text:'Fixture private report body'} : null
  }}))
  mock.module('@/features/review/code/use-highlighted.ts',()=>({useHighlighted:()=>({lines:[],styles:[],done:true}),requestHighlight:()=>()=>{}}))
  const { StepItem, StepJob } = await import('../src/features/agent-activity/StepView.tsx')
  const { stepsOf } = await import('../src/features/agent-activity/steps.ts')
  const { agentActivityLanding } = await import('../src/app/agent-activity-window.ts')
  const { useBlocks } = await import('../src/features/agent-activity/blocks.ts')
  const id='deadbeef', owner=`durable:${id}`, agent=`hobkin:${id}`, run=`${agent}:1`
  const entries:ActivityEntry[] = [
    {id:'tool:one',kind:'tool',name:'bash',state:'completed',input:JSON.stringify({command:'fixture one'}),output:'Fixture output one'},
    {id:'tool:two',kind:'tool',name:'bash',state:'completed',input:JSON.stringify({command:'fixture two'}),output:Array.from({length:15},(_,index)=>`Fixture output two ${index}`).join('\n')},
    {id:'tool:report',kind:'tool',name:AGENT_REPORT,state:'completed',input:JSON.stringify({name:'Twin',summary:'Fixture summary',ok:true,team:'fixture-team',file:'member.md'})},
  ]
  const previous=hostStore.getState(), blocks=useBlocks.getState()
  hostStore.setState({home:'fixture',epoch:17,link:'open',snapshotReady:true,owner:{state:'live',limits:{images:4,imageBytes:1024}},snapshot:{connection:'connected',hobkins:[{id,title:'Fixture',state:'waiting',turns:1,run:null,createdAt:'fixture'}],runs:[],jobActivity:{[run]:entries}} as unknown as WireSnapshot})
  useBlocks.getState().setAll(false)
  const { nativeSavedPage } = await import('../src/features/agent-activity/saved-authority.ts')
  const savedEntry:ActivityEntry={id:'tool:early',kind:'tool',name:'read',state:'completed',input:JSON.stringify({path:'fixture.md'}),output:'Fixture saved read'}
  const saved=await nativeSavedPage(run,async()=>({steps:[savedEntry]}))
  const steps=stepsOf([...saved.steps,...entries]), timeOf=()=>undefined
  const shown=await mountView(()=>createElement('div',{'data-active-canvas-screen':`agent:${agent}`},createElement('ol',{'data-agent-transcript':''},createElement(StepJob.Provider,{value:run},steps.map(step=>createElement(StepItem,{key:step.key,step,timeOf,ended:true}))))))
  // Minimal owned DOM adapter over actual React-generated attributes; never interprets text or delegates to selectors supplied by the CLI.
  type Fake = { attributes:Record<string,string>; nodeName:string; childNodes:Fake[]; parentNode:Fake|null; click():void; textContent:string; [key:string]:any }
  const container=shown.container as unknown as Fake
  let focused:Fake|null=null
  const match=(node:Fake,selector:string)=>{
    const tag=/^[a-z]+/.exec(selector)?.[0]
    if(tag&&node.nodeName!==tag.toUpperCase())return false
    for(const [,key,value] of selector.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)) if(!(key! in node.attributes)||(value!==undefined&&String(node.attributes[key!])!==value))return false
    return true
  }
  const scan=(node:Fake,selector:string):Fake[]=>node.childNodes.flatMap(child=>[...(match(child,selector)?[child]:[]),...scan(child,selector)])
  const prepare=(node:Fake)=>{
    Object.assign(node,{querySelectorAll:(selector:string)=>scan(node,selector),hasAttribute:(key:string)=>key in node.attributes,getAttribute:(key:string)=>key in node.attributes ? String(node.attributes[key]) : null,closest:(selector:string)=>{for(let at:Fake|null=node;at;at=at.parentNode)if(match(at,selector))return at;return null},scrollIntoView:()=>{},focus:()=>{focused=node},dispatchEvent:()=>true})
    for(const child of node.childNodes)prepare(child)
  }
  const page={querySelector:()=>container.childNodes[0],get activeElement(){return focused}} as unknown as Document
  const drawn=(node:Element|null|undefined):node is HTMLElement=>Boolean(node)
  const obs:UiDriveObservation={screen:'agent',routeKey:`agent:${agent}`,owner:{},visible:true,focus:null,overlay:null,overlayStack:[],selection:`agent:${agent}`,controls:[]}
  const advance=async(land:(obs:UiDriveObservation)=>boolean)=>{let landed=false;await shown.change(()=>{prepare(container);landed=land(obs)});return landed}
  const card=(entry:string)=>scan(container,'[data-step-detail]').find(node=>node.attributes['data-step-detail']===entry)
  try {
    reads.length=0
    prepare(container)
    const open=agentActivityLanding(page,drawn,owner,{kind:'entry-detail',id:`${run}/tool:two`})!
    expect(await advance(open)).toBe(false) // group
    expect(await advance(open)).toBe(false) // exact second command
    expect(await advance(open)).toBe(true)
    expect(scan(card('tool:one')!,'button[data-step-toggle]')[0]?.getAttribute('aria-expanded')).toBe('false')
    expect(scan(card('tool:two')!,'button[data-step-toggle]')[0]?.getAttribute('aria-expanded')).toBe('true')
    expect(card('tool:two')?.textContent).toContain('Fixture output two')
    expect(card('tool:one')?.textContent).not.toContain('Fixture output one')
    const more=agentActivityLanding(page,drawn,owner,{kind:'entry-more',id:`${run}/tool:two`})!
    expect(await advance(more)).toBe(false)
    expect(await advance(more)).toBe(true)
    expect(card('tool:two')?.textContent).toContain('Fixture output two 0')
    const report=agentActivityLanding(page,drawn,owner,{kind:'entry-detail',id:`${run}/tool:report`})!
    expect(await advance(report)).toBe(false)
    expect(await advance(report)).toBe(true)
    expect(reads).toEqual([{name:'teams.report',args:{team:'fixture-team',file:'member.md'}}])
    expect(card('tool:report')?.attributes['data-step-report']).toBe('read')
    expect(card('tool:report')?.textContent).toContain('Fixture private report body')
    const early=agentActivityLanding(page,drawn,owner,{kind:'saved-step',id:`${run}/tool:early`})!
    expect(await advance(early)).toBe(true)
    expect((focused as Fake | null)?.attributes['data-step-key']).toBe('tool:early')
    const stale = agentActivityLanding(page,drawn,owner,{kind:'saved-step',id:`${run}/tool:early`})!
    await shown.change(()=>hostStore.setState({epoch:18}))
    expect(await advance(stale)).toBe(false)
  } finally {
    await shown.unmount();hostStore.setState(previous,true);useBlocks.setState(blocks,true);mock.restore();if(!prior)Reflect.deleteProperty(globalThis,'location')
  }
})

test('whole native transcript brings a uniquely identified retained row out of its newest-forty boundary', async () => {
  const { useRef } = await import('react')
  const { mountCounting } = await import('./render-count.ts')
  const { useNewest, seekMountedWhole } = await import('../src/features/agent-activity/newest.ts')
  const rows=Array.from({length:121},(_,index)=>({key:`row:${index}`,run:'fixture-run',id:`tool:${index}`})); rows[1]!.id=rows[2]!.id='duplicate'
  const native={} as HTMLElement
  let first='',count=0
  function Probe(){
    const ref=useRef<HTMLElement|null>(native)
    const newest=useNewest('fixture-run',rows,{pinned:false,scroller:ref,matches:(row,run,id)=>row.run===run&&row.id===id})
    first=newest.shown[0]!.id;count=newest.shown.length
    return null
  }
  const mounted=await mountCounting(()=>createElement(Probe))
  try {
    expect(count).toBe(40);expect(first).toBe('tool:81')
    await mounted.change(()=>{expect(seekMountedWhole(native,'wrong-run','tool:40')).toBe(false);expect(seekMountedWhole(native,'fixture-run','duplicate')).toBe(false)})
    expect(count).toBe(40)
    await mounted.change(()=>{expect(seekMountedWhole(native,'fixture-run','tool:40')).toBe(true)})
    expect(count).toBe(120);expect(first).toBe('duplicate')
  } finally { await mounted.unmount() }
  expect(seekMountedWhole(native,'fixture-run','tool:40')).toBe(false)
})

test('windowed transcript seeks an offscreen exact retained row through its native virtualizer', async () => {
  const { mountCounting } = await import('./render-count.ts')
  const { useWindowedList, seekMountedActivity } = await import('../src/features/agent-activity/windowed-list.tsx')
  const rows=Array.from({length:120},(_,index)=>({run:'fixture-virtual',id:`tool:${index}`}))
  rows[1]!.id=rows[2]!.id='duplicate'
  const listeners=new Map<string, Set<()=>void>>()
  const add=(name:string,handler:()=>void)=>{let set=listeners.get(name);if(!set)listeners.set(name,set=new Set());set.add(handler)}
  const remove=(name:string,handler:()=>void)=>listeners.get(name)?.delete(handler)
  const emit=(name:string)=>listeners.get(name)?.forEach(handler=>handler())
  let frames=0
  const win={setTimeout,clearTimeout,requestAnimationFrame:()=>++frames,cancelAnimationFrame:()=>{},performance,navigator:{userAgent:'fixture'},addEventListener:()=>{},removeEventListener:()=>{}}
  const savedResize=Object.getOwnPropertyDescriptor(globalThis,'ResizeObserver')
  Object.defineProperty(globalThis,'ResizeObserver',{configurable:true,value:class {observe(){}disconnect(){}}})
  const globals=globalThis as unknown as {window:Record<string,unknown>}; const beforeWindow=globals.window
  globals.window={...beforeWindow,addEventListener:()=>{},removeEventListener:()=>{}}
  const scroller={dataset:{} as Record<string,string>,scrollTop:0,scrollLeft:0,scrollHeight:12000,clientHeight:500,clientWidth:800,offsetHeight:500,offsetWidth:800,ownerDocument:{defaultView:win,activeElement:null},scrollTo({top=0}:ScrollToOptions){this.scrollTop=Math.max(0,Math.min(top,this.scrollHeight-this.clientHeight))},scrollBy:()=>{},getBoundingClientRect:()=>({top:0,left:0,width:800,height:500}),addEventListener:add,removeEventListener:remove}
  const content={children:[],addEventListener:()=>{},removeEventListener:()=>{},getBoundingClientRect:()=>({top:0})}
  let shown:readonly {id:string}[]=[]
  const keyOf=(row:{id:string})=>row.id==='duplicate'?`duplicate-${rows.indexOf(row as typeof rows[number])}`:row.id
  function Probe(){
    const list=useWindowedList({name:'fixture-virtual',rows,keyOf,estimate:()=>100,spacing:{gap:0,top:0,bottom:0},activityIdentity:(row,run,id)=>row.run===run&&row.id===id})
    list.scroll.scroller.current=scroller as never;list.scroll.content.current=content as never
    shown=list.shown
    return null
  }
  const mounted=await mountCounting(()=>createElement(Probe))
  try {
    await mounted.change(()=>emit('scroll'))
    expect(shown.some(row=>row.id==='tool:15')).toBe(false)
    await mounted.change(()=>{expect(seekMountedActivity(scroller as never,'wrong','tool:15')).toBe(false);expect(seekMountedActivity(scroller as never,'fixture-virtual','duplicate')).toBe(false)})
    await mounted.change(()=>{expect(seekMountedActivity(scroller as never,'fixture-virtual','tool:15')).toBe(true);emit('scroll')})
    expect(scroller.dataset.agentFollowing).toBe('false')
    expect(scroller.scrollTop).toBeGreaterThan(1000);expect(scroller.scrollTop).toBeLessThan(2000)
    expect(shown.some(row=>row.id==='tool:15')).toBe(true)
  } finally {await mounted.unmount();globals.window=beforeWindow;if(savedResize)Object.defineProperty(globalThis,'ResizeObserver',savedResize);else Reflect.deleteProperty(globalThis,'ResizeObserver')}
  expect(seekMountedActivity(scroller as never,'fixture-virtual','tool:15')).toBe(false)
})
