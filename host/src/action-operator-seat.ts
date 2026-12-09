import { actionSelection, actionSelectionNotices, readDismissedActionIds } from 'hobkin/src/cli/action-dismissal.mjs'
import { readActionDecisions, readWaiting, dismissActionItems } from 'hobkin/src/cli/pending-read.mjs'
import type { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { hostRows } from '../../ui/src/features/actions/host.ts'
import { isActionItem, answerCommand, type WaitingRow } from '../../ui/src/features/actions/items.ts'
import { inspectActionRow } from '../../ui/src/features/actions/inspection.ts'
import type { DecisionSeat, Delivery } from './decision-operator.ts'

const projected=(snapshot:WireSnapshot)=>hostRows(snapshot).filter(isActionItem)
function receiptDelivery(row:WaitingRow,value:unknown):Delivery|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined
  const d=value as Record<string,unknown>,keys=Object.keys(d).length,to=row.item?.answerTo
  const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(v)
  if(d.recipient==='main'&&keys===3&&id(d.message)&&['queued','accepted'].includes(String(d.status))) return d as unknown as Delivery
  if(d.recipient==='routine'&&keys===3&&id(d.routine)&&d.routine===to?.id&&d.status==='durable-note')return d as unknown as Delivery
  if(d.recipient==='work'&&keys===4&&id(d.project)&&id(d.item)&&d.project===to?.slug&&d.item===to?.item&&d.status==='queued-work')return d as unknown as Delivery
  if(d.recipient==='deploy'&&keys===4&&to?.kind==='deploy'&&id(d.project)&&id(d.approval)&&d.project===to.slug&&d.approval===row.item?.id&&d.status==='queued-deploy')return d as unknown as Delivery
  if(d.recipient==='outside'&&keys===2&&to?.kind==='outside'&&d.status==='durable-inbox')return d as unknown as Delivery
  return undefined
}
/** Bind the CLI to the same native filtered Actions projection and its existing durable selection journal. */
export function actionOperatorSeat(app:Pick<HobkinApplication,'workAction'|'refresh'|'snapshot'>,binding:{home:string;dataRoot:string;epoch:string}):DecisionSeat {
  const root=binding.dataRoot
  return {...binding,
    rows:()=>{const hidden=new Set(readDismissedActionIds(root));return projected(app.snapshot as WireSnapshot).filter(row=>{const target=inspectActionRow(row)?.target;return target!==undefined&&!hidden.has(target)})},
    freshRows:()=>projected({decisions:readActionDecisions(root),waiting:readWaiting(root)}),
    dismissItem:async row=>{
      const target=inspectActionRow(row)?.target
      if(!target||actionSelection(root,target))return false
      const result=dismissActionItems(root,{id:target})
      await app.refresh().catch(()=>{})
      return result.dismissed===1&&readDismissedActionIds(root).includes(target)&&!actionSelection(root,target)
    },
    answerItem:async (row,answer)=>{
      const offered=inspectActionRow(row)
      if(!offered||!row.answers||actionSelection(root,offered.target))throw Error('Action selection is no longer current.')
      const plan=answerCommand(row.answers,answer)
      if('refused'in plan||plan.name==='work.change')throw Error('No supported Action Item answer.')
      let choice='typed'in answer ? answer.typed : offered.choices.find(choice=>choice.value===answer.value)?.label
      if(row.answers.by==='proposal'&&'value'in answer)choice=answer.value==='take'?'Take it':answer.value==='skip'?'Skip':undefined
      if(!choice)throw Error('No exact answer choice.')
      // Even a refresh failure after dispatch can leave the exact durable selection/notice.
      try {
        if(plan.name==='action.answer')await app.workAction('actionItem',plan.args.id,plan.args.value)
        else await app.workAction('typed'in plan.args?'words':'decide',plan.args.id,'typed'in plan.args?plan.args.typed:plan.args.value,{actionItem:true})
      }catch{/* require the journal below, never retry */}
      const saved=actionSelection(root,offered.target)
      if(!saved||saved.id!==offered.target||saved.choice!==choice||!readDismissedActionIds(root).includes(offered.target))throw Error('Durable selection receipt absent.')
      if(saved.outcome==='completed') {
        const delivery=receiptDelivery(row,saved.delivery)
        if(saved.delivery&&!delivery)throw Error('Recipient evidence unavailable.')
        return {status:'handler-completed',...(delivery?{delivery}:{})}
      }
      if(actionSelectionNotices(root).some(notice=>notice.id===`notice:action-answer:${offered.target}`))return {status:'selection-saved'}
      throw Error('Selection outcome is unavailable.')
    },
  }
}
