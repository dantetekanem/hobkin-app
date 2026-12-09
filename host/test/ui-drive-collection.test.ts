import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import { isUiDriveAction, isUiDriveView, type UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { temporaryDirectory } from './support.ts'
import { UiDrive } from '../src/ui-drive.ts'

const destination = {integration:'github', screen:'github', collection:'github.issues.v1', project:'harbor', order:'oldest'} as const
const action = {kind:'open-collection', ...destination} as const
const view = {screen:'integration-screen', revision:3, visible:true, focus:null, selection:null, overlay:null, overlayStack:[], collection:destination}

test('only the exact supported destination in an active same-epoch window can return collection evidence', async t => {
  assert.ok(isUiDriveAction(action)); assert.ok(isUiDriveView(view))
  for (const corrupt of [{collection:'github.issue.close'}, {number:1}, {project:'harbor\n'}, {integration:'external'}, {screen:'other'}, {order:undefined}]) {
    assert.equal(isUiDriveAction({...action,...corrupt}),false)
  }
  let active = true, epoch = 'fixture', id = '', sends = 0
  let lifetime = new AbortController()
  const drive = new UiDrive({root:temporaryDirectory(t),captureEpoch:()=>epoch,collectionLifetime:integration=>integration==='github' && active ? lifetime.signal : undefined})
  t.after(()=>drive.close())
  const socket = Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{id=JSON.parse(text).id; sends++}}) as unknown as WebSocket
  drive.open(socket,'/?ui=1')
  const run = (request:UiDriveAction, evidence:unknown, beforeReceipt?:()=>void) => {
    const pending = drive.run(request,drive.home!)
    beforeReceipt?.()
    const receipt = {type:'ui-receipt',id,ok:true,view:evidence}
    drive.receipt(socket,receipt,JSON.stringify(receipt))
    return pending
  }
  for(const bad of [{...view,visible:false}, {...view,controls:[]}, {...view,overlayStack:['dialog']}, {...view,collection:{...destination,order:'newest'}}, {...view,collection:{...destination,project:null}}, {...view,collection:{...destination,collection:'github.pulls.v1'}}, {...view,collection:{...destination,url:'https://example.invalid/'}}]) assert.equal((await run(action,bad)).ok,false)
  assert.equal((await run({kind:'state'},view)).ok,false)
  assert.equal((await run(action,view)).ok,true)
  assert.equal((await run(action,{...view,revision:2})).ok,false)
  assert.equal((await run(action,view,()=>{active=false})).ok,false)
  const previous = sends
  assert.equal((await drive.run(action,drive.home!)).ok,false);assert.equal(sends,previous)
  active=true
  assert.equal((await run(action,view,()=>{lifetime.abort(); lifetime=new AbortController()})).ok,false)
  assert.equal((await run(action,view,()=>{epoch='replacement'})).ok,false)
})
