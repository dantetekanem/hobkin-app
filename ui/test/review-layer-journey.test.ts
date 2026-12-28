import assert from 'node:assert/strict'
import { test } from 'node:test'
import {execFile} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import { createStore } from 'zustand/vanilla'
import type { FinishedChange,WorkState } from '#shared/protocol/work.ts'
import type { Review } from '#shared/review/types.ts'
import type { ReviewList } from '#shared/review/status.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import { isReviewJourneyAction,matchesReviewJourney,type ReviewJourneyAction } from 'hobkin/src/cli/review-journey-contract.mjs'

import {parseUiDrive} from 'hobkin/src/cli/ui-drive.mjs'
import {createElement,useEffect,useMemo,useRef,type ReactNode,type ReactElement} from 'react'
import {mountView,readViews} from './view-draws.ts'

const head=(c:string)=>c.repeat(40)
const id=(item:string)=>`change:first:${item}`
const card=(slug:string,item:string,number:number,commit:string)=>({key:`${slug}:${item}`,slug,item,title:'Namesake layer',head:commit,stack:{id:'base',layer:number,of:3,name:null,below:null,base:null}} as FinishedChange)
const cards=[card('first','base',1,head('a')),{...card('first','middle',2,head('b')),pr:'https://github.com/fixture/first/pull/12'},card('first','top',3,head('c')),card('second','base',1,head('d')),card('second','middle',2,head('e'))]
const pullId='pr:fixture/first/12'
const pullItem={id:pullId,title:'PR layer',head:head('b'),state:'ready' as const,kind:'pull' as const,project:'fixture/first'}
const work={projects:[{slug:'first',repo:'fixture/first'},{slug:'second',repo:'fixture/second'}],finished:[{changes:cards}]} as WorkState
const list={reviews:cards.map(c=>({id:`change:${c.slug}:${c.item}`,title:c.title,head:c.head,state:'ready'})).concat(pullItem)} as ReviewList
const parse=(op:string,from:string,to:string,fromHead:string,toHead:string)=>{
  const parsed=parseUiDrive('reviews',[op,id(to),'--repo','fixture/first','--head',toHead,'--layer',to,'--from-id',id(from),'--from-head',fromHead,'--from-layer',from]);assert.ok(parsed&&'action' in parsed);assert.ok(isReviewJourneyAction(parsed.action));return parsed.action
}

