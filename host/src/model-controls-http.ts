import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { validModelControlRequest } from 'hobkin/src/cli/model-controls.mjs'
import { validTeamsSlotRequest } from 'hobkin/src/cli/teams-slot-control.mjs'

export interface ModelControlSeat { home: string; dataRoot: string; epoch: string }
export type ControlRequest = {kind: string; version?: string; model?: string; effort?: string; tier?: string; search?: string}
const sameSeat = (a: ModelControlSeat | null,b: ModelControlSeat) => a && a.home===b.home && a.dataRoot===b.dataRoot && a.epoch===b.epoch
/** Requests are a closed vocabulary; these controls do not proxy arbitrary native commands. */
export function modelControlsHttp(token:string,capture:()=>ModelControlSeat|null,run:(request:ControlRequest,guard:()=>void)=>Promise<object>,confirm?: (prompt:string,signal:AbortSignal)=>Promise<boolean>) {
  const expected=Buffer.from(`Bearer ${token}`)
  let busy=false
  return (request:IncomingMessage,response:ServerResponse):boolean => {
    if(request.url!=='/model-controls') return false
    const reply=(status:number,result:object)=>{if(!response.writableEnded&&!response.destroyed)response.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'}).end(JSON.stringify(result));return true}
    const refuse=(status:number,code:string)=>reply(status,{ok:false,code})
    const {localPort,remoteAddress}=request.socket
    if(request.headers.origin!==undefined||!['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress??'')||request.headers.host!==`127.0.0.1:${localPort}`)return refuse(403,'forbidden')
    if(request.method!=='POST')return refuse(405,'invalid')
    const actual=Buffer.from(request.headers.authorization??'')
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return refuse(401,'unauthorized')
    const seat=capture()
    if(!seat||request.headers['x-hobkin-home']!==encodeURIComponent(seat.home)||request.headers['x-hobkin-data-root']!==encodeURIComponent(seat.dataRoot))return refuse(409,'unavailable')
    if(request.headers['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json')return refuse(415,'invalid')
    if(Number(request.headers['content-length'])>4096)return refuse(413,'invalid')
    const stop=new AbortController(),chunks:Buffer[]=[]
    let bytes=0,reading=true
    const finish=()=>{reading=false;chunks.length=0;clearTimeout(timer)}
    const timer=setTimeout(()=>{finish();stop.abort();refuse(408,'invalid')},2000)
    response.once('close',()=>{finish();stop.abort()})
    request.once('error',()=>{finish();stop.abort();refuse(400,'invalid')})
    request.on('data',(chunk:Buffer)=>{if(!reading)return;bytes+=chunk.length;if(bytes>4096){finish();stop.abort();refuse(413,'invalid');return}chunks.push(chunk)})
    request.once('end',()=>{
      if(!reading)return
      const text=Buffer.concat(chunks,bytes).toString('utf8');finish()
      let body:ControlRequest
      try{body=JSON.parse(text)}catch{refuse(400,'invalid');return}
      if(!validModelControlRequest(body)&&!validTeamsSlotRequest(body)){refuse(400,'invalid');return}
      const read=['models.list','tiers.show','slots.show','role.show'].includes(body.kind)
      const guard=()=>{if(stop.signal.aborted||!sameSeat(capture(),seat))throw Error('stale')}
      const perform=async()=>{
        try{guard()}catch{return refuse(409,'stale')}
        if(!read){
          if(!confirm)return refuse(503,'unsupported')
          if(busy)return refuse(409,'busy')
          busy=true
        }
        try{
          if(!read&&!await confirm!(`Apply Hobkin model control?\n${JSON.stringify(body)}\nTier and slot choices affect future jobs. Catalog update may access provider catalogs.`,stop.signal))return refuse(409,'declined')
          guard()
          const result=await run(body,guard)
          guard()
          return reply(200,{ok:true,kind:body.kind,...result})
        }catch(error){return refuse(read?503:409,error instanceof Error&&error.message==='stale'?'stale':read?'unavailable':'indeterminate')}
        finally{if(!read)busy=false}
      }
      void perform()
    })
    return true
  }
}
