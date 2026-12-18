import { isEvidenceAction, type EvidenceAction, type EvidenceReceipt, type EvidenceState, type EvidencePart } from 'hobkin/src/cli/review-evidence-contract.mjs'
import { isProofId } from 'hobkin/src/cli/proof/window-contract.mjs'
import type { ProofRun, ProofRunSummary } from '#shared/protocol/proofs.ts'
import type { Review } from '#shared/review/types.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { AssessmentStatus, ChangeAssessment } from '#shared/review/assessment.ts'
import type { ModelRow } from '../story/node-models.ts'
import { evidenceLines, type EvidenceFacts } from './evidence.ts'
import { headerBadge, type WhatMatters } from './sidebar.ts'
import { ratingsOf, scoresLine } from './needs.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from '@/app/view-store.ts'
import { mountedReviewWorkspace } from '../state/live-session.ts'
import type { SessionStore } from '../state/session.ts'
import { changedModels, reviewedChange, reviewModelRows } from '../story/node-models.ts'
import { keep, keptOf } from '../../proofs/kept.ts'
import { failureAt, failuresOf, stepFailure } from '../../proofs/failures.ts'
import { applyGraphDisplay } from '../../proofs/graph/drive-display.ts'
import { openRunAmong } from '../../proofs/open-run.ts'

interface PanelBinding { read(part: EvidencePart): unknown; toggle(show:boolean):void; open:boolean }
interface PanelEvidence {
  session:SessionStore; open:boolean; review:Review; matters:WhatMatters; preparation:ReviewStatus|null; assessment:ChangeAssessment|null;
  status:AssessmentStatus | undefined; models:readonly ModelRow[]; seen:ReadonlySet<string>; ci:EvidenceFacts['ci']; merge:EvidenceFacts['merge'];
  panel:HTMLElement|null
  target?:EvidenceFacts['target']
}
/** The mounted panel's own records, comparisons and wording. No generation or source read. */
export function readEvidencePart(part:EvidencePart, facts:PanelEvidence):unknown{
  const {session,open,review,matters,preparation,assessment,status,models,seen,merge,ci,panel}=facts
  const state=session.getState()
  switch(part){
    case 'steps':return {open,current:state.walk.steps[state.walk.index]?.id??null,steps:state.walk.steps}
    case 'description':return {open:state.description,written:review.change.description??null}
    case 'overview':return {change:review.change,summary:matters.does,questions:matters.questions}
    case 'risks':return {badge:headerBadge(assessment,status),units:matters.units,recorded:assessment?.units??null}
    case 'evidence':return {lines:evidenceLines({nodes:review.nodes,assessment,status,parts:matters.units,models,seen,merge:merge??null,ci,candidate:review.change.head,target:facts.target}),models}
    case 'checks':return {merge:merge??null,ci:ci??null,models,comparison:preparation?.comparison??null}
    case 'metrics':return scoresLine({...ratingsOf(preparation,review.change.head),head:review.change.head,underWay:preparation?.state==='preparing'||status?.state==='queued'||status?.state==='running'})
    case 'author':return panel?.querySelector('[data-rv-author]')?.textContent?.trim()||null
    case 'tests':return review.nodes.filter(node=>node.kind==='test').map(node=>({id:node.id,title:node.title,status:node.status??null,...(node.runnerError ? {runnerError:true,testError:node.testError??null,summary:node.summary}:{}),covers:node.covers??null,supports:node.supports??null,anchors:node.anchors,ranIn:node.ranIn??null}))
    case 'source':return {files:review.files,paths:review.paths??null}
    case 'shortcuts':return panel?.closest('[data-rv-root]')?.querySelector('[data-ui-drive-overlay="shortcuts"]')?.textContent?.trim()||null
  }
}
const bindings = new WeakMap<SessionStore,PanelBinding>()
const panelListeners = new WeakMap<SessionStore,Set<(binding:PanelBinding)=>void>>()
export function bindEvidencePanel(session:SessionStore,binding:PanelBinding):()=>void {
  bindings.set(session,binding)
  panelListeners.get(session)?.forEach(listener=>listener(binding))
  return ()=>{if(bindings.get(session)===binding)bindings.delete(session)}
}
/** Resolve only when React has committed the panel to its new open state. */
function changePanel(session:SessionStore,binding:PanelBinding,want:boolean):Promise<boolean>{
  if(binding.open===want)return Promise.resolve(true)
  return new Promise(resolve=>{
    const listeners=panelListeners.get(session)??new Set<(next:PanelBinding)=>void>()
    panelListeners.set(session,listeners)
    const finish=(ok:boolean)=>{clearTimeout(timer);listeners.delete(observe);resolve(ok)}
    const observe=(next:PanelBinding)=>{if(next.open===want)finish(true)}
    const timer=setTimeout(()=>finish(false),1000)
    listeners.add(observe)
    binding.toggle(want)
  })
}

