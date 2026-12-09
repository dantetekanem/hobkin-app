import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { inspectReadiness, readinessHead, admitReadiness } from '../../packages/hobkin/src/cli/work/yolo-readiness-access.mjs'
import type { WorkInspectSeat } from './work-inspect-http.ts'

const sameSeat = (a: WorkInspectSeat,b: WorkInspectSeat|null) => b && a.home===b.home && a.epoch===b.epoch && a.dataRoot===b.dataRoot && a.app===b.app
const digest = (v:unknown) => createHash('sha256').update(JSON.stringify(v)??'undefined').digest('hex')
const uuid = (v:unknown):v is string => typeof v==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v)
const slug = (v:unknown):v is string => typeof v==='string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(v)

/** Exact readiness-only interface. Tickets bind the live owner, selected project, current local base and readiness state. */
export function workYoloReadinessHttp(token:string,capture:()=>WorkInspectSeat|null,confirm:(prompt:string,signal:AbortSignal)=>Promise<boolean>,deps={inspect:inspectReadiness,head:readinessHead,admit:admitReadiness}) {
  const tickets=new Map<string,{seat:WorkInspectSeat,project:string,fingerprint:string,until:number}>()
  const auth=Buffer.from(`Bearer ${token}`)
  let busy=false
  return (req:IncomingMessage,res:ServerResponse):boolean => {
    if(req.url!=='/work/yolo/readiness') return false
    const reply=(status:number,body:object)=>{if(!res.destroyed&&!res.writableEnded){const text=JSON.stringify(body); if(text.includes(token)) return res.writeHead(503).end(); res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',connection:'close'}).end(text)}}
    const refuse=(status:number,code:string)=>{reply(status,{ok:false,error:{code}}); return true}
    if(req.method!=='POST'||req.headers['content-type']?.split(';')[0]!=='application/json') return refuse(400,'invalid')
    const {localPort,remoteAddress}=req.socket
    if(req.headers.origin!==undefined||!['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress??'')||![`127.0.0.1:${localPort}`,`localhost:${localPort}`].includes(req.headers.host??'')) return refuse(403,'forbidden')
    const actual=Buffer.from(req.headers.authorization??'')
    if(actual.length!==auth.length||!timingSafeEqual(actual,auth)) return refuse(401,'unauthorized')
    const seat=capture()
    if(!seat||req.headers['x-hobkin-home']!==encodeURIComponent(seat.home)) return refuse(409,'stale')
    const stop=new AbortController(); res.once('close',()=>stop.abort())
    let bytes=0; const chunks:Buffer[]=[]
    const timeout=setTimeout(()=>{stop.abort();refuse(408,'cancelled')},3000)
    req.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>2048){clearTimeout(timeout); stop.abort();refuse(413,'invalid')}else if(!stop.signal.aborted) chunks.push(chunk)})
    req.once('error',()=>{clearTimeout(timeout);stop.abort();refuse(400,'invalid')})
    req.once('end',()=>{clearTimeout(timeout);void (async()=>{
      if(stop.signal.aborted) return
      let body; try {body=JSON.parse(Buffer.concat(chunks).toString())} catch {return refuse(400,'invalid')}
      if(!body||body.v!==1||!slug(body.project)||!['show','preview','run'].includes(body.action)||Object.keys(body).length!==(body.action==='run'?4:3)||body.action==='run'&&!uuid(body.generation)) return refuse(400,'invalid')
      const {project,action,generation}=body
      const ticket=action==='run'?tickets.get(generation):undefined
      if(ticket) tickets.delete(generation)
      const base={ok:true,home:seat.home,epoch:seat.epoch,action,project}
      const inspect=()=>deps.inspect(seat.dataRoot,project)
      const observed=inspect()
      if(!observed||!sameSeat(seat,capture())) return refuse(409,'stale')
      if(action==='show') return reply(200,{...base,...observed.result})
      if(action==='run'&&(!ticket||ticket.until<=Date.now()||ticket.project!==project||!sameSeat(ticket.seat,seat))) return refuse(409,'stale')
      // The desktop's special development-checkout offline verifier remains native-only. Ordinary Work holds still permit a confirmed queue request, exactly as Run readiness does.
      const offlineOnly=project==='hobkin-app'&&observed.result.status==='held'&&observed.result.reason==='work mode is off'
      if(!observed.folder||offlineOnly||['in-flight','waiting-approval','refused'].includes(observed.result.status)) {
        if(action==='run') return refuse(409,'stale')
        return reply(200,{...base,...observed.result,generation:null,head:null,status:observed.folder?observed.result.status:'refused',reason:offlineOnly?'Use the native offline readiness verifier.':observed.folder?observed.result.reason:'No exact checkout is available.'})
      }
      const head=await deps.head(observed.folder.path)
      if(!sameSeat(seat,capture())||digest(inspect()?.identity)!==digest(observed.identity)||stop.signal.aborted) return refuse(409,'stale')
      if(!head) return action==='run'?refuse(409,'stale'):reply(200,{...base,...observed.result,generation:null,head:null,status:'refused',reason:'The local default branch head is unknown.'})
      const fingerprint=digest([observed.identity,head])
      if(action==='preview') {
        for(const [id,t] of tickets) if(t.until<=Date.now()) tickets.delete(id)
        if(tickets.size>=128) tickets.delete(tickets.keys().next().value!)
        const id=randomUUID();tickets.set(id,{seat,project,fingerprint,until:Date.now()+60_000})
        return reply(200,{...base,...observed.result,status:'preview',generation:id,head:head.head,branch:head.branch,path:observed.folder.path,effect:'Queue the readiness item with native Work eligibility; its machine look may go first. The owner may start it later. No merge, deploy or tick is requested here.'})
      }
      if(ticket!.fingerprint!==fingerprint) return refuse(409,'stale')
      if(busy) return refuse(409,'busy')
      busy=true
      try {
        if(!await confirm(`Run readiness for ${observed.result.name} (${project}) at ${observed.folder.path}, ${head.branch} ${head.head}? Queue the exact readiness work${observed.result.status==='held'?` (held now: ${observed.result.reason})`:''}. The owner scheduler may run it later. This is not approval to merge or deploy.`,AbortSignal.any([stop.signal,AbortSignal.timeout(60_000)]))) return refuse(409,'cancelled')
        const fresh=await deps.head(observed.folder.path)
        if(stop.signal.aborted||!sameSeat(seat,capture())||digest([inspect()?.identity,fresh])!==fingerprint) return refuse(409,'stale')
        const admitted=deps.admit(seat.dataRoot,project)
        const after=inspect()
        if(!after||!admitted.key||!sameSeat(seat,capture())) return refuse(503,'unconfirmed')
        return reply(200,{...base,...after.result,generation,head:head.head,branch:head.branch,path:observed.folder.path,status:'admitted',queueKey:admitted.key,message:admitted.message})
      } finally {busy=false}
    })().catch(()=>refuse(503,'unconfirmed'))})
    return true
  }
}
