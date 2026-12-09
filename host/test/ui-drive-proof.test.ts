import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import { isUiDriveAction, isUiDriveView, type UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { UiDrive } from '../src/ui-drive.ts'

const action = {kind:'open-proof',id:'20261120-103000-workitem-ab12',part:'graph',step:null,failure:true,definition:null} as const
const view = {screen:'proof',revision:3,visible:true,focus:null,selection:null,overlay:null,overlayStack:[],proofWindow:{id:action.id,part:action.part,step:5,failure:true,definition:null}}

test('proof receipt is bound to requested run, exact part, explicit step, failure and owner epoch', async t => {
  assert.equal(isUiDriveAction(action),true)
  assert.equal(isUiDriveAction({...action,step:1}),false)
  assert.equal(isUiDriveAction({...action,id:'../proof'}),false)
  assert.equal(isUiDriveView(view),true)
  let epoch='fixture-epoch', id=''
  const drive=new UiDrive({root:process.cwd(),captureEpoch:()=>epoch})
  t.after(()=>drive.close())
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{id=JSON.parse(text).id}}) as unknown as WebSocket
  drive.open(socket,'/?ui=1')
  const receipt=(request:UiDriveAction,result:unknown,replace?:()=>void)=>{
    const pending=drive.run(request,drive.home!)
    replace?.()
    const message={type:'ui-receipt',id,ok:true,view:result}
    drive.receipt(socket,message,JSON.stringify(message))
    return pending
  }
  assert.equal((await receipt({kind:'state'},view)).ok,false)
  for(const bad of [{...view,overlay:'dialog'},{...view,proofWindow:{...view.proofWindow,id:'20261120-103000-workitem-wrong'}},{...view,proofWindow:{...view.proofWindow,part:'math'}},{...view,proofWindow:{...view.proofWindow,step:null}},{...view,proofWindow:{...view.proofWindow,failure:false}}]) assert.equal((await receipt(action,bad)).ok,false)
  assert.equal((await receipt({...action,step:2,failure:false},{...view,proofWindow:{...view.proofWindow,failure:false}})).ok,false)
  assert.equal((await receipt(action,view)).ok,true)
  assert.equal((await receipt(action,{...view,revision:2})).ok,false)
  const options={view:'grouped',lens:'head[i1]',search:null,state:null} as const
  const display={kind:'open-proof',id:action.id,part:'graph',options} as const
  const displayed={...view,proofWindow:{id:display.id,part:display.part,options}}
  assert.equal(isUiDriveAction(display),true)
  assert.equal(isUiDriveAction({...display,step:1}),false)
  assert.equal(isUiDriveAction({...display,part:'math'}),false)
  assert.equal(isUiDriveView(displayed),true)
  assert.equal((await receipt(display,displayed)).ok,true)
  assert.equal((await receipt(display,{...displayed,proofWindow:{...displayed.proofWindow,options:{...options,lens:'head[i2]'}}})).ok,false)
  assert.equal((await receipt(action,displayed)).ok,false)
  assert.equal((await receipt(display,view)).ok,false)
  const adjacent={kind:'open-proof',id:action.id,adjacent:'next'} as const
  const moved={...view,proofWindow:{id:'20261120-103001-other-cd34',source:action.id,adjacent:'next'}}
  assert.equal(isUiDriveAction(adjacent),true)
  assert.equal(isUiDriveAction({...adjacent,part:'graph'}),false)
  assert.equal(isUiDriveView(moved),true)
  assert.equal((await receipt(adjacent,moved)).ok,true)
  assert.equal((await receipt(adjacent,{...moved,proofWindow:{...moved.proofWindow,id:adjacent.id}})).ok,false)
  assert.equal((await receipt(adjacent,{...moved,proofWindow:{...moved.proofWindow,adjacent:'previous'}})).ok,false)
  assert.equal((await receipt(adjacent,moved,()=>{epoch='next'})).ok,false)
})
