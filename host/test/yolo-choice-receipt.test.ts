import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import type { UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { UiDrive } from '../src/ui-drive.ts'

const ref = 'yolo:12345678-1234-1234-1234-123456789abc'
const reviewRef = 'yolo:abcdefab-cdef-abcd-efab-cdefabcdefab'
const target = {ref,kind:'work',label:'Queue item',target:'item:alpha:123',effect:'navigate'}
const handoff = {ref:reviewRef,kind:'review',label:'Review this change',target:'review:alpha:123',effect:'handoff'}
const inspect = {kind:'open-yolo',project:'alpha',inspect:true} as const
const follow = {kind:'open-yolo',project:'alpha',follow:ref} as const
const inspectView = (revision:number, targets:unknown[] = [target]) => ({screen:'yolo',revision,visible:true,focus:null,selection:null,overlay:null,overlayStack:[],yolo:{project:'alpha',inspect:true,trust:[],targets}})
const followView = (revision:number, value:{kind:string;target:string;status:string;screen:string}, choiceRef = ref) => ({screen:value.screen,revision,visible:true,focus:null,selection:null,overlay:null,overlayStack:[],yolo:{project:'alpha',follow:choiceRef,...value}})

function fixture(t: {after: (fn:()=>void)=>void}) {
  let epoch = 'epoch-one'
  const drive = new UiDrive({root:process.cwd(),captureEpoch:()=> epoch})
  t.after(()=>drive.close())
  const sent: {id:string;action:unknown}[] = []
  const socket = Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{sent.push(JSON.parse(text))}}) as unknown as WebSocket
  drive.open(socket,'/?ui=1')
  const request = async (action:UiDriveAction, view:unknown) => {
    const before = sent.length
    const pending = drive.run(action,drive.home!)
    const dispatched = sent.length !== before
    if (dispatched) {
      const message = {type:'ui-receipt',id:sent.at(-1)!.id,ok:true,view}
      drive.receipt(socket,message,JSON.stringify(message))
    }
    return {result:await pending,dispatched}
  }
  return {drive,socket,sent,request,setEpoch:(value:string)=>{epoch=value}}
}

test('YOLO follow dispatch requires a current inspection and exact offered target receipt',async t=>{
  const {drive,sent,request} = fixture(t)
  assert.equal((await request(inspect,inspectView(3,[target,handoff]))).result.ok,true)

  // Shape-valid, same-ref substitutions are not what this inspection offered.
  const substituted = await request(follow,followView(4,{kind:'work',target:'item:alpha:999',status:'opened',screen:'work'}))
  assert.equal(substituted.dispatched,true)
  assert.equal(substituted.result.ok,false)
  assert.equal((await request(follow,followView(4,{kind:'work',target:target.target,status:'opened',screen:'work'}))).dispatched,false)

  // A human-only handoff cannot be represented as an opened navigation receipt.
  const followReview = {kind:'open-yolo',project:'alpha',follow:reviewRef} as const
  assert.equal((await request(inspect,inspectView(4,[handoff]))).result.ok,true)
  const openedHandoff = await request(followReview,followView(5,{kind:'review',target:handoff.target,status:'opened',screen:'review'},reviewRef))
  assert.equal(openedHandoff.dispatched,true)
  assert.equal(openedHandoff.result.ok,false)
  assert.equal((await request(followReview,followView(5,{kind:'review',target:handoff.target,status:'awaiting-user',screen:'yolo'},reviewRef))).dispatched,false)

  // The matching human handoff is accepted, but failed follow attempts consume their inspection.
  assert.equal((await request(inspect,inspectView(5,[handoff]))).result.ok,true)
  const awaitingUser = await request(followReview,followView(6,{kind:'review',target:handoff.target,status:'awaiting-user',screen:'yolo'},reviewRef))
  assert.equal(awaitingUser.result.ok,true)
  assert.equal((await request(inspect,inspectView(7,[target]))).result.ok,true)
  const wrongProject = {kind:'open-yolo',project:'beta',follow:ref} as const
  assert.equal((await request(wrongProject,followView(8,{kind:'work',target:target.target,status:'opened',screen:'work'}))).dispatched,false)
  assert.equal((await request(inspect,inspectView(8,[target]))).result.ok,true)
  const successful = await request(follow,followView(9,{kind:'work',target:target.target,status:'opened',screen:'work'}))
  assert.equal(successful.dispatched,true)
  assert.equal(successful.result.ok,true)
  assert.equal((sent.at(-1)!.action as {follow?:string}).follow,ref)
  assert.equal((await request(follow,followView(10,{kind:'work',target:target.target,status:'opened',screen:'work'}))).dispatched,false)
  assert.equal(drive.home,process.cwd())
})

test('YOLO choice refs are invalidated by another inspection, an epoch change, or an extra window',async t=>{
  const {request,setEpoch} = fixture(t)
  assert.equal((await request(inspect,inspectView(3,[target]))).result.ok,true)
  const replacement = {...target,ref:reviewRef,target:'item:alpha:456'}
  assert.equal((await request(inspect,inspectView(4,[replacement]))).result.ok,true)
  assert.equal((await request(follow,followView(5,{kind:'work',target:target.target,status:'opened',screen:'work'}))).dispatched,false)
  const neverIssued = {kind:'open-yolo',project:'alpha',follow:'yolo:ffffffff-ffff-ffff-ffff-ffffffffffff'} as const
  assert.equal((await request(neverIssued,followView(5,{kind:'work',target:target.target,status:'opened',screen:'work'}))).dispatched,false)

  assert.equal((await request(inspect,inspectView(5,[target]))).result.ok,true)
  // An epoch change invalidates the binding before the follow can be sent.
  setEpoch('epoch-two')
  assert.equal((await request(follow,followView(6,{kind:'work',target:target.target,status:'opened',screen:'work'}))).dispatched,false)
  setEpoch('epoch-one')
  assert.equal((await request(follow,followView(6,{kind:'work',target:target.target,status:'opened',screen:'work'}))).dispatched,false)

  // A newly connected seat clears existing offers; no window can inherit another seat's refs.
  const fresh = new UiDrive({root:process.cwd(),captureEpoch:()=> 'epoch-one'})
  t.after(()=>fresh.close())
  const firstSent: string[] = []
  const first = Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{firstSent.push(text)}}) as unknown as WebSocket
  fresh.open(first,'/?ui=1')
  const pending = fresh.run(inspect,fresh.home!)
  const requestMessage = JSON.parse(firstSent.at(-1)!)
  const receipt = {type:'ui-receipt',id:requestMessage.id,ok:true,view:inspectView(3,[target])}
  fresh.receipt(first,receipt,JSON.stringify(receipt))
  assert.equal((await pending).ok,true)
  const extra = Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:()=>{throw new Error('ambiguous or stale follow must not dispatch')}}) as unknown as WebSocket
  fresh.open(extra,'/?ui=1')
  extra.emit('close')
  assert.equal((await fresh.run(follow,fresh.home!)).ok,false)
})
