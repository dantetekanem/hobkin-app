import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isDecisionOperatorRequest, type DecisionOperatorRequest, type ActionAnswer } from 'hobkin/src/cli/decision-operator-contract.mjs'
import { isActionWindowRow } from 'hobkin/src/cli/action-window-contract.mjs'
import { inspectActionRow } from '../../ui/src/features/actions/inspection.ts'
import { answerCommand, type WaitingRow } from '../../ui/src/features/actions/items.ts'

export type Delivery = {recipient:'main';message:string;status:'queued'|'accepted'}|{recipient:'routine';routine:string;status:'durable-note'}|{recipient:'outside';status:'durable-inbox'}|{recipient:'work';project:string;item:string;status:'queued-work'}|{recipient:'deploy';project:string;approval:string;status:'queued-deploy'}
export interface DecisionSeat {
  home:string; dataRoot:string; epoch:string
  /** What the native screen currently projects; the second checks authoritative persisted identity. */
  rows():WaitingRow[]
  freshRows():WaitingRow[]
  answerItem(row:WaitingRow,answer:ActionAnswer):Promise<{status:'handler-completed'|'selection-saved';delivery?:Delivery}>
  dismissItem(row:WaitingRow):Promise<boolean>
}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
function refOf(seat:DecisionSeat,row:WaitingRow) {
  return createHash('sha256').update(JSON.stringify([seat.home,seat.dataRoot,seat.epoch,row])).digest('hex')
}
const exact=(rows:WaitingRow[],id:string)=>{const matches=rows.filter(row=>row.id===id);return matches.length===1?matches[0]!:null}
const refusal=(code:'stale'|'invalid'|'unavailable'|'unsupported'|'declined'|'busy'|'indeterminate')=>({ok:false as const,code})
export class DecisionOperator {
  private readonly pending = new Set<string>()
  private readonly capture:()=>DecisionSeat|null
  private readonly confirm?: (prompt:string,signal:AbortSignal)=>Promise<boolean>
  constructor(capture:()=>DecisionSeat|null,confirm?: (prompt:string,signal:AbortSignal)=>Promise<boolean>) {this.capture=capture;this.confirm=confirm}
  async run(request:DecisionOperatorRequest,signal:AbortSignal,expected:{home:string;dataRoot:string}) {
    const seat=this.capture()
    if(!seat||seat.home!==expected.home||seat.dataRoot!==expected.dataRoot||signal.aborted)return refusal('unavailable')
    const latest=()=>{const next=this.capture();return !signal.aborted&&next?.epoch===seat.epoch&&next.home===seat.home&&next.dataRoot===seat.dataRoot?next:null}
    const base={ok:true as const,home:seat.home,op:request.op}
    if(request.op==='list'||request.op==='show') {
      const rows=seat.rows().map(row=>({row,offered:inspectActionRow(row)}))
      if(rows.some(({offered})=>!isActionWindowRow(offered))||new Set(rows.map(({row})=>row.id)).size!==rows.length)return refusal('unavailable')
      const selected=request.op==='show'?rows.filter(({row})=>row.id===request.id):rows
      if(request.op==='show'&&selected.length!==1)return refusal('unavailable')
      if(!latest())return refusal('stale')
      return {...base,rows:selected.map(({row,offered})=>({...offered,ref:refOf(seat,row)}))}
    }
    const initial=exact(seat.rows(),request.id),offered=initial&&inspectActionRow(initial)
    if(!initial||!isActionWindowRow(offered)||refOf(seat,initial)!==request.ref)return refusal('stale')
    if(!this.confirm)return refusal('unsupported')
    let chosen='Dismiss without answering.',given:ActionAnswer|undefined
    if(request.op==='answer') {
      if('number'in request.answer){const choice=offered.choices[request.answer.number-1];if(!choice)return refusal('invalid');given={value:choice.value}}
      else given=request.answer
      if(!initial.answers||'refused' in answerCommand(initial.answers,given))return refusal('invalid')
      if('typed' in given) {if(!offered.typed)return refusal('invalid');chosen=given.typed}
      else {const value=given.value,choices=offered.choices.filter(choice=>choice.value===value);if(choices.length!==1)return refusal('invalid');chosen=`${choices[0]!.label} (value: ${value})`}
    } else if(!offered.dismiss)return refusal('invalid')
    const key=`${seat.epoch}:${request.id}`
    if(this.pending.has(key))return refusal('busy')
    this.pending.add(key)
    try {
      const title=initial.item?.question??initial.question.question
      const target=initial.item?.answerTo
      const prompt=`Exact ID: ${request.id}\nRecipient/card target: ${target?.kind??offered.source} ${offered.target} ${JSON.stringify(offered.references)}\nSelection: ${chosen}\nAction Item question:\n${title}\n${request.op==='dismiss'?'Dismiss without answering.':'This may hand off work or start an action. Approval does not establish its successful execution.'}`
      if(prompt.length>16000)return refusal('invalid')
      if(!await this.confirm(prompt,signal))return refusal('declined')
      const after=latest(),current=after&&exact(after.rows(),request.id),fresh=after&&exact(after.freshRows(),request.id)
      if(!after||!current||!fresh||refOf(after,current)!==request.ref||!same(current,fresh))return refusal('stale')
      if(request.op==='dismiss') {
        if(!await after.dismissItem(current)||!latest())return refusal('indeterminate')
        return {...base,id:request.id,status:'dismissed-unanswered'}
      }
      if(!given)return refusal('invalid')
      const receipt=await after.answerItem(current,given)
      return latest()?{...base,id:request.id,...receipt}:refusal('indeterminate')
    } catch {return refusal('indeterminate')}
    finally {this.pending.delete(key)}
  }
}

