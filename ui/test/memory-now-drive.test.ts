import { expect, test } from 'bun:test'
import { createNowHandoff, type NowObservation, type NowPending } from '../src/features/memory/now-handoff.ts'
import { matchesMemoryNowDrive, parseMemoryNowDrive } from 'hobkin/src/cli/memory-now-drive-contract.mjs'
import type { MemoryNowChange } from '#shared/protocol/memory.ts'

const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64)
const RECEIPT = 'now-01234567-0123-0123-0123-012345678901'
const show = {kind:'memory-now-drive', op:'show'} as const
const edit = {kind:'memory-now-drive', op:'edit', version:A, row:2, text:'Different'} as const
const undo = {kind:'memory-now-drive', op:'undo', receipt:RECEIPT} as const
function fixture(refused = false){
  let observation:NowObservation = {owner:{}, seat:{}, home:'synthetic-home', epoch:1, version:A, rows:['Same','Same']}
  let offer:NowPending|undefined
  let clock=0
  const sent:MemoryNowChange[]=[]
  const handoff=createNowHandoff(()=>observation,async change=>{
    sent.push(change)
    if(refused) return {ok:false,reason:'Synthetic stale refusal'}
    if(change.action==='undo'){
      observation={...observation,version:C,rows:['Same','Same']}
      return {ok:true,nowVersion:C,now:observation.rows}
    }
    observation={...observation,version:B,rows:['Same','Different']}
    return {ok:true,nowVersion:B,now:observation.rows,receipt:RECEIPT}
  },pending=>{offer=pending},()=>clock)
  return {handoff,sent,current:()=>offer!,setClock:(value:number)=>{clock=value},replaceOwner:()=>{observation={...observation,owner:{},epoch:2}},replaceSeat:()=>{observation={...observation,seat:{}}},version:(version:string)=>{observation={...observation,version}}}
}

test('named inspect is passive, exact edits require a real-user confirmation and the receipt is offered only for that revision',async()=>{
  const f=fixture()
  expect(f.handoff.stage(show,()=>true)).toEqual({op:'show',status:'shown',version:A,rows:[{row:1,text:'Same'},{row:2,text:'Same'}]})
  expect(f.handoff.stage(edit,()=>true)).toEqual({op:'edit',status:'awaiting-user'})
  expect(f.sent).toEqual([])
  const offer=f.current()
  expect(await f.handoff.confirm(offer,false)).toBe(false)
  expect(await f.handoff.confirm(offer,true)).toBe(true)
  expect(f.sent).toEqual([{action:'replace',version:A,row:2,item:'Same',text:'Different'}])
  expect(await f.handoff.confirm(offer,true)).toBe(false)
  expect(f.handoff.stage(show,()=>true)).toEqual({op:'show',status:'shown',version:B,rows:[{row:1,text:'Same'},{row:2,text:'Different'}],receipt:RECEIPT})
  expect(f.handoff.stage(undo,()=>true)).toEqual({op:'undo',status:'awaiting-user'})
  expect(await f.handoff.confirm(f.current(),true)).toBe(true)
  expect(f.handoff.stage(undo,()=>true)).toBeUndefined()
  expect(f.sent.at(-1)).toEqual({action:'undo',version:B,receipt:RECEIPT})
})

test('owner replacement, list revision, expiry, and cancellation leave no write edge', async()=>{
  for(const invalidate of [(f:ReturnType<typeof fixture>)=>f.replaceOwner(),(f:ReturnType<typeof fixture>)=>f.replaceSeat(),(f:ReturnType<typeof fixture>)=>f.version(B),(f:ReturnType<typeof fixture>)=>f.setClock(30_000),(f:ReturnType<typeof fixture>)=>f.handoff.clear()]){
    const f=fixture()
    expect(f.handoff.stage(edit,()=>false)).toBeUndefined()
    expect(f.handoff.stage(edit,()=>true)).toEqual({op:'edit',status:'awaiting-user'})
    const offer=f.current()
    invalidate(f)
    expect(await f.handoff.confirm(offer,true)).toBe(false)
    expect(f.sent).toEqual([])
  }
})

test('a native refusal is not an undo entitlement, is not replayed, and add/remove stage without sending', async()=>{
  const f=fixture(true)
  const add = {kind:'memory-now-drive',op:'add',text:'Another',version:A} as const
  const remove = {kind:'memory-now-drive',op:'remove',row:2,version:A} as const
  expect(f.handoff.stage(add,()=>true)).toEqual({op:'add',status:'awaiting-user'})
  expect(f.sent).toEqual([])
  f.handoff.clear()
  expect(f.handoff.stage(remove,()=>true)).toEqual({op:'remove',status:'awaiting-user'})
  const offered=f.current()
  expect(await f.handoff.confirm(offered,true)).toBe(false)
  expect(await f.handoff.confirm(offered,true)).toBe(false)
  expect(f.sent).toEqual([{action:'remove',version:A,row:2,item:'Same'}])
  expect(f.handoff.stage(undo,()=>true)).toBeUndefined()
  expect(f.handoff.stage(show,()=>true)).toEqual({op:'show',status:'shown',version:A,rows:[{row:1,text:'Same'},{row:2,text:'Same'}]})
})

test('closed CLI grammar distinguishes legacy memory and rejects bad revisions, rows and unrelated receipt content',()=>{
  expect(parseMemoryNowDrive('memory',['hot'])).toBeUndefined()
  expect(parseMemoryNowDrive('memory',['now','edit','--version',A,'--row','2','Different','--json'])).toEqual({action:edit,json:true})
  expect(()=>parseMemoryNowDrive('memory',['now','remove','--version',A,'--row','0'])).toThrow()
  expect(()=>parseMemoryNowDrive('memory',['now','undo','unrelated-durable-receipt'])).toThrow()
  const view={screen:'memory',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],memoryNowDrive:{op:'edit',status:'awaiting-user'}}
  expect(matchesMemoryNowDrive(edit,view)).toBe(true)
  expect(matchesMemoryNowDrive(edit,{...view,memoryNowDrive:{...view.memoryNowDrive,text:'unrelated'}})).toBe(false)
})
