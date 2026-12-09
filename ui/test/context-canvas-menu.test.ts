import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canvasMenuControls, chooseCanvasMenu } from '../src/app/context-menu-rows.ts'
import { canvasKey } from '../src/features/canvas-panel/rules.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useCanvasBoards } from '../src/features/canvas-panel/store.ts'
import { useView } from '../src/app/view-store.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import type { CanvasState } from '#shared/protocol/canvas.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'

test('Canvas lens only publishes the exact rendered live title and toolbar rows, not stale or covered controls',()=>{
  const page=mountedPage(),host=hostStore.getState(),boards=useCanvasBoards.getState(),view=useView.getState()
  const canvas:CanvasState={open:true,url:'https://fixture.invalid/drawing',title:'Twin',kind:'drawing',revision:1}
  hostStore.setState({canvas,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...host.snapshot,connection:'connected'}})
  useCanvasBoards.setState({boards:{},dev:null});useView.setState({screen:'canvas',previewFrom:null,previewReturn:null})
  const group=page.element({canvasControls:'main',nativeCanvasKey:canvasKey(canvas)})
  const title=page.element({nativeCanvasMenu:'focus'}), reload=page.element({nativeCanvasMenu:'reload'}), external=page.element({nativeCanvasMenu:'external'}), close=page.element({nativeCanvasMenu:'close'}), bogus=page.element({nativeCanvasMenu:'send'})
  for(const row of [title,reload,external,close,bogus])row.parentElement=group
  const root=page.element();root.querySelectorAll=()=>[title,reload,external,close,bogus];close.disabled=true
  const element=(node:object)=>node as HTMLElement
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node
  const hit=(node:HTMLElement)=>node!==element(external)
  try{
    const controls=canvasMenuControls(element(root),drawn,hit)
    assert.deepEqual(controls.map(row=>[row.label,row.gestures]),[['Twin',['choose']],['Reload',[]],['Close the canvas',[]]])
    const before:UiDriveObservation={screen:'canvas',routeKey:'canvas',owner:element(root),visible:true,focus:null,overlay:null,overlayStack:[],selection:null,surface:'menu',menu:'canvas',controls:[],canvasWindowClear:true}
    assert.equal(chooseCanvasMenu(controls[1]!,before,element(root),page.document,drawn,hit),undefined,'dedicated toolbar operation cannot be chosen generically')
    const twin=page.element({nativeCanvasMenu:'focus'});twin.parentElement=group;root.querySelectorAll=()=>[title,twin,reload,external,close,bogus]
    assert.equal(canvasMenuControls(element(root),drawn,hit).some(row=>row.label==='Twin'),false,'ambiguous title is not offered')
    assert.equal(chooseCanvasMenu(controls[0]!,before,element(root),page.document,drawn,hit),undefined)
    root.querySelectorAll=()=>[title,reload,close];hostStore.setState({canvas:{...canvas,revision:2}})
    assert.deepEqual(canvasMenuControls(element(root),drawn,hit),[],'outgoing revision does not describe the new board')
    assert.equal(chooseCanvasMenu(controls[0]!,before,element(root),page.document,drawn,hit),undefined)
    useView.setState({screen:'home'});const pill=page.element({nativeCanvasMenu:'open',nativeCanvasKey:canvasKey(canvas)})
    root.querySelectorAll=()=>[pill];hostStore.setState({canvas})
    assert.deepEqual(canvasMenuControls(element(root),drawn,hit).map(row=>[row.label,row.gestures]),[['Twin',['choose']]])
    const web={...canvas,kind:'page' as const};hostStore.setState({canvas:web});pill.dataset.nativeCanvasKey=canvasKey(web)
    assert.deepEqual(canvasMenuControls(element(root),drawn,hit).map(row=>[row.label,row.gestures]),[['Twin',[]]],'a web Canvas pill is visible but uses the dedicated surface route')
  } finally {hostStore.setState(host,true);useCanvasBoards.setState(boards,true);useView.setState(view,true)}
})