/** A PR's recorded reference is necessary; a coincidentally equal hash in another repository isn't linkage. */
export function linkedProof(review: Review, run: ProofRunSummary): boolean {
  const change=review.change
  if(run.head!==change.head)return false
  if(review.id.startsWith('change:'))return run.project===change.project&&run.item===change.item
  return review.models?.some(model=>model.run===run.id&&model.spec===run.spec)===true
}

/** Only focus the exact, mounted native button. No click, key or checker dispatch. */
export function focusProofRepeat(root: HTMLElement | null | undefined, id: string, current: () => boolean): boolean {
  if(!root?.isConnected||!current())return false
  const buttons=[...root.querySelectorAll<HTMLElement>('[data-rv-proof] [data-proof-repeat]')].filter(button=>button.dataset.proofRepeat===id&&button.isConnected&&button.getClientRects().length>0&&!button.matches(':disabled,[aria-disabled="true"]'))
  if(buttons.length!==1||!current())return false
  const button=buttons[0]!
  button.focus({preventScroll:true})
  return current()&&root.isConnected&&button.isConnected&&root.ownerDocument.activeElement===button&&!button.matches(':disabled,[aria-disabled="true"]')
}
interface ProofAccess { read(id:string):Promise<ProofRun>; focusRepeat(id:string,current:()=>boolean):boolean; runs():readonly ProofRunSummary[]; full(id:string,siblings:readonly string[]):void }
const proofAccess:ProofAccess={read:id=>runCommand('proof.get',{id}),focusRepeat:(id,current)=>focusProofRepeat(mountedReviewWorkspace()?.workspaceRoot?.(),id,current),runs:()=>hostStore.getState().proofs?.runs??[],full:openRunAmong}

