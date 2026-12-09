import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import type { Review } from '#shared/review/types.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { actOnReviewWorkspace } from '../src/features/review/review-workspace-drive.ts'
import { bindOutline } from '../src/features/review/outline/outline-drive.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { parseReviewWorkspaceArgs, matchesReviewWorkspace } from '../../packages/hobkin/src/cli/review-workspace-contract.mjs'

const review = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url),'utf8')) as Review
review.id=`change:${review.change.project}:${review.change.item}`
const identity=['--id',review.id,'--head',review.change.head,'--layer',review.change.item]
const command=(op:string,...words:string[])=>parseReviewWorkspaceArgs('outline',[op,...words,...identity])!.action
const familyCommand=(family:string,op:string,...words:string[])=>parseReviewWorkspaceArgs(family,[op,...words,...identity])!.action

test('late Outline receipts are refused when the captured review owner, seat, or identity changes',async t=>{
  for(const family of ['outline','graph'] as const) for(const changed of ['owner','reviewSeat','reviewIdentity'] as const){
    const session=createSession(review,createReviewMemory()),stop=session.connect()
    const card={isConnected:true} as HTMLElement
    const root={isConnected:true,contains:(node:HTMLElement)=>node===card} as unknown as HTMLElement
    const unbind=bindOutline(session,{card,read:()=>({status:'observed',open:false,query:null,rows:[],focused:false}),open:()=>{},close:()=>{},filter:()=>true,select:()=>true})
    const entry={reviewId:review.id,session,place:'late-receipt-fixture',shown:shownPlaces(null),workspaceRoot:()=>root}
    const action=family==='graph'?familyCommand('graph','outline'):command('open')
    const receipt=actOnReviewWorkspace(session,action,()=>true,undefined,undefined,entry)
    assert.ok(receipt,`${family} receipt fixture`)
    let observed:UiDriveObservation={screen:'review',routeKey:'review',owner:{},visible:true,focus:null,overlay:null,selection:review.id,reviewSeat:{},reviewIdentity:'captured-review-identity',controls:[]}
    let release!:(value:typeof receipt)=>void
    const drive=createUiDrive({
      observe:()=>observed,currentScreen:()=>observed.screen,currentRoute:()=>observed.routeKey!,subscribeView:()=>()=>{},navigate:()=>assert.fail('must not navigate'),wait:async()=>{},
      reviewWorkspace:(_action,mayAct)=>{assert.equal(mayAct(),true);return new Promise(resolve=>{release=resolve})},
    })
    t.after(()=>{drive.dispose();unbind();stop()})
    const pending=drive.run(action)
    assert.equal(typeof release,'function')
    if(changed==='owner')observed={...observed,owner:{}}
    else if(changed==='reviewSeat')observed={...observed,reviewSeat:{}}
    else observed={...observed,reviewIdentity:'replacement-review-identity'}
    release(receipt)
    const result=await pending
    assert.equal(result.ok,false,`${family} must reject after ${changed} replacement`)
    if(!result.ok)assert.equal(result.error.code,'stale')
  }
})

test('outline is local, exact and mounted; commands request transitions while reads describe the committed native body',()=>{
  const session=createSession(review,createReviewMemory())
  const stop=session.connect()
  const card={isConnected:true} as HTMLElement
  const root={isConnected:true,contains:(node:HTMLElement)=>node===card} as unknown as HTMLElement
  const entry={reviewId:review.id,session,place:'fixture',shown:shownPlaces(null),workspaceRoot:()=>root}
  const act=(op:string,...words:string[])=>actOnReviewWorkspace(session,command(op,...words),()=>true,undefined,undefined,entry)
  assert.equal(act('open'),undefined)
  let opened=false, query='', requests=0
  const id='u4'
  const unbind=bindOutline(session,{card,read:()=>({status:'observed',open:opened,query:opened?query:null,rows:opened?[id]:[],focused:opened}),open:()=>{requests++},close:()=>{requests++},filter:value=>{query=value;requests++;return true},select:target=>{session.getState().reach(target);requests++;return true}})
  const view=(receipt:NonNullable<ReturnType<typeof act>>)=>({screen:'review',revision:1,visible:true,focus:null,overlay:null,overlayStack:[],selection:review.id,reviewWorkspace:receipt})
  const foreignRoot={isConnected:true,contains:()=>false} as unknown as HTMLElement
  assert.equal(actOnReviewWorkspace(session,command('open'),()=>true,undefined,undefined,{...entry,workspaceRoot:()=>foreignRoot}),undefined)
  const requested=act('open')!
  assert.deepEqual(requested.state.outline,{status:'requested'})
  assert.ok(matchesReviewWorkspace(command('open'),view(requested)))
  assert.ok(!matchesReviewWorkspace(command('read'),view(requested)))
  assert.ok(!matchesReviewWorkspace(command('open'),view({...requested,state:{...requested.state,outline:{status:'observed',open:true,query:'',rows:[id],focused:true}}})))
  const tucked=act('read')!
  assert.ok(matchesReviewWorkspace(command('read'),view(tucked)))
  assert.equal(act('filter','unit'),undefined)
  opened=true
  assert.equal(act('select','not-a-row'),undefined)
  assert.equal(act('filter','')?.state.outline?.status,'requested')
  assert.deepEqual(act('read')?.state.outline,{status:'observed',open:true,query:'',rows:[id],focused:true})
  const selection=act('select',id)!
  assert.equal(selection.state.outline?.status,'requested')
  assert.ok(matchesReviewWorkspace(command('select',id),view(selection)))
  assert.equal(selection.state.pointed,id)
  assert.equal(act('close')?.state.outline?.status,'requested')
  assert.equal(requests,4)
  assert.equal(actOnReviewWorkspace(session,{...command('close'),head:'a'.repeat(40)},()=>true,undefined,undefined,entry),undefined)
  assert.equal(actOnReviewWorkspace(session,command('close'),()=>false,undefined,undefined,entry),undefined)
  unbind()
  assert.equal(act('read'),undefined)
  stop()
})
