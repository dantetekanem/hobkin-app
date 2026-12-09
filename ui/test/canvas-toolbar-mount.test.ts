import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { PanelButton } from '../src/features/canvas-panel/PanelButton.tsx'
import { SavedNoteRow, DidNotShow } from '../src/features/canvas-panel/CanvasNotes.tsx'
import { CanvasToolbarContext, inspectCanvasToolbar, useCanvasToolbar } from '../src/features/canvas-panel/toolbar.tsx'
import type { CanvasControl } from '../../packages/hobkin/src/cli/canvas-window-contract.mjs'
import { mountView } from './view-draws.ts'

test('actual mounted React Canvas controls register only their explicit handler and remove it on exit', async()=>{
  const scope={owner:'main',key:'exact-content'}, calls:string[]=[]
  const globals=Object.fromEntries(["window","IS_REACT_ACT_ENVIRONMENT"].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  const mount=await mountView(()=>createElement(CanvasToolbarContext.Provider,{value:scope},
    createElement('div',null,
      createElement(PanelButton,{label:'Back',canvasAction:'back',disabled:true,onClick:()=>calls.push('bad'),children:null}),
      createElement(PanelButton,{label:'Reload',canvasAction:'reload',onClick:()=>calls.push('reload'),children:null}),
      createElement(SavedNoteRow,{note:{path:'/saved/drawing'},onOpen:()=>calls.push('bad external')}),
      createElement(DidNotShow,{url:'https://example.invalid',onOpenInBrowser:()=>calls.push('bad external')}))))
  const status=()=>inspectCanvasToolbar({kind:'canvas-toolbar',op:'status',owner:'main'},'main',scope.key,()=>true,()=>true)
  try {
    const first=status();assert.ok(typeof first==='object');assert.equal(first.controls.find(x=>x.id==='back')?.state,'disabled');assert.equal(first.controls.find(x=>x.id==='saved-open')?.state,'handoff')
    const act=(control:'reload'|'saved-open'|'fallback'|'back',revision:string)=>inspectCanvasToolbar({kind:'canvas-toolbar',op:'action',owner:'main',revision,control},'main',scope.key,()=>true,()=>true)
    assert.equal(act('back',first.revision),'unavailable');assert.equal(typeof act('saved-open',first.revision),'object');assert.equal(typeof act('fallback',first.revision),'object');assert.deepEqual(calls,[])
    assert.equal(typeof act('reload',first.revision),'object');assert.equal(act('reload',first.revision),'stale');assert.deepEqual(calls,['reload'])
  } finally {
    await mount.unmount()
    for(const [key,descriptor] of Object.entries(globals)) {if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)}
  }
  const last=status();assert.ok(typeof last==='object'&&last.controls.every(x=>x.state==='unavailable'))
})


test('registered toolbar callbacks are revision-qualified and external handoffs have no effects', async()=>{
  const scope={owner:'main',key:'toolbar-table'}, calls:CanvasControl[]=[]
  const controls=['reload','save','close','external','back','forward','release'] as const
  function FixtureButton({control}:{control:CanvasControl}) {
    const ref=useCanvasToolbar(control,()=>calls.push(control))
    return createElement('button',{ref})
  }
  const globals=Object.fromEntries(["window","IS_REACT_ACT_ENVIRONMENT"].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  const mount=await mountView(()=>createElement(CanvasToolbarContext.Provider,{value:scope},...controls.map(control=>createElement(FixtureButton,{key:control,control}))))
  const status=()=>inspectCanvasToolbar({kind:'canvas-toolbar',op:'status',owner:'main'},'main',scope.key,()=>true,()=>true)
  try {
    for(const control of controls) {
      const first=status();assert.ok(typeof first==='object')
      assert.equal(first.controls.find(x=>x.id===control)?.state,control==='external'?'handoff':'enabled')
      const action={kind:'canvas-toolbar',op:'action',owner:'main',revision:first.revision,control} as const
      const count=calls.length
      const expired=inspectCanvasToolbar(action,'main',scope.key,()=>true,()=>false);assert.equal(expired,'stale');assert.equal(calls.length,count)
      const result=inspectCanvasToolbar(action,'main',scope.key,()=>true,()=>true)
      assert.ok(typeof result==='object');assert.deepEqual(result.receipt,{control,status:control==='external'?'human-handoff':'dispatched'})
      if(control==='external')assert.equal(calls.length,count)
      else {assert.equal(calls.length,count+1);assert.equal(calls.at(-1),control);assert.equal(inspectCanvasToolbar(action,'main',scope.key,()=>true,()=>true),'stale')}
    }
    assert.deepEqual(calls,['reload','save','close','back','forward','release'])
    const first=status();assert.ok(typeof first==='object');assert.equal(first.controls.find(x=>x.id==='take')?.state,'unavailable')
  } finally {
    await mount.unmount()
    for(const [key,descriptor] of Object.entries(globals)) {if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)}
  }
})
