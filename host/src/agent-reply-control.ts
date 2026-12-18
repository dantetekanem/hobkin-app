import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import type { HobkinConversation } from '#shared/protocol/hobkins.ts'
import { inspectTurnFiles } from './agent-activity-inspect.ts'
import { replyRequestText } from '../../ui/src/features/hobkins/task-files.ts'

interface Intent {owner:string;turn:number;label:string}
export interface ReplySeat {
  home:string; dataRoot:string; epoch:string
  snapshot(): Partial<Pick<WireSnapshot,'hobkins'|'jobActivity'>>
  read(id:string):Promise<HobkinConversation>
  send(id:string, text:string, binding:{turn:number;createdAt:string;run:string;cwd:string;engine:unknown;waitingSince:string;mode?:string;projectSessionTurn?:number;sourceReply:string;sourceAsked:string}, guard:()=>boolean):Promise<{run:string|null;started:boolean;queued:boolean}>
}
const ownerPattern = /^durable:[a-f0-9]{8}$/
const labels = ['Yes, go ahead','No, let’s rethink','Open a Pull Request','Update Pull Request','Commit and push']
const bindingOf = (seat:ReplySeat, intent:Intent) => {
  const id = intent.owner.slice(8), rows = seat.snapshot().hobkins?.filter(row => row.id === id)
  if (rows?.length !== 1) return null
  const row = rows[0]!
  if (row.turns !== intent.turn || row.state !== 'waiting' || row.run || row.machine || row.subagentMachine || !row.waiting?.since) return null
  return {turn:row.turns,createdAt:row.createdAt,run:`hobkin:${id}:${row.turns}`,cwd:row.cwd,engine:row.engine,waitingSince:row.waiting.since,mode:row.mode,projectSessionTurn:row.projectSessionTurn}
}
export function agentReplyHttp(token:string,capture:()=>ReplySeat|null,confirm?:(prompt:string,signal:AbortSignal)=>Promise<boolean>) {
  const expected=Buffer.from(`Bearer ${token}`), pending=new Set<string>()
  return (req:IncomingMessage,res:ServerResponse) => {
    if (req.url !== '/agents/reply-offer') return false
    const replyJson=(status:number,json:string)=>{ if(!res.destroyed&&!res.writableEnded) res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'}).end(json); return true }
    const reply=(status:number,body:object)=>replyJson(status,JSON.stringify(body))
    const refuse=(status:number,code:string)=>reply(status,{ok:false,code})
    const {remoteAddress,localPort}=req.socket
    if(req.headers.origin!==undefined||!['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress??'')||![`127.0.0.1:${localPort}`,`localhost:${localPort}`].includes(req.headers.host??'')) return refuse(403,'forbidden')
    if(req.method!=='POST') return refuse(405,'invalid')
    const actual=Buffer.from(req.headers.authorization??'')
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected)) return refuse(401,'unauthorized')
    const seat=capture()
    if(!seat||req.headers['x-hobkin-home']!==encodeURIComponent(seat.home)||req.headers['x-hobkin-data-root']!==encodeURIComponent(seat.dataRoot)) return refuse(409,'unavailable')
    if(!confirm) return refuse(503,'unsupported')
    if(req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json') return refuse(415,'invalid')
    const controller=new AbortController(),chunks:Buffer[]=[]
    let size=0
    const timer=setTimeout(()=>{controller.abort();refuse(408,'invalid')},2000)
    res.once('close',()=>{clearTimeout(timer);controller.abort()})
    req.once('error',()=>{clearTimeout(timer);controller.abort();refuse(400,'invalid')})
    req.on('data',(chunk:Buffer)=>{if(controller.signal.aborted)return;size+=chunk.length;if(size>512){controller.abort();clearTimeout(timer);refuse(413,'invalid')}else chunks.push(chunk)})
    req.once('end',()=>{
      clearTimeout(timer)
      if(controller.signal.aborted)return
      let body:Intent
      try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{refuse(400,'invalid');return}
      if(!body||typeof body!=='object'||Object.keys(body).length!==3||typeof body.owner!=='string'||!ownerPattern.test(body.owner)||!Number.isSafeInteger(body.turn)||body.turn<1||!labels.includes(body.label)){refuse(400,'invalid');return}
      const id=body.owner.slice(8),initial=bindingOf(seat,body)
      if(!initial){refuse(409,'stale');return}
      const key=`${seat.epoch}:${initial.run}`
      const initialJson=JSON.stringify(initial)
      const guard=()=>{const now=capture();return !controller.signal.aborted&&!!now&&now.home===seat.home&&now.dataRoot===seat.dataRoot&&now.epoch===seat.epoch&&JSON.stringify(bindingOf(now,body))===initialJson}
      const read=async()=>{
        const conversation=await seat.read(id)
        if(!guard())return null
        const turn=conversation.turns.find(row=>row.n===body.turn&&row.run===initial.run)
        if(!turn?.reply)return null
        const card=inspectTurnFiles(seat.snapshot(),{id:body.owner,action:'files',turn:body.turn},conversation)
        return card&&{card,sourceReply:turn.reply,sourceAsked:turn.asked}
      }
      const apply=async()=>{
        if(!guard())return refuse(409,'stale')
        if(pending.has(key))return refuse(409,'busy')
        pending.add(key)
        try{
          const approved=await read(),card=approved?.card,offer=card?.offers.find(row=>row.label===body.label)
          if(!offer||!approved||!card)return refuse(409,'stale')
          const prompt=`Send ${body.label} to ${body.owner} for completed turn ${body.turn}? This starts a new agent turn.\n${offer.shipping&&card.files?`Shipping request: ${card.files.project} / ${card.files.branch}, ${card.files.entries.length} task files only. The agent must verify project, remote, branch and exact edits and stop if they changed.`:'The agent will receive this reply choice, not execute a shell command directly.'}`
          if(!await confirm(prompt,controller.signal))return refuse(409,'declined')
          const latest=await read()
          if(!latest||JSON.stringify(latest)!==JSON.stringify(approved)||!guard())return refuse(409,'stale')
          const result=await seat.send(id,replyRequestText(body.label,offer.shipping,body.turn),{...initial,sourceReply:approved.sourceReply,sourceAsked:approved.sourceAsked},guard)
          const run=`hobkin:${id}:${body.turn+1}`
          if(!result.started||result.queued||result.run!==run)return refuse(503,'indeterminate')
          const json=JSON.stringify({ok:true,home:seat.home,owner:body.owner,turn:body.turn,run,status:'requested',label:body.label})
          return json.includes(token)?refuse(503,'indeterminate'):replyJson(200,json)
        }finally{pending.delete(key)}
      }
      void apply().catch(()=>refuse(503,'indeterminate'))
    })
    return true
  }
}
