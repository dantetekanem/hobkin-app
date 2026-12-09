import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import type WebSocket from 'ws'
import { UiDrive } from '../src/ui-drive.ts'
import { isUiDriveAction, isUiDriveView, type UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { temporaryDirectory } from './support.ts'

const action={kind:'about-link',link:'author'} as const
const view={screen:'unavailable',revision:3,visible:false,focus:null,overlay:null,selection:null,presentation:{...action,status:'pending',result:'handoff'}}

test('presentation grammar and host receipt are closed, exact and request-only', async t=>{
  for(const bad of [{...action,selector:'body'},{...action,link:'https://example.invalid'}, {kind:'pets-list',call:'delete'}, {kind:'stats-show',source:'other-window'}, {kind:'themes-remove',id:'anything'}, {kind:'working-verbs-set',action:'bogus',text:'abc'}]) assert.equal(isUiDriveAction(bad),false)
  assert.equal(isUiDriveAction(action),true)
  assert.equal(isUiDriveView(view),true)
  assert.equal(isUiDriveView({...view,controls:[]}),false)
  assert.equal(isUiDriveView({...view,presentation:{...view.presentation,status:'applied'}}),false)
  const home=temporaryDirectory(t),drive=new UiDrive({root:home,captureEpoch:()=> 'epoch'})
  t.after(()=>drive.close())
  let id=''
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{id=JSON.parse(text).id}}) as unknown as WebSocket
  drive.open(socket,'/?ui=1')
  const run=async(request:UiDriveAction,receipt:unknown)=>{
    const running=drive.run(request,drive.home!)
    const message={type:'ui-receipt',id,ok:true,view:receipt}
    drive.receipt(socket,message,JSON.stringify(message))
    return running
  }
  assert.equal((await run({kind:'state'},view)).ok,false)
  assert.equal((await run(action,{...view,presentation:{...view.presentation,link:'website'}})).ok,false)
  assert.equal((await run(action,view)).ok,true)
  const stale=await run(action,{...view,revision:2});assert.ok(!stale.ok && stale.error.code==='stale')
  assert.equal((await drive.run({...action,selector:'body'} as UiDriveAction,drive.home!)).ok,false)
})
