import { flushSync } from 'react-dom'
import type { StoreApi } from 'zustand/vanilla'
import { isNotesAction, type NotesAction, type NotesReceipt } from '../../../../../packages/hobkin/src/cli/review-notes-contract.mjs'
import { hashLines, lineCount } from '#shared/review/lines.ts'
import { sha256 } from '#shared/review/sha256.ts'
import { type ReviewFileContents, type Review } from '#shared/review/types.ts'
import { bindNoteDraft, draftMatches, noteTarget, discussionMessage, whereInWords, type Note } from '#shared/review/notes.ts'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { agentDraftOf, changeAgentDraft, observeAgentDraft } from '@/features/work/use-agent-draft.ts'
import { useView } from '@/app/view-store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { useAgentPrompt } from '@/features/chat/prompt-target.ts'
import { useReviewAgent } from '../agent/agent-store.ts'
import { partsInFile, stepShowing } from '../state/look.ts'
import type { MemoryState } from '../state/memory.ts'
import { reviewNodesOf, type Session, type SessionStore } from '../state/session.ts'
import { mountedReviewWorkspace, subscribeMountedReviewWorkspace } from '../state/live-session.ts'

type Place=Pick<Note,'step'|'target'>
type ReadFile=(id:string)=>Promise<ReviewFileContents>
type NativeDiscussion = {kind:'discuss'} | {kind:'ask';text:string;stage:()=>boolean;undo:()=>void;owned:()=>boolean;watch:(listener:()=>void)=>()=>void}
export interface DiscussionRequest {id:string;repo:string;head:string;layer:string;snapshot:string;recipient:string|null;text:string;native?:NativeDiscussion}
export type DiscussionResult={status:'requested'|'declined'|'failed';recipient?:string}|{status:'admitted';recipient:string}
export type RequestDiscussion=(request:DiscussionRequest,stillCurrent:()=>boolean)=>Promise<DiscussionResult>
const sameValue=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)

/** What the native note editor is on, rather than a caller-supplied node/file/range. */
function observedPlace(s:Session):Place|null {
  const step=s.view.story[s.story.step];if(!step)return null
  const selection=s.selection
  if(s.look==='code'){
    const file=s.review.files.find(f=>f.id===s.diff.file)
    if(selection&&selection.fileId!==file?.id)return null
    const part=file?partsInFile(s.review.nodes,file)[0]:undefined
    const target:Note['target']=selection??(part?{kind:'node',node:part.id}:{kind:'step'})
    return {step:stepShowing(s.view.story,id=>reviewNodesOf(s.view,id),id=>s.review.nodes.find(n=>n.id===id),target)??step.id,target}
  }
  if(selection&&(!s.code||!s.nodeOf.get(s.code)?.anchors.some(a=>a.fileId===selection.fileId)))return null
  const on=s.story.detour??s.pointed
  return {step:step.id,target:noteTarget({step:step.id,detour:on?(s.view.groups[on]?.tests[0]??on):null,wire:s.wire,selection})}
}

/** A detached target can be read in a list, but never edited, removed, submitted, or used for a new question. */
async function validPlace(review:Review,p:Place|null,read?:ReadFile):Promise<boolean> {
  if(!p||!review.story.some(s=>s.id===p.step))return false
  const t=p.target
  if(t.kind==='step')return true
  if(t.kind==='node')return review.nodes.some(n=>n.id===t.node)
  if(t.kind==='wire')return review.edges.some(e=>e.id===t.wire)
  const file=review.files.find(f=>f.id===t.fileId)
  if(!file||file.binary||!read||!['added','deleted'].includes(t.side)||!Number.isSafeInteger(t.startLine)||!Number.isSafeInteger(t.endLine)||t.startLine<1||t.endLine<t.startLine)return false
  try{
    const contents=await read(t.fileId)
    const text=t.side==='added'?contents.head:contents.base
    return contents.fileId===file.id&&contents.path===file.path&&!contents.binary&&text!==null&&t.endLine<=lineCount(text)&&hashLines(text,t.startLine,t.endLine)===t.hash
  }catch{return false}
}

const inFlight=new WeakSet<SessionStore>()
function current(session:SessionStore,memory:StoreApi<MemoryState>,previous?: Pick<NotesReceipt,'draft'|'editor'>):NotesReceipt {
  const s=session.getState(), review=s.review
  const notes=memory.getState().notesOf(review), draft=memory.getState().of(review).draft
  const agentState=useReviewAgent.getState().of(review.id)
  const agent={open:agentState.open,busy:agentState.busy,recipient:agentState.hobkin,pending:s.asks.map(({key,state})=>({key,state}))}
  const target=observedPlace(s)
  const revision=sha256(JSON.stringify([review.id,review.change.project,review.change.head,review.change.item,review.snapshot,target,s.look,s.diff.file,s.code,s.move.key,notes,previous?previous.draft:draft,previous?previous.editor:s.editor,agent]))
  return {revision,target,notes,draft,editor:s.editor,agent,discussion:'none',shown:null}
}

