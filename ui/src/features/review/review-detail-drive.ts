import {isReviewDetailAction,type ReviewDetailAction,type ReviewDetailReceipt} from 'hobkin/src/cli/review-detail-contract.mjs'
import {isCodeAction} from 'hobkin/src/cli/review-code-contract.mjs'
import {isEvidenceAction} from 'hobkin/src/cli/review-evidence-contract.mjs'
import {isNotesAction} from 'hobkin/src/cli/review-notes-contract.mjs'
import {isVerdictFocusAction} from 'hobkin/src/cli/review-verdict-focus-contract.mjs'
import {targetOfReviewId} from '#shared/review/ids.ts'
import {useView} from '@/app/view-store.ts'
import {hostStore,runCommand} from '@/lib/host/client.ts'
import {mountedReviewWorkspace} from './state/live-session.ts'
import {reviewMemory} from './state/context.tsx'
import {actOnReviewCode} from './diff/code-drive.ts'
import {dispatchReviewJourney} from './review-journey-drive.ts'
import {dispatchReviewEvidence} from './panel/evidence-drive.ts'
import {dispatchNotes,stageReviewDiscussion} from './notes/notes-drive.ts'
import {isSuggestionAction} from 'hobkin/src/cli/review-suggestion-contract.mjs'
import {dispatchSuggestion} from './review-suggestion-drive.ts'
import {dispatchVerdictFocus} from './review-verdict-drive.ts'

/** All detail actions are bound to the exact prepared mounted reader and its live host seat. */
export async function dispatchReviewDetail(action:ReviewDetailAction,mayAct:()=>boolean):Promise<ReviewDetailReceipt|undefined>{
 if(!isReviewDetailAction(action))return
 const entry=mountedReviewWorkspace(),host=hostStore.getState(),review=entry?.session.getState().review
 if(!entry||!review||!host.home)return
 const target=targetOfReviewId(action.id)
 const repo=target?.kind==='change'?host.work?.projects.find(p=>p.slug===target.slug)?.repo:target?.kind==='pull'?`${target.owner}/${target.repo}`:undefined
 const same=()=>{const current=hostStore.getState(),view=useView.getState();return mayAct()&&current.home===host.home&&current.epoch===host.epoch&&current.snapshotReady&&current.snapshot.connection==='connected'&&entry===mountedReviewWorkspace()&&entry.workspaceEpoch===current.epoch&&entry.workspaceReady?.()===true&&entry.workspaceRoot?.()?.isConnected===true&&view.screen==='review'&&view.openReview===action.id&&review===entry.session.getState().review&&review.id===action.id&&review.change.head===action.head&&review.change.item===action.layer&&(review.change.project===action.repo||repo===action.repo&&target?.kind==='change'&&review.change.project===target.slug)&&(review as {memoryScope?:string}).memoryScope===`host:${current.home}`}
 if(!same())return
 const read=async(fileId:string)=>{if(!same())throw Error('The review moved.');const file=await runCommand('review.file',{id:action.id,fileId,exactHead:action.head,snapshot:review.snapshot});if(!same())throw Error('The review moved.');return file}
 if(isCodeAction(action))return actOnReviewCode(entry.session,reviewMemory,action,same,read)
 if(isEvidenceAction(action))return dispatchReviewEvidence(action,same)
 if(isNotesAction(action)){const state=await dispatchNotes(action,entry.session,reviewMemory,same,stageReviewDiscussion,read,action.repo);return state?{action,state}:undefined}
 if(isSuggestionAction(action))return dispatchSuggestion(action,same)
 if(isVerdictFocusAction(action))return dispatchVerdictFocus(action,same)
}

/** `open review … --file|--proof` uses the existing exact prepared journey before touching details. */
export async function openReviewDetail(action:ReviewDetailAction,mayAct:()=>boolean,painted:(screen:string)=>boolean):Promise<ReviewDetailReceipt|undefined>{
 const current=mountedReviewWorkspace()?.session.getState().review
 if((action.op==='proof-open'||action.op==='code'&&'file' in action)&&(!current||current.id!==action.id||current.change.head!==action.head||current.change.item!==action.layer||useView.getState().screen!=='review')){
   const opened=await dispatchReviewJourney({kind:'review-journey',op:'open',id:action.id,repo:action.repo,head:action.head,layer:action.layer},mayAct,painted)
   if(!opened||!mayAct())return
 }
 return dispatchReviewDetail(action,mayAct)
}
