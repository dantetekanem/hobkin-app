import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { parseUiDrive } from 'hobkin/src/cli/ui-drive.mjs'
import { matchesModelPickerView, type ModelPickerReceipt } from 'hobkin/src/cli/model-picker-window-contract.mjs'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { bindModelPicker, openModelPicker, type PickerState } from '../src/features/tiers/picker-window.ts'
import { filterModels, type ModelChoice } from '#shared/tiers/tiers.ts'

const catalog:ModelChoice[]=[
  {id:'alpha/old',provider:'Alpha',name:'Starter',efforts:['low']},
  {id:'alpha/shared',provider:'Alpha',name:'Shared',efforts:['low']},
  {id:'beta/shared',provider:'Beta',name:'Shared',efforts:['low']},
]
const saved=Object.fromEntries(['lead','fast','mid','high','max'].map(target=>[target,{model:'alpha/old',effort:'low'}])) as PickerState['saved']
function mounted(){
  const root={isConnected:true} as HTMLElement, owner={}
  let covered=false, clock=0, calls=0
  let state:PickerState={draft:'draft-a',revision:1,generation:1,target:null,search:'',highlight:null,options:[],values:structuredClone(saved),saved,activeLead:{...saved.lead}}
  const clear=()=>{state={...state,target:null,search:'',options:[],highlight:null}}
  const renderFilter=()=>{const options=filterModels(catalog,state.search).map(model=>model.id);state={...state,options,highlight:options[0]??null}}
  const cleanup=bindModelPicker(root,{state:()=>state,act:action=>{
    calls++;state={...state,revision:state.revision+1}
    if(action.op==='target'){state.target=action.target;renderFilter()}
    if(action.op==='search'){state.search=action.search;renderFilter()}
    if(action.op==='highlight')state.highlight=action.model
    if(action.op==='choose'){state.values={...state.values,[action.target]:{model:action.model,effort:'low'}};clear()}
    if(action.op==='back')clear()
    if(action.op==='cancel'){Object.assign(root,{isConnected:false});cleanup()}
  }})
  const page={querySelectorAll:()=>root.isConnected?[root]:[]} as unknown as Document
  const observe=():UiDriveObservation=>({screen:'home',owner,routeKey:'home',visible:true,focus:null,overlay:root.isConnected?'dialog':null,overlayStack:root.isConnected?covered?['dialog','dialog']:['dialog']:[],selection:null,controls:[]})
  const drive=createUiDrive({observe,currentScreen:()=> 'home',navigate:()=>assert.fail('No navigation'),subscribeView:()=>()=>{},now:()=>clock,wait:async()=>{clock+=1000},modelPicker:(action,before,mayAct)=>openModelPicker(action,before,page,()=>true,mayAct)})
  return {drive,state:()=>state,calls:()=>calls,cover:()=>{covered=true},refresh:()=>{state={...state,generation:state.generation+1,revision:state.revision+1}},close:()=>drive.dispose()}
}
const guard=(r:PickerState)=>['--draft',r.draft,'--revision',String(r.revision),'--generation',String(r.generation)]
test('public picker parser/native adapter accepts exact lead or tier; highlights duplicate labels by qualified id, then discards only draft',async()=>{
  const f=mounted()
  try {
    async function run(args:string[],expected=true,seen?:PickerState){
      const parsed=parseUiDrive('models',['picker',...args,...(seen?guard(seen):[]),'--json']);assert.ok(parsed&&'action' in parsed)
      const result=await f.drive.run(parsed.action)
      assert.equal(result.ok,expected,JSON.stringify(result))
      if(result.ok){assert.equal(matchesModelPickerView(parsed.action,result.view),true);return result.view.modelPicker!}
    }
    const status=(await run(['status']))!
    let r=(await run(['target','mid'],true,status))!
    await run(['search','lead','shared'],false,r)
    r=(await run(['search','mid','Shared'],true,r))!
    assert.deepEqual(r.options,['alpha/shared','beta/shared'])
    await run(['choose','mid','alpha/old'],false,r)
    r=(await run(['highlight','mid','beta/shared'],true,r))!;assert.equal(r.highlight,'beta/shared');assert.deepEqual(r.values,saved)
    r=(await run(['back','mid'],true,r))!;assert.equal(r.target,null);assert.deepEqual(r.values,saved)
    r=(await run(['target','mid'],true,r))!
    r=(await run(['choose','mid','beta/shared'],true,r))!
    assert.equal(r.chosenTarget,'mid');assert.deepEqual(r.values.mid,{model:'beta/shared',effort:'low'});assert.deepEqual(r.values.lead,saved.lead)
    r=(await run(['target','high'],true,r))!;r=(await run(['back','high'],true,r))!
    assert.equal(r.values.mid.model,'beta/shared');assert.deepEqual(r.saved,saved)
    r=(await run(['target','lead'],true,r))!
    r=(await run(['search','lead','Shared'],true,r))!
    const old=r;f.refresh();await run(['choose','lead','beta/shared'],false,old)
    r=(await run(['status']))!;r=(await run(['choose','lead','beta/shared'],true,r))!
    assert.equal(r.values.lead.model,'beta/shared');assert.equal(r.saved.lead.model,'alpha/old');assert.deepEqual(r.activeLead,saved.lead)
    assert.equal(r.values.mid.model,'beta/shared');assert.equal(r.values.high.model,'alpha/old')
    const forged={...r,values:{...r.values,lead:{model:'alpha/shared',effort:'low'}}} satisfies ModelPickerReceipt
    const choose=parseUiDrive('models',['picker','choose','lead','beta/shared',...guard({...r,revision:r.revision-1})]);assert.ok(choose&&'action' in choose)
    assert.equal(matchesModelPickerView(choose.action,{screen:'tiers',revision:1,visible:true,focus:null,overlay:'dialog',selection:null,overlayStack:['dialog'],modelPicker:forged}),false)
    r=(await run(['cancel'],true,r))!;assert.equal(r.effect,'discarded');assert.deepEqual(r.saved,saved)
    await run(['status'],false)
    assert.deepEqual(f.state().saved,saved)
  } finally{f.close()}
})
test('model picker refuses overlaid window, wrong draft, and Apply command',async()=>{
  const f=mounted()
  try{
    const bad=parseUiDrive('models',['picker','target','lead',...guard({...f.state(),draft:'old-draft'})]);assert.ok(bad&&'action' in bad);assert.equal((await f.drive.run(bad.action)).ok,false)
    f.cover();const parsed=parseUiDrive('models',['picker','status']);assert.ok(parsed&&'action' in parsed);assert.equal((await f.drive.run(parsed.action)).ok,false)
    assert.equal(f.calls(),0)
    assert.throws(()=>parseUiDrive('models',['picker','apply','lead',...guard(f.state())]))
    assert.throws(()=>parseUiDrive('models',['picker','target','mid/read',...guard(f.state())]))
    assert.deepEqual(parseUiDrive('models',['picker','--help']),{help:true})
  } finally{f.close()}
})