/** The only operator-side write path: native user memory or an explicitly injected discussion request. */
export async function dispatchNotes(action:NotesAction,session:SessionStore,memory:StoreApi<MemoryState>,mayAct:()=>boolean,requestDiscussion?:RequestDiscussion,readFile?:ReadFile,verifiedRepo?:string):Promise<NotesReceipt|undefined> {
  if(!isNotesAction(action)||!mayAct())return
  const initial=session.getState(), review=initial.review
  const same=()=>{const r=session.getState().review;return mayAct()&&r===review&&r.id===action.id&&(verifiedRepo??r.change.project)===action.repo&&r.change.head===action.head&&r.change.item===action.layer&&r.snapshot===review.snapshot}
  if(!same())return
  const before=current(session,memory)
  if(action.op==='notes-list'||action.op==='notes-agent')return same()?before:undefined
  if(!('revision' in action)||before.revision!==action.revision||inFlight.has(session))return
  let expected:Pick<NotesReceipt,'editor'|'draft'>|undefined
  const exact=()=>same()&&current(session,memory,expected?before:undefined).revision===before.revision&&(!expected||sameValue(current(session,memory).editor,expected.editor)&&sameValue(current(session,memory).draft,expected.draft))
  const check=async(p:Place|null)=>await validPlace(review,p,readFile)&&exact()
  const receipt=(discussion:NotesReceipt['discussion']='none',shown:string|null=null)=>same()?{...current(session,memory),discussion,shown}:undefined
  const m=memory.getState()
  const idle=()=>!before.editor&&!before.draft
  const note='note' in action?before.notes.find(n=>n.id===action.note):undefined
  switch(action.op){
    case 'notes-show': {
      if(!note||!idle()||!await check(note)||!session.getState().notes.some(n=>n.id===note.id))return
      initial.showNote(note.id)
      const after=session.getState(), t=note.target
      const shown=t.kind==='step'?after.story.step===after.view.stepOf[note.step]:t.kind==='wire'?after.wire===t.wire:t.kind==='node'?after.story.detour===t.node||after.focus.includes(t.node):after.look==='code'?after.diff.file===t.fileId&&sameValue(after.diff.at,{side:t.side,startLine:t.startLine,endLine:t.endLine}):sameValue(after.selection,t)
      return shown?receipt('none',note.id):undefined
    }
    case 'notes-remove':case 'notes-edit': {
      if(!note||note.author!=='user'||note.sent!=null||!idle()||!await check(note))return
      if(action.op==='notes-remove')m.removeNote(review,note.id)
      else m.editNote(review,note.id,{text:action.text,intent:action.intent})
      return receipt()
    }
    case 'notes-add':case 'notes-draft': {
      const p=before.target
      if(!idle()||!p||!await check(p))return
      if(action.op==='notes-add')m.addNote(review,{...p,intent:action.intent,text:action.text,author:'user'})
      else {m.setDraft(review,{intent:action.intent,text:action.text,binding:bindNoteDraft(review,p)});session.setState({editor:p})}
      return receipt()
    }
    case 'notes-cancel': {
      if(!before.editor||!before.draft||!exact())return
      if(!draftMatches(before.draft,review,before.editor))return
      initial.closeEditor();return receipt()
    }
    case 'notes-reopen': {
      const p=before.target
      if(!before.draft||before.draft.editing||before.editor||!p||!draftMatches(before.draft,review,p)||!await check(p))return
      session.setState({editor:p});return receipt()
    }
    case 'notes-save': {
      const e=before.editor,d=before.draft
      if(!e||!d||e.ask||e.editing||d.editing||!d.text.trim()||!await check(e))return
      if(!draftMatches(d,review,e))return
      initial.saveNote();return receipt()
    }
    case 'notes-ask':case 'notes-discuss': {
      if(!requestDiscussion||!idle()||before.agent.busy)return
      const waiting=action.op==='notes-discuss'?before.notes.filter(n=>n.author==='user'&&n.intent==='question'&&n.sent==null):[]
      if(action.op==='notes-discuss'&&!waiting.length)return
      if(action.op==='notes-ask'&&!await check(before.target))return
      for(const n of waiting)if(!await check(n))return
      const text=action.op==='notes-ask'&&before.target?`${whereInWords(review,before.target)}\n${action.text.trim()}`:discussionMessage(review,waiting)
      if(!text||!exact())return
      const anchoredText=`Review ${review.id} · layer ${review.change.item} · exact head ${review.change.head}\n${text}`
      let native:NativeDiscussion|undefined
      if(!before.agent.recipient){
        if(action.op==='notes-discuss')native={kind:'discuss'}
        else if(action.op==='notes-ask'&&before.target){
          const editor={...before.target,ask:true as const}
          const draft={intent:'question' as const,text:action.text.trim(),binding:bindNoteDraft(review,before.target)}
          let staged=false
          const owned=()=>staged&&memory.getState().of(review).draft===draft
          const undo=()=>{
            if(!owned())return
            staged=false
            expected=undefined
            if(session.getState().editor===editor)session.setState({editor:null})
            if(memory.getState().of(review).draft===draft)memory.getState().setDraft(review,null)
          }
          native={kind:'ask',text:draft.text,owned,undo,watch:listener=>memory.subscribe(listener),stage:()=>{
            if(staged||!exact())return false
            staged=true
            // The editor has already been resolved against the native selection and line hashes. Do not let
            // startNote reopen an existing same-line note or let a focus event choose a different target.
            expected={draft,editor}
            m.setDraft(review,draft)
            if(!same()||current(session,memory,before).revision!==before.revision||!owned()||session.getState().editor){undo();return false}
            session.setState({editor})
            if(!exact()){undo();return false}
            return true
          }}
        }
      }
      inFlight.add(session)
      try{
        const result=await requestDiscussion({id:action.id,repo:action.repo,head:action.head,layer:action.layer,snapshot:review.snapshot,recipient:before.agent.recipient,text:anchoredText,native},exact)
        if(!exact()){if(native?.kind==='ask')native.undo();return}
        if(expected&&result.status!=='requested'){if(native?.kind==='ask')native.undo();return receipt(result.status)}
        if(result.status==='admitted'){
          if(!before.agent.recipient||result.recipient!==before.agent.recipient)return
          // Acknowledgement of admission, never an answer. Only admitted unchanged user questions leave the queue.
          if(waiting.length)m.markSent(review,waiting.map(n=>n.id),Date.now())
        }
        return receipt(result.status)
      }catch{const valid=exact();if(native?.kind==='ask')native.undo();return valid?receipt('failed'):undefined}
      finally{inFlight.delete(session)}
    }
  }
}

