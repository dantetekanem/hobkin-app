import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import { isUiDriveAction, isUiDriveView, type UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { UiDrive } from '../src/ui-drive.ts'

const action = {kind:'open-ludicrous', source:'run', project:'alpha', run:'run-one', phase:'plan-ready'} as const
const view = {screen:'ludicrous', revision:3, visible:true, focus:null, selection:null, overlay:null, overlayStack:[], ludicrous:{source:'run', project:'alpha', run:'run-one', phase:'plan-ready'}}

test('Ludicrous opening receipt is request-bound to the owner seat, revision and epoch', async t => {
  assert.equal(isUiDriveAction(action), true)
  assert.equal(isUiDriveAction({...action, go:true}), false)
  assert.equal(isUiDriveView(view),true)
  let epoch = 'fixture-epoch'
  const drive = new UiDrive({root:process.cwd(),captureEpoch:()=>epoch})
  t.after(()=>drive.close())
  let id = ''
  const socket = Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{id=JSON.parse(text).id}}) as unknown as WebSocket
  drive.open(socket,'/?ui=1')
  const run = (request:UiDriveAction, result:unknown, beforeReceipt?:()=>void) => {
    const pending = drive.run(request,drive.home!)
    beforeReceipt?.()
    const message = {type:'ui-receipt',id,ok:true,view:result}
    drive.receipt(socket,message,JSON.stringify(message))
    return pending
  }
  assert.equal((await run({kind:'state'},view)).ok,false)
  for(const bad of [{...view,controls:[]},{...view,overlayStack:['dialog']},{...view,ludicrous:{...view.ludicrous,run:'run-two'}},{...view,ludicrous:{...view.ludicrous,phase:'building'}},{...view,ludicrous:{...view.ludicrous,project:'beta'}},{...view,ludicrous:{...view.ludicrous,grant:true}}]) assert.equal((await run(action,bad)).ok,false)
  assert.equal((await run(action,view)).ok,true)
  assert.equal((await run(action,{...view,revision:2})).ok,false)
  assert.equal((await run(action,view,()=>{epoch='replacement'})).ok,false)
})
