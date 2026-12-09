import { isAlertWindowAction, matchesAlertWindowReceipt, type AlertResponse, type AlertWindowAction, type AlertWindowReceipt, type AlertWindowRow } from 'hobkin/src/cli/alerts-window-contract.mjs'

export interface AlertCapture {seat:string;receipt:AlertWindowReceipt}
export interface AlertNavigation<C extends AlertCapture> {
  capture(op:AlertWindowAction['op']):C|null
  canNavigate(capture:C,row:AlertWindowRow,action:AlertWindowAction):boolean
  /** Reveals only a current already-offered banner or a notification destination. */
  reveal(capture:C,row:AlertWindowRow):boolean
  painted():Promise<void>
  shown(capture:C,row:AlertWindowRow):boolean
  /** Focuses a native control. Not a click, response, receipt write, or confirmation. */
  focus(capture:C,row:AlertWindowRow,response:AlertResponse):boolean
}
const refusal=()=>Error('That exact alert or native control is no longer available in this window.')

/** The entire shell action authority for alerts. The ports have no permission, delivery, or response operations. */
export async function runAlertWindow<C extends AlertCapture>(action:AlertWindowAction,port:AlertNavigation<C>,mayAct:()=>boolean):Promise<AlertWindowReceipt> {
  if (!isAlertWindowAction(action)||!mayAct()) throw refusal()
  const initial=port.capture(action.op)
  if (!initial) throw refusal()
  const finish=(receipt:AlertWindowReceipt)=>{
    if (!mayAct()||!matchesAlertWindowReceipt(action,receipt)) throw refusal()
    return receipt
  }
  if (action.op==='status'||action.op==='list') return finish(initial.receipt)
  if (!('id' in action)) throw refusal()
  const current=()=>{
    const capture=port.capture(action.op)
    if (!capture||capture.seat!==initial.seat||!mayAct()) throw refusal()
    const rows=capture.receipt.rows.filter(row=>row.id===action.id)
    if(rows.length!==1 || !port.canNavigate(capture,rows[0]!,action)) throw refusal()
    return {capture,row:rows[0]!}
  }
  let {capture,row}=current()
  if ('responses' in row) {
    if (!row.responses.length || action.op==='respond'&&!row.responses.includes(action.response)) throw refusal()
  } else if (action.op==='respond') throw refusal()
  if (!port.reveal(capture,row)) throw refusal()
  await port.painted()
  ;({capture,row}=current())
  if (!port.shown(capture,row)) throw refusal()
  if (action.op==='respond') {
    const response=action.response
    if (!('responses' in row)||row.state!=='banner'||!row.responses.includes(response)||!port.focus(capture,row,response)) throw refusal()
    ;({capture,row}=current())
    if (!port.shown(capture,row)) throw refusal()
    const effect=response==='snooze'?'local-snooze':response==='dismiss'?'local-dismiss':'focus-answer'
    return finish({...capture.receipt,navigation:{id:row.id,status:'human-handoff',response,effect}})
  }
  return finish({...capture.receipt,navigation:{id:row.id,status:'revealed'}})
}