type ProofAction=Extract<EvidenceAction,{run:string}>
/** Inspection touches only the read owner. Repeat hands the exact native control to the human. */
export async function driveLinkedProof(session:SessionStore, action:ProofAction, allowed:()=>boolean, access:ProofAccess, repository?:string):Promise<EvidenceState|undefined>{
  const initial=session.getState(), review=initial.review
  const current=()=>allowed()&&session.getState().review===review
  const selected=()=>current()&&session.getState().proof?.run===action.run
  if(!current()||review.id!==action.id||review.change.project!==action.repo&&repository!==action.repo||review.change.head!==action.head||review.change.item!==action.layer||action.op!=='proof-open'&&!selected())return
  const run=await access.read(action.run)
  if(!current()||run.id!==action.run||!linkedProof(review,run)||action.op!=='proof-open'&&!selected())return
  const change=reviewedChange(review)
  if(!change)return
  const siblings=reviewModelRows({runs:access.runs().filter(candidate=>linkedProof(review,candidate))},change,changedModels(review.files),review.models).flatMap(row=>row.spec===run.spec?[run.id]:row.run?[row.run]:[])
  if(!siblings.includes(run.id))siblings.push(run.id)
  let target=run.id, status:'recorded'|'checking'|'requested'|'closed'=run.outcome==='checking'?'checking':'recorded'
  const before=keptOf(run.id)
  if(action.op==='proof-open'){
    const failure=action.failure===null?null:failuresOf(run)[action.failure-1]
    if(action.failure!==null&&(!failure||failure.part!==action.part))return
    if(action.part==='graph'&&!run.graph&&!run.trace?.length||action.part==='math'&&!run.definitions.length&&!run.proof?.obligations.length)return
    keep(target,kept=>failure?failureAt({...kept,landing:null},failure,action.failure!-1):{...kept,tab:action.part,landing:null})
    session.getState().openProof(run.id)
  }else if(action.op==='proof-next'||action.op==='proof-previous'){
    const index=siblings.indexOf(run.id);const next=siblings[index+(action.op==='proof-next'?1:-1)]
    if(!next||!isProofId(next))return
    const candidate=await access.read(next)
    if(!selected()||candidate.id!==next||!linkedProof(review,candidate))return
    target=next;status=candidate.outcome==='checking'?'checking':'recorded';session.getState().openProof(target,initial.proof?.from)
  }else if(action.op==='proof-next-failure'||action.op==='proof-previous-failure'){
    const failures=failuresOf(run),index=stepFailure(failures.length,before.failure,action.op==='proof-next-failure'?1:-1)
    if(index===null)return
    keep(run.id,kept=>failureAt(kept,failures[index]!,index))
  }else if(action.op==='proof-search'){
    if(!applyGraphDisplay(run,{search:action.query}))return
    keep(run.id,{tab:'graph'})
  }else if(action.op==='proof-repeat'){
    if(run.outcome==='checking'||access.runs().some(candidate=>candidate.id===run.id&&candidate.outcome==='checking')||!selected())return
    // A paint receipt expires; it must never own admission. The native control retains the existing explicit repeat path.
    if(!access.focusRepeat(run.id,selected)||!selected())return
    const kept=keptOf(run.id)
    return {run:run.id,part:kept.tab,failure:kept.failure===null?null:kept.failure+1,status:'human-handoff',command:`hobkin proof again ${run.id}`}
  }else if(action.op==='proof-full'){
    if(!selected())return
    access.full(target,siblings.includes(target)?siblings:[target,...siblings]);status='requested'
  }else if(action.op==='proof-close'){
    session.getState().closeProof();status='closed'
  }
  const kept=keptOf(target)
  return {run:target,part:kept.tab,failure:kept.failure===null?null:kept.failure+1,status,...(action.op==='proof-search'?{query:kept.graph.query}:{})}
}

export async function dispatchReviewEvidence(action:EvidenceAction,mayAct:()=>boolean):Promise<EvidenceReceipt|undefined>{
  if(!isEvidenceAction(action)||!mayAct())return
  const entry=mountedReviewWorkspace();if(!entry)return
  const session=entry.session, before=session.getState(), review=before.review as Review & {memoryScope?:string}
  const owner=hostStore.getState()
  const repository=review.id.startsWith('change:')?owner.work?.projects.find(project=>project.slug===review.change.project)?.repo??undefined:undefined
  const same=()=>{
    const host=hostStore.getState(), view=useView.getState()
    return mayAct()&&mountedReviewWorkspace()===entry&&entry.workspaceReady?.()===true&&entry.workspaceEpoch===owner.epoch&&isLive(host)&&host.snapshotReady&&host.snapshot.connection==='connected'&&owner.home===host.home&&owner.epoch===host.epoch&&!!host.home&&review.memoryScope===`host:${host.home}`&&view.screen==='review'&&view.openReview===action.id&&session.getState().review===review&&review.id===action.id&&(review.change.project===action.repo||repository===action.repo)&&review.change.head===action.head&&review.change.item===action.layer
  }
  if(!same())return
  if('run' in action){const state=await driveLinkedProof(session,action,same,proofAccess,repository);if(state)return {action,state};return}
  const binding=bindings.get(session);if(!binding)return
  if(action.op==='evidence-read') {
    const data=binding.read(action.part);if(data===undefined||!same())return
    return {action,state:{part:action.part,data}}
  }
  const want=action.op==='evidence-open';if(action.part==='description'){
    if(review.change.description===undefined)return
    if(before.description!==want)before.toggleDescription()
    if(session.getState().description!==want)return
  }else if(!await changePanel(session,binding,want))return
  if(!same())return
  return {action,state:{part:action.part,open:want}}
}
