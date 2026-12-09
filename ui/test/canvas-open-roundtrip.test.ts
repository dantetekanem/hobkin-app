import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { CanvasState } from '#shared/protocol/canvas.ts'
import { canvasKey } from '../src/features/canvas-panel/rules.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import type { UiDriveView } from '#shared/protocol/ui-drive.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('CLI focuses only exact mounted existing Canvas content through a scripted host', { timeout: 60000 }, async t => {
  const temp = temporaryDirectory(t), home = join(temp, 'home')
  let modelCalls = 0
  const host = await hostFor(t, { root:home, keychain:false, integrationFolder:[], scripted:{reply:() => {modelCalls++; return {text:'Fixture'}}} })
  const page = mountedPage()
  for (const [key, value] of [['location', {search:''}], ['MutationObserver', page.Observer]] as const) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {configurable:true,value})
    afterTest(t, () => { if (prior) Object.defineProperty(globalThis,key,prior); else Reflect.deleteProperty(globalThis,key) })
  }
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  // toggleMind reads the browser's current keyboard owner, rather than the drive's document.
  for (const [key, value] of [['document', page.document], ['HTMLElement', class FixtureElement {}]] as const) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    afterTest(t, () => { if (prior) Object.defineProperty(globalThis,key,prior); else Reflect.deleteProperty(globalThis,key) })
  }
  const { useGrids } = await import('../src/app/grid-store.ts')
  const grids = useGrids.getState(); afterTest(t,()=>useGrids.setState(grids,true)); useGrids.setState({grids:[]})
  const previous = [hostStore.getState(), useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState()] as const
  afterTest(t, () => {hostStore.setState(previous[0],true); useView.setState(previous[1],true); useSetup.setState(previous[2],true); useTour.setState(previous[3],true); useVoice.setState(previous[4],true)})
  hostStore.setState(initialHostState,true)
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[],previewFrom:null,previewReturn:null}); useSetup.setState({open:false}); useTour.setState({open:false}); useVoice.setState({open:false})
  const at = '2026-11-30T00:00:00Z'
  const durable: HobkinSummary = {id:'aabbccdd',title:'Twin',cwd:temp,engine:{kind:'pi',model:'fixture/model',effort:'medium'},state:'waiting',turns:3,run:null,last:null,waiting:{since:at,seen:true},createdAt:at}
  const job = {id:'job-existing',title:durable.title,state:'running'} as RunSummary
  // The scripted host really owns the window connection. Inject inert fixture inventory in its
  // window snapshot; launching a job or asking an agent is not part of this journey.
  let hobkins = [durable, {...durable,id:'eeff0011'}], runs = [job]
  const mainBoard: CanvasState = {open:true,url:'https://fixture.invalid/main',title:'Twin',kind:'drawing',revision:1}
  const firstBoard: CanvasState = {...mainBoard,url:'https://fixture.invalid/first',kind:'page',revision:2}
  const secondBoard: CanvasState = {...mainBoard,url:'https://fixture.invalid/second',revision:3}
  let canvases: Record<string, CanvasState> = {aabbccdd:firstBoard,eeff0011:secondBoard}
  let hostState = initialHostState
  const apply = () => hostStore.setState({...hostState,canvas:mainBoard,canvases,snapshot:{...hostState.snapshot,hobkins,runs}},true)
  let ready!: () => void
  const live = new Promise<void>(resolve => {ready=resolve})
  const update = (state: typeof initialHostState) => {hostState=state; apply(); if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected') ready()}
  const connection = new HostConnection({discover:async () => ({url:host.url,token:host.token}),createSocket:url => new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:message=>update(applyHostMessage(hostState,message)),onLink:link=>update(applyLink(hostState,link)),createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop())
  connection.start()
  const timer = setTimeout(ready,5000)
  try {await live; assert.ok(isLive(hostState) && hostState.snapshotReady)} finally {clearTimeout(timer)}
  let geometryHook: (() => void) | undefined
  let staleOnCommit = false, removeOnCommit = false, covered = false, noMount = false, wrongOwner = false, hidden = false, native = false, dropOwner = false
  const baseQuery = page.document.querySelectorAll.bind(page.document)
  const attach = (route:string) => {
    Object.defineProperty(page.document,'querySelectorAll',{configurable:true,value:baseQuery})
    page.mount(route)
    if (route !== 'canvas' && !route.startsWith('agent:')) return
    if (noMount) return
    const root = page.content(), section = root.parentElement!, room = page.element({canvasSurface:''})
    section.parentElement = room
    const id = route === 'canvas' ? 'main' : route.slice('agent:hobkin:'.length)
    const boardState = id === 'main' ? mainBoard : canvases[id]
    if (!boardState) return
    const key = canvasKey(staleOnCommit ? {...boardState, revision:999} : boardState)
    const board = page.element({canvasBoard:wrongOwner ? 'ffffffff' : id,canvasKind:boardState.kind ?? 'page',canvasContent:key})
    if (hidden) board.attrs.set('hidden','')
    board.parentElement = id === 'main' ? root : room
    const originalRootContains = root.contains, originalSectionContains = section.contains
    root.contains = node => id === 'main' && node === board || originalRootContains(node)
    section.contains = node => id === 'main' && node === board || originalSectionContains(node)
    room.querySelectorAll = selector => selector === '[data-canvas-board]' ? [board] : []
    const dimensions = (node: typeof board,left:number,top:number,right:number,bottom:number) => {
      const read=node.getBoundingClientRect
      node.getBoundingClientRect=()=>{read(); if (node === board) geometryHook?.(); return {left,top,right,bottom,width:right-left,height:bottom-top}}
    }
    dimensions(room,0,0,100,100); dimensions(section,0,0,id==='main'?100:50,100); dimensions(board,id==='main'?0:50,10,100,100)
    if (covered) dimensions(board,30,10,100,100)
    if (native) {
      const nativeArea=page.element({canvasBrowserArea:''}); nativeArea.parentElement=board
      Object.defineProperty(page.document,'querySelectorAll',{configurable:true,value:(selector:string)=>selector==='[data-canvas-browser-area]'?[nativeArea]:baseQuery(selector)})
    }
    if (dropOwner) hostStore.setState({owner:null})
    if(removeOnCommit) {canvases={...canvases,aabbccdd:{...firstBoard,revision:77}}; apply()}
    page.changed()
  }
  afterTest(t,useView.subscribe((next,previous)=>{
    if (next.screen === previous.screen && next.openAgent === previous.openAgent) return
    queueMicrotask(()=>attach(next.screen==='agent'?`agent:${next.openAgent}`:next.screen))
  }))
  const run = (handle:string) => new Promise<{status:number|null,out:string,err:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'open','canvas','--owner',handle,'--json','--home',home],{cwd:temp,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH ?? ''},stdio:['ignore','pipe','pipe']})
    let out='',err=''; child.stdout.on('data',chunk=>{out+=chunk}); child.stderr.on('data',chunk=>{err+=chunk}); child.on('error',reject); child.on('close',status=>resolve({status,out,err}))
  })
  const opened=async (handle:string,owner:string,route:string)=>{
    const result=await run(handle); assert.equal(result.status,0,result.err)
    assert.ok(!result.out.includes(host.token) && !result.out.includes('fixture.invalid'))
    const {view}=JSON.parse(result.out) as {view:UiDriveView}
    assert.equal(view.selection,handle==='main:main'?'main':handle)
    assert.deepEqual(view.selectedEntity,{kind:'canvas',id:view.selection}); assert.equal(view.focus,'canvas')
    assert.equal(page.mounted(),route); assert.equal((page.activeElement() as {dataset: Record<string,string>}).dataset.canvasBoard,owner)
  }
  const refused=async (handle:string)=>{const result=await run(handle); assert.notEqual(result.status,0,result.out); assert.equal(result.out,''); assert.ok(!result.err.includes(host.token))}
  const turns=()=>({durables:hostStore.getState().snapshot.hobkins?.map(row=>[row.id,row.turns]),mainMessages:hostState.messages.map(row=>row.id),modelCalls})
  const before=turns(), beforeBoard=JSON.stringify([hostStore.getState().canvas,hostStore.getState().canvases])
  await opened('main:main','main','canvas')
  native=true
  await opened('durable:aabbccdd','aabbccdd','agent:hobkin:aabbccdd')
  await opened('durable:aabbccdd','aabbccdd','agent:hobkin:aabbccdd')
  await refused('main') // The other native surface is never bypassed.
  page.dialog(true); await refused('durable:aabbccdd'); page.dialog(false)
  native=false; attach('agent:hobkin:aabbccdd')
  await opened('durable:eeff0011','eeff0011','agent:hobkin:eeff0011')
  await refused('Twin'); await refused('job:job-existing'); await refused('durable:ffffffff')
  assert.equal(page.mounted(),'agent:hobkin:eeff0011')
  page.dialog(true); await refused('main'); page.dialog(false)
  page.hide(true); await refused('main'); page.hide(false)
  assert.equal(JSON.stringify([hostStore.getState().canvas,hostStore.getState().canvases]),beforeBoard)
  staleOnCommit=true; await refused('main'); staleOnCommit=false
  attach('canvas'); await opened('main','main','canvas')
  covered=true; await refused('durable:aabbccdd'); covered=false
  attach('agent:hobkin:aabbccdd'); await opened('durable:aabbccdd','aabbccdd','agent:hobkin:aabbccdd')
  noMount=true; await refused('main'); noMount=false
  attach('canvas'); await opened('main','main','canvas')
  wrongOwner=true; await refused('durable:eeff0011'); wrongOwner=false
  attach('agent:hobkin:eeff0011'); await opened('durable:eeff0011','eeff0011','agent:hobkin:eeff0011')
  hidden=true; await refused('main'); hidden=false
  attach('canvas'); await opened('main','main','canvas')
  dropOwner=true; await refused('durable:aabbccdd'); dropOwner=false; apply()
  await opened('main','main','canvas')
  removeOnCommit=true; await refused('durable:aabbccdd'); removeOnCommit=false
  canvases={...canvases,aabbccdd:{...firstBoard,open:false}}; apply(); await refused('durable:aabbccdd')
  assert.deepEqual(turns(),before)

  // Exercise the authenticated socket boundary on an already-mounted board. Expiry
  // happens synchronously in its geometry read (not on a queued abort timer).
  useView.getState().openCanvasPlace(); await Promise.resolve(); attach('canvas')
  const focusBefore = page.focusCalls(), activeBefore = page.activeElement()
  const sent: string[] = []
  const socket: SocketLike = {onopen:null,onmessage:null,onclose:null,onerror:null,send: text=>sent.push(text),close(){}}
  const direct = new HostConnection({discover:async()=>({url:'ws://127.0.0.1:1',token:'fixture'}),createSocket:()=>socket,onMessage(){},onLink(){},createUiDrive:()=>createMountedUiDrive(page.document)})
  direct.start(); await new Promise(resolve=>setImmediate(resolve))
  assert.ok(socket.onmessage)
  const receive = (message: unknown) => socket.onmessage?.({data:JSON.stringify(message)})
  receive({type:'hello',protocol:1,home,owner:{state:'live'}})
  const clock = Date.now, expiresAt = clock()+1500
  let geometryReads = 0
  try {
    geometryHook=()=>{geometryReads++; Date.now=()=>expiresAt+1}
    receive({type:'ui-request',id:'mounted-expiry',home,windowId:'fixture-window',expiresAt,action:{kind:'shell',op:'open-target',target:'canvas',id:'main'}})
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    assert.ok(geometryReads > 0, 'deadline advanced inside board geometry')
    assert.equal(page.focusCalls(),focusBefore,'expired geometry must not focus the board')
    assert.equal(page.activeElement(),activeBefore)
    assert.deepEqual(sent.map(text=>JSON.parse(text)).map(receipt=>[receipt.id,receipt.error?.code]),[['mounted-expiry','timeout']])
  } finally {geometryHook=undefined; Date.now=clock; direct.stop()}
})
