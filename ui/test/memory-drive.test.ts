import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isMemoryDriveAction, matchesMemoryDrive, parseMemoryDrive } from '../../packages/hobkin/src/cli/memory-drive-contract.mjs'
import { createMemoryHandoffs, focusMemoryControl, focusMemoryEditor, focusMemoryMenu, focusMemoryNew } from '../src/features/memory/drive-handoffs.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import type { MemoryEntry } from '#shared/protocol/memory.ts'

const entry: MemoryEntry = {name:'fixture-memory',kind:'user',version:'v1',description:'Synthetic fact',text:'Synthetic words'}
test('strict route parsing preserves scoped headless memory commands and cannot carry drafts',()=>{
  assert.equal(parseMemoryDrive('memory',['get','fixture-memory']),undefined)
  assert.equal(parseMemoryDrive('memory',['now','show']),undefined)
  assert.deepEqual(parseMemoryDrive('open',['memory','--kind','date','--json']),{action:{kind:'memory-drive',op:'open',filter:'date'},json:true})
  assert.throws(()=>parseMemoryDrive('open',['memory','--name','fixture-memory','--name','other']))
  assert.equal(isMemoryDriveAction({kind:'memory-drive',op:'edit',receipt:'a'.repeat(32),text:'not allowed'}),false)
})
test('public exact receipts are version and instance bound; only user-issued receipts may target unkept rows',()=>{
  let memory = entry, change:string|undefined
  let stamp = 's1'
  const mount={}
  const model=createMemoryHandoffs(()=>({mount,stamp,rows:[{memory,change,forgotten:false}],dirty:false}),()=> 'a'.repeat(32))
  const receipt=model.issue('fixture-memory',false)!
  assert.equal(model.resolve(receipt,'edit')?.memory,entry)
  assert.equal(model.resolve(receipt,'keep'),undefined)
  memory={...entry,version:'v2'}
  assert.equal(model.resolve(receipt,'edit'),undefined)
  memory={...entry,unconfirmed:true}
  assert.equal(model.issue('fixture-memory',false),undefined)
  const offered=model.issue('fixture-memory',true)!
  assert.ok(model.resolve(offered,'keep'))
  stamp='s2'
  assert.equal(model.resolve(offered,'keep'),undefined)
  memory={...entry,private:true}
  assert.equal(model.issue('fixture-memory',true),undefined)
  assert.equal(model.issue('fixture-memory',false),model.issue('absent-memory',false),'private and absent are indistinguishable')
  change='c1';memory=entry
  const undo=model.issue('fixture-memory',true)!
  assert.ok(model.resolve(undo,'undo'))
  change='c2'
  assert.equal(model.resolve(undo,'undo'),undefined)
})
test('dirty and remounted pages invalidate receipts, forgotten receipts target only Undo',()=>{
  let isDirty=false, mount={}, forgotten=false
  const model=createMemoryHandoffs(()=>({mount,stamp:'s1',rows:[{memory:entry,change:'c1',forgotten}],dirty:isDirty}),()=> 'b'.repeat(32))
  const receipt=model.issue(entry.name,false)!
  isDirty=true
  assert.equal(model.resolve(receipt,'edit'),undefined)
  assert.equal(model.resolve(receipt,'edit','different-row'),undefined)
  assert.ok(model.resolve(receipt,'edit',entry.name),'only the exact mounted draft target can resolve its existing public receipt')
  assert.equal(model.issue(entry.name,true),undefined)
  isDirty=false;mount={}
  assert.equal(model.resolve(receipt,'edit'),undefined)
  forgotten=true
  assert.equal(model.issue(entry.name,false),undefined)
  const undo=model.issue(entry.name,true)!
  assert.equal(model.resolve(undo,'edit'),undefined)
  assert.ok(model.resolve(undo,'undo'))
})
test('mounted control focus refuses a private/stale/replaced row without reading text or clicking',()=>{
  let focused=0,scrolled=0,privateRow=false,version='v1',covered=false,change='c1'
  const owner={activeElement:undefined as unknown,elementFromPoint:()=>covered?null:button}
  const button={isConnected:true,matches:()=>false,closest:()=>null,getClientRects:()=>[{}],getBoundingClientRect:()=>({left:0,right:10,top:0,bottom:10}),ownerDocument:owner,contains:(node:unknown)=>node===button,scrollIntoView:()=>{scrolled++},focus:()=>{focused++;owner.activeElement=button}}
  const row={isConnected:true,getAttribute:(key:string)=>(({ 'data-memory':entry.name,'data-memory-private':String(privateRow),'data-memory-version':version,'data-memory-change':change } as Record<string,string>)[key]??null),querySelectorAll:()=>[button]}
  const root={querySelectorAll:()=>[row]} as unknown as HTMLElement
  const target={memory:entry,change:'c1',forgotten:false}
  assert.equal(focusMemoryControl(root,target,'[data-memory-undo] button',()=>true),true)
  assert.deepEqual([focused,scrolled],[1,1])
  change='c2';assert.equal(focusMemoryControl(root,target,'[data-memory-undo] button',()=>true),false)
  change='c1';version='v2';assert.equal(focusMemoryControl(root,target,'[data-memory-undo] button',()=>true),false)
  version='v1';privateRow=true;assert.equal(focusMemoryControl(root,target,'[data-memory-undo] button',()=>true),false)
  privateRow=false;covered=true;assert.equal(focusMemoryControl(root,target,'[data-memory-undo] button',()=>true),false)
  assert.equal(focused,1,'never activate or focus the stale/covered destination')
})
test('receipt schema excludes memory name, private fields and drafts',()=>{
  const action={kind:'memory-drive',op:'edit',receipt:'a'.repeat(32)}
  const receipt={op:'edit',status:'human-handoff',receipt:'a'.repeat(32),private:false}
  const view={screen:'memory',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],memoryDrive:receipt}
  assert.equal(matchesMemoryDrive(action,view),true)
  assert.equal(matchesMemoryDrive(action,{...view,memoryDrive:{...receipt,description:'leaked draft'}}),false)
  assert.equal(matchesMemoryDrive(action,{...view,memoryDrive:{...receipt,private:true}}),false)
  assert.equal(matchesMemoryDrive(action,{...view,overlayStack:['dialog']}),false)
  assert.equal(matchesMemoryDrive(action,{...view,privateRows:1}),false)
  assert.equal(matchesMemoryDrive({kind:'memory-drive',op:'open',filter:'now'},{...view,memoryDrive:{op:'open',status:'revealed',private:false,filter:'past'}}),false)
})

