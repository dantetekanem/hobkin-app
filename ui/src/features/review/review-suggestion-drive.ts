import {isSuggestionAction,type SuggestionAction,type SuggestionReceipt} from 'hobkin/src/cli/review-suggestion-contract.mjs'
import {mountedReviewWorkspace} from './state/live-session.ts'
import {reviewMemory} from './state/context.tsx'
import type {Review} from '#shared/review/types.ts'

/** Registered by the real preview button; the callback reads the live native preview and note state. */
export interface NativeSuggestion {
  review: Review
  note: string
  identity: string
  current: () => boolean
}
const native = new WeakMap<HTMLButtonElement, NativeSuggestion>()
export function registerNativeSuggestion(button: HTMLButtonElement, offer: NativeSuggestion) { native.set(button,offer); return () => { if (native.get(button)===offer) native.delete(button) } }
type Offered = {button:HTMLButtonElement;offer:NativeSuggestion}
type Ref = Offered & {identity:string;suggestionIdentity:string;workspace:NonNullable<ReturnType<typeof mountedReviewWorkspace>>;root:HTMLElement;session:unknown;notes:unknown}
const refs=new Map<string,Ref>()
const keyOf=(action:SuggestionAction)=>JSON.stringify([action.id,action.repo,action.head,action.layer])
const visible=(el:HTMLElement)=>{
 if(!el.isConnected||!el.getClientRects().length||el.closest('[hidden],[inert],[aria-hidden="true"]'))return false
 const win=el.ownerDocument.defaultView
 if(!win||win.getComputedStyle(el).visibility!=='visible')return false
 const bounds=el.getBoundingClientRect()
 let left=Math.max(0,bounds.left),right=Math.min(win.innerWidth,bounds.right)
 let top=Math.max(0,bounds.top),bottom=Math.min(win.innerHeight,bounds.bottom)
 for(let parent:HTMLElement|null=el;parent;parent=parent.parentElement){
   const style=win.getComputedStyle(parent)
   if(style.display==='none'||style.opacity==='0')return false
   if(parent===el)continue
   const clips=(overflow:string)=>['hidden','auto','scroll','clip'].includes(overflow)
   if(clips(style.overflowX)||clips(style.overflowY)){
     const rect=parent.getBoundingClientRect()
     if(clips(style.overflowX)){left=Math.max(left,rect.left);right=Math.min(right,rect.right)}
     if(clips(style.overflowY)){top=Math.max(top,rect.top);bottom=Math.min(bottom,rect.bottom)}
   }
 }
 return left<right&&top<bottom
}

/** Observe or focus only the exact existing native button; never arm a verdict or click a suggestion. */
export async function dispatchSuggestion(action:SuggestionAction,mayAct:()=>boolean):Promise<SuggestionReceipt|undefined>{
 if(!isSuggestionAction(action))return
 const saved=action.op==='suggestion-focus'?refs.get(action.ref):undefined
 if(action.op==='suggestion-focus')refs.delete(action.ref)
 if(!mayAct())return
 const entry=mountedReviewWorkspace(),root=entry?.workspaceRoot?.(),session=entry?.session.getState(),review=session?.review
 if(!entry||!root||!session||!review)return
 const current=()=>mayAct()&&entry===mountedReviewWorkspace()&&root===entry.workspaceRoot?.()&&root.isConnected&&entry.session.getState().review===review&&review.id===action.id&&review.change.head===action.head&&review.change.item===action.layer&&!entry.session.getState().editor&&!reviewMemory.getState().of(review).draft
 const dialogs=()=>[...root.ownerDocument.querySelectorAll<HTMLElement>('[role="dialog"],dialog[open]')].filter(visible)
 const candidates=():Offered[]=>{
   const all=dialogs(),dialog=all[0]
   if(!current()||all.length!==1||!dialog||!root.contains(dialog)||!dialog.matches('[data-ui-drive-overlay="review-verdict"]'))return []
   const found=[...dialog.querySelectorAll<HTMLButtonElement>('button[data-rv-suggestion]')].flatMap(button=>{
     const offer=native.get(button)
     return offer&&offer.review===review&&offer.current()&&visible(button)&&!button.matches(':disabled,[aria-disabled="true"]')&&button.textContent?.trim()==='Use it'?[{button,offer}]:[]
   })
   return found.filter(({offer})=>found.filter(row=>row.offer.note===offer.note).length===1)
 }
 const dialog=dialogs()[0]
 if(!current()||dialogs().length!==1||!dialog||!root.contains(dialog)||!dialog.matches('[data-ui-drive-overlay="review-verdict"]'))return
 const offered=candidates(),identity=keyOf(action),notes=reviewMemory.getState().of(review).notes
 if(action.op==='suggestion-list'){
   refs.clear()
   if(offered.length>256)return
   const suggestions=offered.map(({button,offer})=>{
     const ref=crypto.randomUUID().replaceAll('-','')
     refs.set(ref,{button,offer,identity,suggestionIdentity:offer.identity,workspace:entry,root,session,notes})
     return {ref,note:offer.note}
   })
   return current()?{action,state:{status:'observed',suggestions}}:undefined
 }
 const exact=()=>current()&&saved?.identity===identity&&saved.workspace===entry&&saved.root===root&&saved.session===entry.session.getState()&&saved.notes===reviewMemory.getState().of(review).notes&&candidates().some(row=>row.button===saved.button&&row.offer===saved.offer&&row.offer.identity===saved.suggestionIdentity)
 if(!saved||!exact())return
 saved.button.focus({preventScroll:true})
 if(!exact()||root.ownerDocument.activeElement!==saved.button)return
 return {action,state:{status:'human-handoff',control:'Use it',ref:action.ref}}
}
