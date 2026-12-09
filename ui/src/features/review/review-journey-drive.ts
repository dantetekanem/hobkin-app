import type { ReviewJourneyAction,ReviewJourneyReceipt,ReviewJourneyRow,ReviewOrder } from 'hobkin/src/cli/review-journey-contract.mjs'
import { useView } from '@/app/view-store.ts'
import { useWorkTab } from '../work/tab.ts'
import { useReviewOrder } from '../work/review-order.ts'
import { mountedReviewWorkspace } from './state/live-session.ts'
import { useStory } from '../work/story-store.ts'
import { rowsOf,stateOf } from '../work/ai-reviews.ts'
import type { ProjectEntries, PlaceOf } from '../work/review-stacks.ts'
import type { WorkState, WorkProject } from '#shared/protocol/work.ts'
import { reviewIdOf,targetOfReviewId } from '#shared/review/ids.ts'
import { waitingRows, advanceStory } from '../work/review-story.ts'
import type { ReviewList, ReviewListItem } from '#shared/review/status.ts'
import { exactPullChange, type StackStrip } from './stack-strip.ts'
import { hostStore,runCommand } from '@/lib/host/client.ts'

export function journeyRows(projects:readonly ProjectEntries[],placeOf:PlaceOf,work:readonly WorkProject[]=[]):ReviewJourneyRow[]{
  return projects.flatMap(({project,entries})=>entries.flatMap(entry=>{
    const group=entry.kind==='row'?[{row:entry.row,place:placeOf(entry.row)}]:entry.layers
    return group.flatMap(({row,place})=>{
      const target=targetOfReviewId(row.item.id);if(!target)return []
      return [{id:row.item.id,repo:target.kind==='change'?(work.find(p=>p.slug===target.slug)?.repo??target.slug):`${target.owner}/${target.repo}`,head:row.item.head,title:row.item.title,state:row.item.state,standing:row.state.kind,kind:row.item.kind,project,layer:target.kind==='change'?target.item:`#${target.number}`,position:place?.layer??null,stack:place?.id??null,...(row.link?{pr:row.link}:{})}]
    })
  }))
}
interface Queue {home:string;epoch:number;order:ReviewOrder;rows:ReviewJourneyRow[];fresh:boolean;storyIds?:string[]}
let queue:Queue|undefined
let storyFrom:{home:string;epoch:unknown;queue:Queue}|undefined
export function mountReviewQueue(value:Queue){queue=value;return()=>{if(queue===value)queue=undefined}}
type LayerMount={home:string;epoch:number;work:WorkState;strip:StackStrip;reviewId:string;head:string;root:HTMLElement;list:ReviewList}
let layerMount:LayerMount|undefined
export function mountReviewLayers(value:LayerMount){layerMount=value;return()=>{if(layerMount===value)layerMount=undefined}}

let intent:{home:string;epoch:number;id:string;head:string}|undefined
export function exactReadHead(home:string|null,id:string){return intent?.home===home&&intent.epoch===hostStore.getState().epoch&&intent.id===id?intent.head:undefined}
useView.subscribe(view=>{if(intent&&(view.screen!=='review'||view.openReview!==intent.id))intent=undefined})
hostStore.subscribe(now=>{
  if(intent&&(now.home!==intent.home||now.epoch!==intent.epoch)){
    // Do not let a half-open pinned reader turn into an ordinary (preparing) reader on another seat.
    intent=undefined
    useView.getState().closeReview(false)
  }
})

/** Opens the native prepared-only reader; no host requests here. A null result refuses navigation.
 * Use the returned mounted() to attest the newly mounted, ready reader, not merely the selected route.
 * A review already selected cannot be reopened by this seam: its existing loader may be unpinned.
 */