test('exact native control grammar preserves headless forget and closed handoff receipts',()=>{
  const receipt='a'.repeat(32)
  assert.equal(parseMemoryDrive('memory',['forget','fixture-memory']),undefined)
  assert.deepEqual(parseMemoryDrive('memory',['control','new']),{action:{kind:'memory-drive',op:'control',control:'new'},json:false})
  assert.deepEqual(parseMemoryDrive('memory',['control','until','new']),{action:{kind:'memory-drive',op:'control',control:'until',target:'new'},json:false})
  assert.throws(()=>parseMemoryDrive('memory',['control','share',receipt]))
  assert.throws(()=>parseMemoryDrive('memory',['control','copy-name','fixture-memory']))
  assert.throws(()=>parseMemoryDrive('memory',['control','forget','new']))
  assert.equal(isMemoryDriveAction({kind:'memory-drive',op:'control',control:'save',target:receipt,draft:'no'}),false)
  const action={kind:'memory-drive',op:'control',control:'copy-name',target:receipt}
  const result={op:'control',control:'copy-name',target:receipt,status:'human-handoff',private:false}
  const view={screen:'memory',revision:1,visible:true,focus:'overlay',overlay:'menu',overlayStack:['menu'],selection:null,memoryDrive:result}
  assert.equal(matchesMemoryDrive(action,view),true)
  assert.equal(matchesMemoryDrive(action,{...view,overlayStack:['menu','dialog']}),false)
  assert.equal(matchesMemoryDrive(action,{...view,memoryDrive:{...result,name:'fixture-memory'}}),false)
})

