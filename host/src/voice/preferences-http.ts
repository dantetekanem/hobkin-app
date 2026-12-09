import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { voiceSettingsAction, voiceSettings } from './preferences.ts'
import { VoiceSettingsFile } from './settings.ts'

type Seat = {home:string; dataRoot:string; epoch:string}
/** CLI-only typed edits in the currently admitted operator home. No credential lookup. */
export function voicePreferencesHttp(token:string, capture:()=>Seat|null) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (req:IncomingMessage,res:ServerResponse):boolean => {
    if(req.url !== '/voice/settings') return false
    const reply = (status:number,body:object) => {
      const text = JSON.stringify(body)
      if(!res.destroyed&&!res.writableEnded) res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'}).end(text.includes(token) ? '{"status":"unavailable"}' : text)
      return true
    }
    const refuse = (status:number,code:string) => reply(status,{status:code})
    if(req.headers.origin!==undefined||!['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'')||req.headers.host!==`127.0.0.1:${req.socket.localPort}`) return refuse(403,'forbidden')
    if(req.method!=='POST'||req.headers['content-type']!=='application/json') return refuse(400,'invalid')
    const auth=Buffer.from(req.headers.authorization??'')
    if(auth.length!==expected.length||!timingSafeEqual(auth,expected))return refuse(401,'unauthorized')
    const seat=capture()
    if(!seat||req.headers['x-hobkin-home']!==encodeURIComponent(seat.home)||req.headers['x-hobkin-data-root']!==encodeURIComponent(seat.dataRoot))return refuse(409,'unavailable')
    let reading=true, size=0; const chunks:Buffer[]=[]
    const finish=()=>{reading=false;clearTimeout(timer);chunks.length=0}
    const timer=setTimeout(()=>{finish();refuse(408,'invalid')},2000)
    res.once('close',finish)
    req.once('error',()=>{if(reading){finish();refuse(400,'invalid')}})
    req.on('data',(chunk:Buffer)=>{if(!reading)return;size+=chunk.length;if(size>512){finish();refuse(413,'invalid')}else chunks.push(chunk)})
    req.once('end',()=>{
      if(!reading||res.destroyed)return
      let action:unknown
      try{action=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)))}catch{finish();refuse(400,'invalid');return}
      finish()
      if(!voiceSettingsAction(action)||action.kind==='voice-settings-focus'){refuse(400,'invalid');return}
      const now=capture()
      if(!now||now.home!==seat.home||now.dataRoot!==seat.dataRoot||now.epoch!==seat.epoch){refuse(409,'unavailable');return}
      const result=voiceSettings(new VoiceSettingsFile(seat.dataRoot),action)
      reply(result.status==='conflict'?409:result.status==='unavailable'?503:200,result)
    })
    return true
  }
}
