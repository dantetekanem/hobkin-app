import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createStore } from 'zustand/vanilla'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import { agentsOf, dividersOf, paneRects, rectIn, shareBefore } from '../src/app/grids.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const ids = ['agent-one','agent-two','agent-three','agent-four','agent-five','agent-six','agent-overflow']
const name = 'Private same name fixture'

test('public layout actions and refusals are native, observed and isolated', { timeout:100000 }, async t => {
  const home = process.env.HOBKIN_HOME!, temp = process.env.HOME!
  assert.ok(process.env.HOBKIN_LAYOUT_JOURNEY_FIXTURE === '1' && temp.includes('desktop-layout-journey-'))
  assert.equal(home,join(temp,'home'))
  initialize(home,{cwd:home})
  let modelCalls=0
  const host=await hostFor(t,{root:home,keychain:false,integrationFolder:[],scripted:{reply:()=>{modelCalls++;return {text:'unexpected model call'}}}})
  const page=mountedPage()
  const store=createStore(()=>initialHostState)
  let wire=initialHostState
  // Inject only inert inventory in the received window snapshot: no live agent/worker is launched.
  let runs=ids.map(id=>({id,title:name,state:'running'} as RunSummary))
  const publish=()=>store.setState({...wire,snapshot:{...wire.snapshot,runs}},true)
  const commands:string[]=[]
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>{
    const socket=new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]), send=socket.send.bind(socket)
    socket.send=(data)=>{if(typeof data==='string'){const message=JSON.parse(data);if(message.type==='command')commands.push(message.name)};send(data)}
    return socket as unknown as SocketLike
  },onMessage:message=>{wire=applyHostMessage(wire,message);publish()},onLink:link=>{wire=applyLink(wire,link);publish()},createUiDrive:async()=>(await import('../src/app/ui-drive-window.ts')).createMountedUiDrive(page.document)})
  for(const [key,value] of Object.entries({location:{search:''},MutationObserver:page.Observer,__hobkinHost:{store,connection,holds:0}})) {
    Object.defineProperty(globalThis,key,{configurable:true,value})
    afterTest(t,()=>{Reflect.deleteProperty(globalThis,key)})
  }
  assert.equal((await import('../src/lib/host/client.ts')).hostStore,store)
  const {useView}=await import('../src/app/view-store.ts')
  const {useGrids,shownGridNow}=await import('../src/app/grid-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  await import('../src/app/ui-drive-window.ts')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=>{Reflect.deleteProperty(globalThis,'document')})
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]});useGrids.setState({grids:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  afterTest(t,()=>connection.stop());connection.start()
  await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>{stop();reject(Error('fixture socket not ready'))},5000)
    const stop=store.subscribe(state=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){clearTimeout(timer);stop();resolve()}})
  })
  const run=(...args:string[])=>new Promise<{code:number,out:string,err:string}>(resolve=>{
    execFile(process.execPath,[cli,...args,'--json'],{cwd:temp,timeout:12000,env:{HOME:temp,XDG_CONFIG_HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err}))
  })
  const privateOutput=(result:{out:string,err:string})=>{for(const value of [host.token,name]) assert.ok(!`${result.out}${result.err}`.includes(value))}
  const success=async(...args:string[])=>{const result=await run(...args);privateOutput(result);assert.equal(result.code,0,result.err);return JSON.parse(result.out)}
  const failure=async(...args:string[])=>{const result=await run(...args);assert.ok(!`${result.out}${result.err}`.includes(host.token));assert.notEqual(result.code,0,result.out);assert.equal(result.out,'')}
  // Simulate the React commit and bounding boxes only. The request adapter, live store,
  // native drop/equalization/resize rules and socket messages remain production code.
  type Node = ReturnType<typeof page.element>
  type Rect = {left:number,top:number,width:number,height:number}
  const children = new Map<Node,Node[]>()
  const positioned = new Map<Node,Rect>()
  function descendants(node:Node):Node[] {return (children.get(node)??[]).flatMap(child=>[child,...descendants(child)])}
  function queries(node:Node) {
    node.querySelectorAll=selector=>descendants(node).filter(child=>child.matches(selector))
    node.querySelector=selector=>node.querySelectorAll(selector)[0]??null
    node.contains=other=>node===other||descendants(node).includes(other as Node)
  }
  const place=(node:Node,rect:Rect)=> {
    positioned.set(node,rect)
    const bounds={...rect,right:rect.left+rect.width,bottom:rect.top+rect.height,x:rect.left,y:rect.top}
    node.getBoundingClientRect=()=>bounds;node.getClientRects=()=>[bounds]
    return node
  }
  function append(parent:Node,dataset:Record<string,string>,rect:Rect) {
    const node=page.element(dataset);node.parentElement=parent
    const siblings=children.get(parent)??[];siblings.push(node);children.set(parent,siblings)
    parent.firstElementChild=siblings[0]!;queries(node);return place(node,rect)
  }
  function removeChildren(node:Node) {
    for(const child of descendants(node)){child.isConnected=false;positioned.delete(child);children.delete(child)}
    children.set(node,[]);node.firstElementChild=null
  }
  const doc=page.document
  const main=doc.querySelector('[data-active-canvas-screen]') as unknown as Node
  const tabNav=page.element(), tabs=ids.map(id=>page.element({uiDriveAgent:id,menuAgent:''}))
  main.selectors.set('[data-screen-menu] nav[aria-label="Agents"]',tabNav)
  tabNav.querySelectorAll=(selector)=>tabs.filter(tab=>tab.matches(selector))
  tabs.forEach((tab,index)=>place(tab,{left:750+30*index,top:10,width:20,height:20}))
  const ordinaryQuery=doc.querySelector.bind(doc),ordinaryAll=doc.querySelectorAll.bind(doc)
  const chat=page.element({chatSide:''}),conversation=page.element({paneDivider:'',layoutConversationDivider:''}),surface=page.element({canvasSurface:''})
  const bounds=(width:number)=>({left:width+10,top:0,width:2000-width-10,height:1000})
  const attrs=(node:Node,values:Record<string,string|number>)=>{for(const [name,value] of Object.entries(values))node.attrs.set(name,String(value))}
  attrs(conversation,{role:'separator','aria-orientation':'vertical','aria-valuemin':360,'aria-valuemax':720})
  let content:Node|undefined, section:Node|undefined
  const tileInputs=new Map<string,Node>()
  Object.assign(doc.defaultView!,{innerWidth:2000,innerHeight:1000})
  Object.defineProperty(doc,'querySelectorAll',{configurable:true,value:(selector:string)=> {
    if(selector==='[data-canvas-screen]')return section?[section]:[]
    if(selector==='[data-active-canvas-screen]')return [main]
    const fixture=[chat,conversation,surface,...(content?[content,...descendants(content)]:[])].filter(node=>node.isConnected&&node.matches(selector))
    return [...fixture,...Array.from(ordinaryAll(selector))]
  }})
  Object.defineProperty(doc,'querySelector',{configurable:true,value:(selector:string)=> {
    if(selector==='[data-canvas-screen]')return section??null
    if(selector==='[data-chat-side]')return chat
    if(selector==='[data-canvas-surface]')return surface
    if(selector==='[data-active-canvas-screen]')return main
    return (doc.querySelectorAll(selector)[0]??ordinaryQuery(selector))
  }})
  const ordinaryHit=doc.elementFromPoint.bind(doc)
  Object.defineProperty(doc,'elementFromPoint',{configurable:true,value:(x:number,y:number)=> {
    const candidates=[...positioned.entries()].filter(([node,r])=>node.isConnected&&x>=r.left&&x<r.left+r.width&&y>=r.top&&y<r.top+r.height)
    // For measured regions, prefer the most specific painted control; otherwise keep base fixture's hit test.
    const depth = (node: Node): number => node.parentElement ? 1 + depth(node.parentElement) : 0
    return candidates.reverse().sort((a,b)=>a[1].width*a[1].height-b[1].width*b[1].height || depth(b[0])-depth(a[0]))[0]?.[0]??ordinaryHit(x,y)
  }})
  let afterPaint:(()=>void)|undefined
  function commit() {
    const v=useView.getState(), key=v.screen==='agent'?`agent:${v.openAgent}`:v.screen
    const room=bounds(v.conversationWidth)
    place(chat,{left:0,top:0,width:v.conversationWidth,height:1000});place(conversation,{left:v.conversationWidth,top:0,width:10,height:1000});place(surface,room)
    attrs(conversation,{'aria-valuenow':v.conversationWidth})
    if(!content||main.dataset.activeCanvasScreen!==key && !(main.dataset.activeCanvasScreen?.startsWith('agent:')&&key.startsWith('agent:'))) {
      if(content)removeChildren(content)
      page.mount(key);content=page.content();section=main.querySelector('[data-canvas-screen]')!;queries(content)
      main.querySelectorAll=selector=>selector==='[data-canvas-screen]'?[section!]:[]
      section.contains=other=>other===section||Boolean(content?.contains(other))
      section.querySelector=selector=>selector===':scope > [data-ui-drive-content]'?content!:content!.querySelector(selector)
      content.dataset.uiDriveContent=v.screen;section.parentElement=surface;surface.parentElement=main
      surface.contains=other=>surface===other||section===other||Boolean(content?.contains(other))
    }
    assert.ok(section && content)
    main.dataset.activeCanvasScreen=section.dataset.canvasScreen=key
    removeChildren(content);tileInputs.clear()
    const grid=shownGridNow();place(content,room);place(section!,room)
    if(v.screen==='agent'&&v.openAgent) {
      const pane=(parent:Node,id:string,r:Rect,marker:string)=>{
        const wrapper=append(parent,{[marker]:id},r)
        const input=append(wrapper,{agentInput:id},{left:r.left+5,top:r.top+r.height-30,width:r.width-10,height:25})
        tileInputs.set(id,input)
      }
      if(grid) {
        const gridRoot=append(content,{agentGrid:''},room)
        for(const [id,r] of paneRects(room,grid))pane(gridRoot,id,r,'agentPane')
        for(const divider of dividersOf(grid)) {
          const node=append(gridRoot,{paneDivider:'',gridLine:'',layoutLine:String(divider.line??'lines'),layoutAfter:String(divider.after)},rectIn(divider.place,room))
          attrs(node,{role:'separator','aria-orientation':divider.axis==='row'?'vertical':'horizontal','aria-valuemin':0,'aria-valuemax':100,'aria-valuenow':Math.round(shareBefore(grid,divider)*100)})
        }
      } else pane(content,v.openAgent,room,'uiDriveShownAgent')
    }
    const takeover=afterPaint;afterPaint=undefined;takeover?.()
    page.changed()
  }
  let scheduled=false
  const schedule=()=> {if(scheduled)return;scheduled=true;queueMicrotask(()=>{scheduled=false;commit()})}
  afterTest(t,useView.subscribe(schedule));afterTest(t,useGrids.subscribe(schedule));commit()
  const css={escape:(value:string)=>value.replace(/[^\w-]/g,match=>`\\${match}`)}
  Object.defineProperty(globalThis,'CSS',{configurable:true,value:css});afterTest(t,()=>{Reflect.deleteProperty(globalThis,'CSS')})
  const h=(i:number)=>`job:${ids[i]}`
  const layout=async(...args:string[])=>{
    const r=await success(...args)
    assert.equal(r.windowId&&typeof r.windowId,'string');assert.equal(r.view.screen,'layout');assert.equal(r.view.visible,true)
    assert.equal(r.view.overlay,null);assert.equal(typeof r.view.layout.ref,'string')
    return r.view.layout as import('#shared/protocol/ui-drive-layout.ts').LayoutReceipt
  }
  const show=()=>layout('ui','layout','show')
  let receipt=await show()
  assert.equal(receipt.conversationWidth,460)
  assert.equal(receipt.panes.length,0)
  const mutate=async(...args:string[])=>{const before=receipt.ref;receipt=await layout(...args,'--ref',before);assert.notEqual(receipt.ref,before);return receipt}
  const agent=(...args:string[])=>mutate('agents','layout',...args)
  const ui=(...args:string[])=>mutate('ui','layout',...args)
  await ui('resize','conversation','600');assert.equal(receipt.conversationWidth,600);assert.equal(useView.getState().conversationWidth,600)
  await ui('reset','conversation');assert.equal(receipt.conversationWidth,460)
  await success('open','agent',h(0));receipt=await show();assert.deepEqual(receipt.panes.map(p=>p.agent),[h(0)])
  const first=(await success('ui','read')).view.controls
  const tab=first.find((c:{label:string})=>c.label==='Agent tab 2 (drag to split)'), target=first.find((c:{label:string})=>c.label==='Drop right of agent pane 1')
  assert.ok(tab&&target,JSON.stringify(first));await success('ui','drag',tab.ref,target.ref);receipt=await show();assert.equal(receipt.focusedAgent,h(1));assert.equal(page.activeElement(),tileInputs.get(ids[1]!));assert.deepEqual(shownGridNow()?.lines.map(l=>l.cells.map(c=>c.agent)),[[ids[0]],[ids[1]]])
  await agent('move',h(1),h(0),'left');assert.deepEqual(agentsOf(shownGridNow()!),[ids[1],ids[0]])
  await agent('swap',h(0),h(1));assert.deepEqual(agentsOf(shownGridNow()!),[ids[0],ids[1]])
  const panes=(await success('ui','read')).view.controls.filter((c:{label:string;gestures?:string[]})=>c.label.startsWith('Agent pane')&&c.gestures?.includes('drag'))
  assert.equal(panes.length,2)
  await success('ui','drag',panes[0].ref,panes[1].ref);assert.deepEqual(agentsOf(shownGridNow()!),[ids[1],ids[0]])
  await failure('ui','drag',panes[0].ref,panes[1].ref)
  const fresh=(await success('ui','read')).view.controls.filter((c:{label:string;gestures?:string[]})=>c.label.startsWith('Agent pane')&&c.gestures?.includes('drag'))
  page.overlayStack('dialog');await failure('ui','drag',fresh[0].ref,fresh[1].ref);page.overlayStack()
  receipt=await show();await agent('swap',h(0),h(1));assert.deepEqual(agentsOf(shownGridNow()!),[ids[0],ids[1]])
  await agent('focus',h(1));assert.equal(useView.getState().openAgent,ids[1]);assert.equal(receipt.focusedAgent,h(1));assert.equal(page.activeElement(),tileInputs.get(ids[1]!))
  await agent('join',h(2),h(1),'right');await agent('join',h(3),h(0),'bottom');await agent('join',h(4),h(1),'bottom');await agent('join',h(5),h(2),'bottom')
  assert.equal(receipt.panes.length,6);assert.equal(receipt.dividers.length,5)
  assert.deepEqual(shownGridNow()?.lines.map(line=>line.cells.length),[2,2,2])
  assert.equal(new Set(receipt.panes.map(p=>p.left)).size,3);assert.equal(new Set(receipt.panes.map(p=>p.top)).size,2)
  const inner=receipt.dividers.find(d=>d.line===0&&d.after===0)!
  const otherDividers=receipt.dividers.filter(d=>d.line!==0)
  await ui('resize','grid','0','0','more');assert.ok(receipt.dividers.find(d=>d.line===0&&d.after===0)!.position>inner.position);assert.equal(receipt.conversationWidth,460)
  assert.deepEqual(receipt.dividers.filter(d=>d.line!==0),otherDividers)
  await ui('reset','grid','0','0');assert.equal(receipt.dividers.find(d=>d.line===0&&d.after===0)!.position,50)
  await ui('resize','grid','outer','0','less');assert.ok(receipt.dividers.find(d=>d.line===null&&d.after===0)!.position<50)
  await ui('reset','grid','outer','0');assert.equal(receipt.dividers.find(d=>d.line===null&&d.after===0)!.position,50)
  const refuse=async(...args:string[])=>{
    const before=JSON.stringify(useGrids.getState().grids),width=useView.getState().conversationWidth
    await failure(...args,'--ref',receipt.ref)
    assert.equal(JSON.stringify(useGrids.getState().grids),before);assert.equal(useView.getState().conversationWidth,width)
    receipt=await show()
  }
  await refuse('agents','layout','join',h(6),h(2),'right') // fourth across
  await refuse('agents','layout','join',h(6),h(2),'bottom') // third down
  await refuse('agents','layout','join',h(0),h(2),'right') // duplicate
  await refuse('agents','layout','join','job:missing',h(0),'bottom')
  await refuse('agents','layout','join',name,h(0),'bottom')
  const prior=receipt.ref;await agent('separate',h(5));assert.equal(receipt.panes.length,5)
  await failure('agents','layout','focus',h(0),'--ref',prior)
  // An independently changed native width invalidates the prior observation.
  useView.getState().resizeConversation(500);await Promise.resolve()
  await failure('ui','layout','reset','conversation','--ref',receipt.ref);assert.equal(useView.getState().conversationWidth,500);receipt=await show()
  // A manual divider change while the native layout is being committed must not be reported as this request's success.
  afterPaint=()=>useView.getState().resizeConversation(520)
  await failure('ui','layout','resize','conversation','550','--ref',receipt.ref)
  assert.equal(useView.getState().conversationWidth,520);receipt=await show()
  const pane=tileInputs.get(ids[0]!)!.parentElement!, actual=positioned.get(pane)!
  place(pane,{...actual,left:actual.left+24});page.changed()
  await failure('ui','layout','show') // a store-only reading must not attest incorrect painted geometry
  commit();receipt=await show()
  page.overlayStack('dialog');await failure('agents','layout','focus',h(1),'--ref',receipt.ref);page.overlayStack();receipt=await show()
  page.overlayStack('dialog');page.overlayStack()
  await failure('agents','layout','focus',h(1),'--ref',receipt.ref);receipt=await show()
  page.document.dispatchEvent(new Event('pointerdown'))
  await failure('agents','layout','focus',h(1),'--ref',receipt.ref);receipt=await show()
  const member=receipt.ref;runs=runs.filter(row=>row.id!==ids[4]);publish()
  await failure('agents','layout','focus',h(4),'--ref',member)
  runs=ids.map(id=>({id,title:name,state:'running'} as RunSummary));publish();receipt=await show()
  // Owner loss may not act as a successful stale request even while the socket and prior DOM remain.
  const saved=store.getState();store.setState({owner:null});await failure('agents','layout','focus',h(0),'--ref',receipt.ref);store.setState(saved,true)
  receipt=await show();page.hide(true);await failure('agents','layout','focus',h(0),'--ref',receipt.ref);page.hide(false)
  connection.stop();await failure('ui','layout','show')
  assert.equal(modelCalls,0)
  assert.deepEqual(commands.filter(command=>!['routine.templates','slash.list'].includes(command)),[],'window sent no commands to start turns, wake, end or otherwise alter agent state')
  assert.deepEqual(wire.messages,initialHostState.messages)
  assert.deepEqual(runs.map(row=>[row.id,row.state]),ids.map(id=>[id,'running']))
})