if(process.env.HOBKIN_LAYER_FIXTURE!=='1')test('isolated native layer journey',async()=>{
  const temp=mkdtempSync(join(tmpdir(),'review-layer-fixture-'))
  try{const result=await promisify(execFile)(process.execPath,['test','--timeout','5000',fileURLToPath(import.meta.url)],{timeout:10000,env:{HOME:temp,XDG_CONFIG_HOME:temp,HOBKIN_HOME:join(temp,'home'),PATH:process.env.PATH??'',HOBKIN_LAYER_FIXTURE:'1'}});assert.match(result.stdout+result.stderr,/1 pass/)}finally{rmSync(temp,{recursive:true,force:true})}
})
else test('public exact layer grammar and mounted native scope, prepared-only navigation',async()=>{
  const home='/synthetic-layer-fixture',store=createStore(()=>({...initialHostState,home,work,link:'open' as const,owner:{state:'live' as const,limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...initialHostState.snapshot,connection:'connected' as const}}))
  const calls:string[]=[];let fresh=list
  Object.assign(globalThis,{__hobkinHost:{store,connection:{command:async(name:string)=>{calls.push(name);assert.equal(name,'review.list');return fresh}},holds:0}})
  const {dispatchReviewJourney,exactReadHead}=await import('../src/features/review/review-journey-drive.ts')
  readViews({'components/ui/tooltip.tsx':{Tooltip:({children}:{children:ReactNode})=>children,TooltipTrigger:({render,children}:{render:ReactElement;children:ReactNode})=>createElement(render.type,{...render.props as object},children),TooltipContent:()=>null}})
  const {StackStrip,stackStripForOpen}=await import('../src/features/review/panel/StackStrip.tsx')
  const {useView}=await import('../src/app/view-store.ts')
  const {registerActiveReviewSession}=await import('../src/features/review/state/live-session.ts')
  const {createReviewMemory}=await import('../src/features/review/state/memory.ts')
  const {createSession}=await import('../src/features/review/state/session.ts')
  const {shownPlaces}=await import('../src/features/review/state/cursor.ts')
  const sample=(await import('../src/features/review/sample/review.json')).default as Review
  const memory=createReviewMemory(),shown=shownPlaces(null)
  function Stage({item,commit,pull=false}:{item:string;commit:string;pull?:boolean}){
    const root=useRef<HTMLDivElement>(null)
    const review=useMemo(()=>({...sample,id:pull?pullId:id(item),memoryScope:`host:${home}`,change:{...sample.change,item:pull?'#12':item,project:pull?'fixture/first':'first',head:commit}}),[item,commit,pull])
    const session=useMemo(()=>createSession(review,memory),[review])
    useEffect(()=>registerActiveReviewSession({reviewId:review.id,session,place:'fixture',shown,workspaceEpoch:store.getState().epoch,workspaceReady:()=>true,workspaceRoot:()=>root.current}),[review,session])
    const strip=stackStripForOpen(cards,`first:${item}`)!
    assert.ok(strip.slots.every(slot=>slot?.slug==='first'))
    return createElement('div',{ref:root},createElement(StackStrip,{reviewId:review.id,head:commit,live:true}))
  }
  function Window(){
    const selected=useView(s=>s.openReview)
    const target=cards.find(c=>`change:${c.slug}:${c.item}`===selected||(selected===pullId&&c.pr?.endsWith('/12')))!
    return createElement(Stage,{key:selected,item:target.item,commit:target.head!,pull:selected===pullId})
  }
  useView.setState({screen:'review',openReview:id('middle')})
  const mounted=await mountView(()=>createElement(Window),true)
  assert.match(mounted.container.textContent,/2 of 3/)
  const unsubscribe=useView.subscribe((view,prior)=>{
    if(view.openReview===prior.openReview||!view.openReview||view.openReview===pullId)return
    const target=cards.find(c=>`change:${c.slug}:${c.item}`===view.openReview)!
    assert.equal(exactReadHead(home,view.openReview),target.head,'native reader must be pinned, never default prepare')
  })
  const move=async(action:ReviewJourneyAction)=>{
    let result:ReturnType<typeof dispatchReviewJourney>|undefined
    const deadline=Date.now()+500
    await mounted.change(()=>{result=dispatchReviewJourney(action,()=>Date.now()<deadline,()=>true)})
    const receipt=await result!
    assert.ok(receipt);assert.ok(matchesReviewJourney(action,{screen:'review',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],reviewJourney:receipt}));return receipt
  }
  const next=parse('layer-next','middle','top',head('b'),head('c'))
  assert.ok(isReviewJourneyAction(next));assert.equal(isReviewJourneyAction({...next,fromHead:'abc'}),false);assert.equal(isReviewJourneyAction({...next,id:'change:second:top'}),false)
  assert.throws(()=>parseUiDrive('reviews',['layer-next',id('top'),'--repo','fixture/first','--head',head('c'),'--layer','top']))
  assert.equal(await dispatchReviewJourney(parse('layer-next','middle','base',head('b'),head('a')),()=>true,()=>true),undefined)
  assert.equal(await dispatchReviewJourney(parse('layer-next','middle','top',head('e'),head('c')),()=>true,()=>true),undefined)
  fresh={reviews:list.reviews.filter(r=>r.id!==id('top'))} as ReviewList
  assert.equal(await dispatchReviewJourney(next,()=>true,()=>true),undefined)
  fresh={reviews:list.reviews.map(r=>r.id===id('top')?{...r,state:'idle'}:r)} as ReviewList
  assert.equal(await dispatchReviewJourney(next,()=>true,()=>true),undefined)
  fresh={reviews:list.reviews.map(r=>r.id===id('top')?{...r,head:head('f')}:r)} as ReviewList
  assert.equal(await dispatchReviewJourney(next,()=>true,()=>true),undefined)
  assert.equal(useView.getState().openReview,id('middle'),'no refusal is allowed to switch to an unprepared reader')
  fresh=list
  try{
    assert.equal((await move(next)).rows[0]?.id,id('top'));assert.match(mounted.container.textContent,/3 of 3/)
    assert.equal((await move(parse('layer-prev','top','middle',head('c'),head('b')))).rows[0]?.id,id('middle'));assert.match(mounted.container.textContent,/2 of 3/)
    await move(next)
    assert.equal((await move(parse('layer-select','top','base',head('c'),head('a')))).rows[0]?.id,id('base'));assert.match(mounted.container.textContent,/1 of 3/)
    await mounted.change(()=>useView.setState({screen:'review',openReview:pullId}))
    assert.match(mounted.container.textContent,/2 of 3/)
    const parsed=parseUiDrive('reviews',['layer-next',id('top'),'--repo','fixture/first','--head',head('c'),'--layer','top','--from-id',pullId,'--from-head',head('b'),'--from-layer','#12'])!;assert.ok('action' in parsed&&isReviewJourneyAction(parsed.action))
    const prNext=parsed.action
    assert.equal(isReviewJourneyAction({...prNext,repo:'fixture/second'}),false)
    assert.equal(isReviewJourneyAction({...prNext,fromLayer:'middle'}),false)
    fresh={reviews:list.reviews.map(r=>r.id===pullId?{...r,project:'fixture/second'}:r)} as ReviewList
    assert.equal(await dispatchReviewJourney(prNext,()=>true,()=>true),undefined)
    assert.equal(useView.getState().openReview,pullId)
    fresh=list
    const moved=await move(prNext)
    assert.deepEqual([moved.from?.id,moved.from?.kind,moved.from?.layer,moved.from?.project,moved.from?.position],[pullId,'pull','#12','first',2])
    assert.match(mounted.container.textContent,/3 of 3/)
    await mounted.change(()=>useView.setState({screen:'review',openReview:pullId}))
    const fallbackCards=cards.map(c=>c.key==='first:middle'?{...c,pr:null}:c)
    const ambiguous={...work,finished:[{...work.finished[0]!,changes:[...fallbackCards,{...fallbackCards[4]!,head:head('b')}] }]}
    await mounted.change(()=>store.setState({work:ambiguous}))
    assert.match(mounted.container.textContent,/2 of 3/)
    const before=calls.length
    assert.equal(await dispatchReviewJourney(prNext,()=>true,()=>true),undefined,'ambiguous head matches never navigate')
    assert.equal(calls.length,before,'ambiguous proof is refused locally')
    assert.equal(useView.getState().openReview,pullId)
    const fallbackWork={...work,finished:[{...work.finished[0]!,changes:fallbackCards}]}
    await mounted.change(()=>store.setState({work:fallbackWork}))
    assert.equal((await move(prNext)).from?.id,pullId,'unique pinned full-head fallback also navigates')
    assert.ok(calls.every(c=>c==='review.list'))
  }finally{unsubscribe();await mounted.unmount()}
})