export function openPreparedReviewFor(home:string,id:string,head:string,mayAct:()=>boolean){
  const origin=hostStore.getState(),target=targetOfReviewId(id),view=useView.getState()
  if(!home||origin.home!==home||!target||reviewIdOf(target)!==id||!/^[0-9a-f]{40}$/.test(head))return null
  const valid=()=>{const now=hostStore.getState();return mayAct()&&now.home===home&&now.epoch===origin.epoch&&now.snapshotReady&&now.snapshot.connection==='connected'}
  if(!valid()||(view.screen==='review'&&view.openReview===id))return null
  const prior=mountedReviewWorkspace(),selection={home,epoch:origin.epoch,id,head}
  intent=selection
  view.openReviewFor(id)
  return {mounted:()=>{
    const entry=mountedReviewWorkspace(),now=useView.getState()
    if(!valid()||intent!==selection||now.screen!=='review'||now.openReview!==id||!entry||entry===prior||entry.reviewId!==id||entry.workspaceEpoch!==origin.epoch||!entry.workspaceReady?.())return null
    const review=entry.session.getState().review
    return review.id===id&&review.change.head===head&&(review as {memoryScope?:string}).memoryScope===`host:${home}`?entry:null
  }}
}
export async function dispatchReviewJourney(action:ReviewJourneyAction,mayAct:()=>boolean,painted:(screen:string)=>boolean):Promise<ReviewJourneyReceipt|undefined>{
  const origin=hostStore.getState();if(!origin.home||!origin.snapshotReady||origin.snapshot.connection!=='connected')return
  const valid=()=>{const now=hostStore.getState();return mayAct()&&now.home===origin.home&&now.epoch===origin.epoch&&now.snapshotReady&&now.snapshot.connection==='connected'}
  const wait=()=>new Promise<void>(resolve=>setTimeout(resolve,32))
  if(!valid())return
  const ready = (row:ReviewJourneyRow|undefined, a:Extract<ReviewJourneyAction,{head:string}>)=>row?.state==='ready'&&row.id===a.id&&row.head===a.head&&row.repo===a.repo&&(a.layer===undefined||row.layer===a.layer)
  const loadReader=async(row:ReviewJourneyRow,order:ReviewOrder,a:Extract<ReviewJourneyAction,{head:string}>):Promise<ReviewJourneyReceipt|undefined>=>{
    if(!valid()||!ready(row,a))return
    const opening=openPreparedReviewFor(origin.home!,row.id,a.head,valid)
    if(!opening)return
    while(valid()){
      const entry=opening.mounted()
      if(entry&&painted('review')){
        if(entry.session.getState().review.change.item!==row.layer)return
        return {op:a.op,source:'mounted-reader',order,rows:[row]}
      }
      await wait()
    }
  }
  if('fromId' in action){
    const mount=layerMount,entry=mountedReviewWorkspace(),view=useView.getState()
    if(!mount||mount.home!==origin.home||mount.epoch!==origin.epoch||mount.work!==origin.work||!mount.root.isConnected||!entry||!entry.workspaceRoot?.()?.contains(mount.root)||!entry.workspaceReady?.()||entry.workspaceEpoch!==origin.epoch||view.screen!=='review'||view.openReview!==action.fromId||entry.reviewId!==action.fromId||mount.reviewId!==action.fromId||mount.head!==action.fromHead||!painted('review'))return
    const review=entry.session.getState().review
    if(review.id!==action.fromId||review.change.head!==action.fromHead||review.change.item!==action.fromLayer||(review as {memoryScope?:string}).memoryScope!==`host:${origin.home}`)return
    const source=mount.strip.slots.find(l=>l?.open),target=action.op==='layer-next'?mount.strip.over:action.op==='layer-prev'?mount.strip.under:mount.strip.slots.find(l=>l?.reviewId===action.id)
    if(!source||!target||target.open||target.reviewId!==action.id||source.slug!==target.slug)return
    const changes=mount.work.finished.flatMap(group=>group.changes)
    const card=(key:string)=>{const found=changes.filter(c=>c.key===key);return found.length===1?found[0]:undefined}
    const fromCard=card(source.key),toCard=card(target.key)
    const repo=mount.work.projects.find(p=>p.slug===source.slug)?.repo??source.slug
    const pull=targetOfReviewId(action.fromId)
    if(pull?.kind==='pull'){
      if(review.change.project!==repo||!fromCard||exactPullChange(changes,mount.work.projects,action.fromId,action.fromHead,repo)!==fromCard)return
    }else if(source.reviewId!==action.fromId)return
    if(repo!==action.repo||fromCard?.head!==action.fromHead||toCard?.head!==action.head)return
    const stackCards=changes.filter(c=>c.slug===source.slug&&c.stack?.id===mount.strip.id)
    if(new Set(stackCards.map(c=>c.stack?.layer)).size!==stackCards.length)return
    const offered=(list:ReviewList,id:string,head:string)=>{const found=list.reviews.filter(r=>r.id===id);return found.length===1&&found[0]?.state==='ready'&&found[0].head===head&&!found[0].outdated?found[0]:undefined}
    const sourceOffered=(list:ReviewList)=>{const item=offered(list,action.fromId,action.fromHead);return pull?.kind==='pull'?(item?.kind==='pull'&&item.project===repo?item:undefined):item}
    if(!sourceOffered(mount.list)||!offered(mount.list,action.id,action.head))return
    const fresh=await runCommand('review.list')
    if(!valid()||layerMount!==mount||mountedReviewWorkspace()!==entry||entry.session.getState().review!==review||useView.getState().screen!=='review'||useView.getState().openReview!==action.fromId||hostStore.getState().work!==mount.work||!mount.root.isConnected||!entry.workspaceRoot?.()?.contains(mount.root)||!entry.workspaceReady?.()||!painted('review'))return
    const fromLive=sourceOffered(fresh),toLive=offered(fresh,action.id,action.head)
    if(!fromLive||!toLive)return
    const rowOf=(layer:typeof source,head:string,item:ReviewListItem):ReviewJourneyRow=>({id:layer.reviewId,repo,head,title:item.title,state:'ready',standing:stateOf(item)?.kind??'ready',kind:'change',project:layer.slug,layer:layer.item,position:layer.number,stack:mount.strip.id})
    const receipt=await loadReader(rowOf(target,action.head,toLive),useReviewOrder.getState().order,action)
    const from=rowOf(source,action.fromHead,fromLive)
    return receipt&&{...receipt,from:pull?.kind==='pull'?{...from,id:action.fromId,kind:'pull',layer:action.fromLayer}:from}
  }
  if(action.op==='story-next'){
    const from=storyFrom,story=useStory.getState().story,view=useView.getState()
    if(!from||from.home!==origin.home||from.epoch!==origin.epoch||!story||view.screen!=='review'||view.openReview!==story.ids[story.at]||!painted('review'))return
    if(JSON.stringify(story.ids)!==JSON.stringify(from.queue.storyIds))return
    const fresh=await runCommand('review.list')
    if(!valid()||useStory.getState().story!==story||useView.getState().openReview!==view.openReview)return
    const waiting=new Set(waitingRows(rowsOf(fresh)).map(row=>row.item.id)),gone=(id:string)=>!waiting.has(id)
    const following=advanceStory(story,gone),row=from.queue.rows.find(row=>row.id===following?.ids[following.at]),liveRow=fresh.reviews.find(row=>row.id===action.id)
    if(!row||!ready(row,action)||liveRow?.state!=='ready'||liveRow.head!==action.head)return
    if(useStory.getState().next(gone)!==row.id)return
    return loadReader(row,from.queue.order,action)
  }
  if(action.op==='list'&&action.order)useReviewOrder.getState().choose(action.order)
  if(useView.getState().screen!=='work')useView.getState().openScreen('work')
  useWorkTab.getState().choose('reviews')
  while(valid()){
    if(queue?.home===origin.home&&queue.epoch===origin.epoch&&queue.fresh&&painted('work')&&useWorkTab.getState().tab==='reviews'&&(!('order' in action)||!action.order||queue.order===action.order))break
    await wait()
  }
  if(!valid()||!queue)return
  const mounted=queue
  const rows=action.op==='list'?mounted.rows.filter(row=>!action.project||row.project===action.project):mounted.rows.filter(row=>row.id===action.id)
  if(action.op==='list'||action.op==='show')return action.op==='show'&&rows.length!==1?undefined:{op:action.op,source:'mounted-queue',order:mounted.order,rows,...(action.op==='list'&&action.project?{project:action.project}:{})}
  if(rows.length!==1)return
  const row=rows[0]!
  if(!ready(row,action))return
  if(action.op==='story-start'){
    if(mounted.storyIds?.[0]!==row.id||useStory.getState().start(mounted.storyIds)!==row.id)return
    storyFrom={home:origin.home,epoch:origin.epoch,queue:mounted}
  }
  return loadReader(row,mounted.order,action)
}