/** The only admitted verbs are the specific Action Item operations above, never a host command name. */
export function decisionOperatorHttp(token:string,operator:DecisionOperator) {
  const expected=Buffer.from(`Bearer ${token}`)
  return (req:IncomingMessage,res:ServerResponse)=> {
    if(req.url!=='/decision-operator')return false
    const reply=(status:number,body:object)=>{if(!res.destroyed&&!res.writableEnded){const encoded=JSON.stringify(body);if(encoded.includes(token)||Buffer.byteLength(encoded)>65536)res.writeHead(503,{'content-type':'application/json'}).end(JSON.stringify(refusal('indeterminate')));else res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'}).end(encoded)}return true}
    const reject=(status:number)=>reply(status,refusal('invalid'))
    const {remoteAddress,localPort}=req.socket
    if(req.headers.origin!==undefined||!['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress??'')||![`127.0.0.1:${localPort}`,`localhost:${localPort}`].includes(req.headers.host??''))return reject(403)
    if(req.method!=='POST'||req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json')return reject(405)
    const actual=Buffer.from(req.headers.authorization??'')
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return reject(401)
    let home:string,dataRoot:string
    try {home=decodeURIComponent(String(req.headers['x-hobkin-home']??''));dataRoot=decodeURIComponent(String(req.headers['x-hobkin-data-root']??''));if(!home||!dataRoot)return reject(400)}catch{return reject(400)}
    const controller=new AbortController(),chunks:Buffer[]=[];let size=0
    const timer=setTimeout(()=>{controller.abort();reject(408)},2000)
    res.once('close',()=>{clearTimeout(timer);controller.abort()})
    req.once('error',()=>{clearTimeout(timer);controller.abort();reject(400)})
    req.on('data',(chunk:Buffer)=>{if(controller.signal.aborted)return;size+=chunk.length;if(size>32768){controller.abort();clearTimeout(timer);reject(413)}else chunks.push(chunk)})
    req.once('end',()=>{clearTimeout(timer);if(controller.signal.aborted)return;let request:unknown;try{request=JSON.parse(Buffer.concat(chunks).toString())}catch{reject(400);return}if(!isDecisionOperatorRequest(request)){reject(400);return}void operator.run(request,controller.signal,{home,dataRoot}).then(result=>reply(result.ok?200:409,result),()=>reply(503,refusal('indeterminate')))})
    return true
  }
}