test('mounted exact New, menu and expiry controls only scroll and focus, never activate',()=>{
  const owner={activeElement:undefined as unknown,elementFromPoint:()=>owner.hit,hit:null as unknown}
  const focused:string[]=[]
  const control=(label:string)=>({isConnected:true,matches:()=>false,closest:()=>null,getClientRects:()=>[{}],getBoundingClientRect:()=>({left:0,right:10,top:0,bottom:10}),ownerDocument:owner,contains:(node:unknown)=>node===target(label),scrollIntoView:()=>{owner.hit=target(label)},focus:()=>{focused.push(label);owner.activeElement=target(label)},click:()=>assert.fail('no activation'),get value(){return assert.fail('no input read')}})
  const newButton=control('new'), until=control('until'),clear=control('clear'),copy=control('copy'),forget=control('forget')
  const target=(label:string)=>({new:newButton,until,clear,copy,forget}[label])
  const asElement=(value:object)=>value as unknown as HTMLElement
  let privateDraft=false,privateRow=false,version='v1',popupId='popup',mount=true,hasClear=true
  const editor={getAttribute:()=>String(privateDraft),querySelectorAll:(marker:string)=>marker==='[data-memory-until]'?[until]:marker==='[data-memory-clear]'&&hasClear?[clear]:[]}
  const trigger={getAttribute:()=>popupId}
  const row={isConnected:true,getAttribute:(key:string)=>({'data-memory':entry.name,'data-memory-private':String(privateRow),'data-memory-version':version}[key]??null),querySelectorAll:(marker:string)=>marker==='[data-memory-editor]'?[editor]:marker==='[data-memory-more][aria-expanded="true"]'?[trigger]:[]}
  const popup={isConnected:true,id:'popup',matches:()=>true,querySelectorAll:(marker:string)=>marker==='[data-memory-copy-name]'?[copy]:marker==='[data-memory-forget]'?[forget]:[]}
  const root={querySelectorAll:(marker:string)=>marker==='[data-memory]'?[row]:marker==='[data-memory-new]'?[newButton]:marker==='[data-memory-new-editor] [data-memory-editor]'?[editor]:[]}
  const offer={memory:entry,forgotten:false},valid=()=>mount
  assert.equal(focusMemoryNew(asElement(root),valid),true)
  assert.equal(focusMemoryMenu(asElement(root),offer,asElement(popup),'copy-name',valid),true)
  assert.equal(focusMemoryMenu(asElement(root),offer,asElement(popup),'forget',valid),true)
  assert.equal(focusMemoryEditor(asElement(root),offer,'until',valid),true)
  assert.equal(focusMemoryEditor(asElement(root),undefined,'clear',valid),true)
  popupId='other';assert.equal(focusMemoryMenu(asElement(root),offer,asElement(popup),'copy-name',valid),false)
  hasClear=false;assert.equal(focusMemoryEditor(asElement(root),undefined,'clear',valid),false)
  version='v2';assert.equal(focusMemoryEditor(asElement(root),offer,'until',valid),false)
  version='v1';privateDraft=true;assert.equal(focusMemoryEditor(asElement(root),offer,'until',valid),false)
  privateDraft=false;privateRow=true;assert.equal(focusMemoryMenu(asElement(root),offer,asElement(popup),'forget',valid),false)
  privateRow=false;mount=false;assert.equal(focusMemoryEditor(asElement(root),offer,'until',valid),false)
  assert.deepEqual(focused,['new','copy','forget','until','clear'])
})


test('controller permits only the proven human-open menu and refuses a replaced owner',async()=>{
  const token='a'.repeat(32), owner={}, popup={} as HTMLElement
  let state:UiDriveObservation={screen:'memory',routeKey:'memory',owner,visible:true,focus:'overlay',overlay:'menu',overlayStack:['menu'],selection:null,controls:[],memoryMenu:popup}
  let calls=0, replace=false
  const drive=createUiDrive({observe:()=>state,currentScreen:()=>state.screen,navigate:()=>assert.fail('no navigation'),subscribeView:()=>()=>{},wait:async()=>{},memoryDrive:async(action,mayAct,menu)=>{
    calls++
    assert.equal(menu,popup)
    assert.ok(mayAct())
    assert.equal(action.op,'control')
    if(replace)state={...state,owner:{}}
    return {op:'control',control:'copy-name',target:token,status:'human-handoff',private:false}
  }})
  const exact={kind:'memory-drive',op:'control',control:'copy-name',target:token} as const
  const landed=await drive.run(exact)
  assert.ok(landed.ok)
  assert.equal(matchesMemoryDrive(exact,landed.view),true)
  assert.equal((await drive.run({kind:'memory-drive',op:'privacy',receipt:token})).ok,false)
  state={...state,surface:'context-menu',menu:'context'}
  const projected=await drive.run(exact)
  assert.ok(projected.ok);assert.equal(matchesMemoryDrive(exact,projected.view),true)
  state={...state,memoryMenu:undefined}
  assert.equal((await drive.run(exact)).ok,false,'context projection cannot substitute for exact native popup')
  state={...state,memoryMenu:popup,overlayStack:['menu','dialog'],overlay:'dialog'}
  assert.equal((await drive.run(exact)).ok,false)
  assert.equal(calls,2)
  state={...state,memoryMenu:popup,overlayStack:['menu'],overlay:'menu'}
  replace=true
  assert.equal((await drive.run(exact)).ok,false)
  assert.equal(calls,3)
  drive.dispose()
})