/** A visible native control, never a hidden second copy or a control behind an open dialog. */
function nativeControl<T extends HTMLElement>(root:HTMLElement,selector:string):T|undefined {
  const visible=(el:HTMLElement)=>el.isConnected&&el.getClientRects().length>0&&!el.closest('[hidden],[inert],[aria-hidden="true"]')&&root.ownerDocument.defaultView?.getComputedStyle(el).visibility==='visible'
  if([...root.ownerDocument.querySelectorAll<HTMLElement>('[role="dialog"],dialog[open]')].some(visible))return
  const controls=[...root.querySelectorAll<T>(selector)].filter(el=>visible(el)&&!el.matches(':disabled,[aria-disabled="true"]'))
  return controls.length===1?controls[0]:undefined
}

/** Focuses the native Ask/Discuss control or the existing review agent composer. No worker, provider or send command. */
export const stageReviewDiscussion:RequestDiscussion=async(request,stillCurrent)=>{
  if(typeof document==='undefined'||!stillCurrent())return {status:'declined'}
  const entry=mountedReviewWorkspace(), seat=hostStore.getState(), original=entry?.session.getState().review
  const pinned=()=>{
    const review=entry?.session.getState().review,view=useView.getState(),host=hostStore.getState(),agent=useReviewAgent.getState().of(request.id)
    return !!entry&&original===review&&entry===mountedReviewWorkspace()&&view.screen==='review'&&view.openReview===request.id&&host.home===seat.home&&host.epoch===seat.epoch&&host.snapshot.connection===seat.snapshot.connection&&host.snapshotReady===seat.snapshotReady&&review?.id===request.id&&review.change.item===request.layer&&review.change.head===request.head&&review.snapshot===request.snapshot&&(!request.recipient||agent.open)&&agent.hobkin===request.recipient
  }
  if(!pinned())return {status:'declined'}
  if(!request.recipient){
    const root=entry?.workspaceRoot?.(),native=request.native
    if(!root||!entry||!native||!entry.workspaceReady?.()||seat.snapshot.connection!=='connected'||!seat.snapshotReady||entry.workspaceEpoch!==seat.epoch)return {status:'declined'}
    const ready=()=>pinned()&&entry.workspaceRoot?.()===root&&entry.workspaceReady?.()===true&&root.isConnected
    if(useAgentPrompt.getState().agent!==null)return {status:'declined'}
    const selector=native.kind==='ask'?'textarea[data-rv-ask-input]':'button[data-discuss]'
    let box=nativeControl<HTMLElement>(root,selector)
    // Code view mounts its inline editor only after an editor target exists. The enabled native Discuss
    // control proves this is the connected review, but only the new inline editor may receive focus.
    const inline=native.kind==='ask'&&entry.session.getState().look==='code'
    if((!box&&(!inline||!nativeControl(root,'button[data-discuss]')))||!ready()||!stillCurrent())return {status:'declined'}
    if(native.kind==='ask'){
      const input=box as HTMLTextAreaElement|undefined
      if(input&&(input.value||input.readOnly))return {status:'declined'}
      let staged=false
      flushSync(()=>{staged=native.stage()})
      const shown=nativeControl<HTMLTextAreaElement>(root,selector)
      if(!staged||!ready()||!stillCurrent()||!shown||input&&shown!==input||shown.value!==native.text||shown.readOnly||!nativeControl(root,'button[data-rv-ask-send]')){native.undo();return {status:'failed'}}
      box=shown
    }
    if(!box)return {status:'declined'}
    box.focus({preventScroll:true})
    if(!ready()||!stillCurrent()||nativeControl(root,selector)!==box||root.ownerDocument.activeElement!==box||native.kind==='ask'&&!nativeControl(root,'button[data-rv-ask-send]')){if(native.kind==='ask')native.undo();return {status:'failed'}}
    if(native.kind==='ask'){
      const subscriptions:(()=>void)[]=[]
      const dispose=()=>subscriptions.splice(0).forEach(stop=>stop())
      const invalidate=()=>{if(!native.owned())dispose();else if(!ready()){dispose();native.undo()}}
      subscriptions.push(native.watch(invalidate),entry.session.subscribe(invalidate),subscribeMountedReviewWorkspace(invalidate),useView.subscribe(invalidate),hostStore.subscribe(invalidate),useReviewAgent.subscribe(invalidate))
      invalidate()
      if(!ready()||!stillCurrent())return {status:'failed'}
    }
    return {status:'requested'}
  }
  const agent=useReviewAgent.getState().of(request.id)
  if(!agent.open||agent.busy||agent.hobkin!==request.recipient||useAgentPrompt.getState().agent!==null)return {status:'declined'}
  const pane=[...document.querySelectorAll<HTMLElement>('[data-review-agent]')].filter(el=>el.dataset.reviewAgent===request.id&&el.isConnected)
  if(pane.length!==1)return {status:'declined'}
  const agentId=hobkinAgentId(request.recipient)
  const boxes=[...pane[0]!.querySelectorAll<HTMLTextAreaElement>('textarea[data-agent-input][data-chat-draft-writable="true"]')].filter(el=>el.dataset.agentInput===agentId&&el.isConnected&&!el.disabled&&!el.readOnly)
  if(boxes.length!==1)return {status:'declined'}
  const box=boxes[0]!
  const form=box.closest('form')
  if(!form||box.value||agentDraftOf(agentId)||form.querySelector('[data-chat-image-id]')||!stillCurrent())return {status:'declined'}
  changeAgentDraft(agentId,now=>now||request.text)
  const failed=()=>{changeAgentDraft(agentId,now=>now===request.text?'':now);return {status:'failed' as const}}
  if(agentDraftOf(agentId)!==request.text||!stillCurrent()||!box.isConnected)return failed()
  box.focus({preventScroll:true})
  if(!stillCurrent()||!pinned()||!box.isConnected||document.activeElement!==box)return failed()
  // Only text we just staged is owned here. A user edit or native send ends ownership; a replaced review/seat/recipient
  // invalidates the unchanged handoff without clearing unrelated or user-edited text.
  const subscriptions:(()=>void)[]=[]
  const dispose=()=>subscriptions.splice(0).forEach(stop=>stop())
  const invalidate=()=>{if(!pinned()){dispose();changeAgentDraft(agentId,now=>now===request.text?'':now)}}
  subscriptions.push(observeAgentDraft(agentId,()=>{if(agentDraftOf(agentId)!==request.text)dispose()}),entry!.session.subscribe(invalidate),subscribeMountedReviewWorkspace(invalidate),useView.subscribe(invalidate),hostStore.subscribe(invalidate),useReviewAgent.subscribe(invalidate))
  invalidate()
  return {status:'requested',recipient:request.recipient}
}
