import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { CLAUDE_MODELS, CLAUDE_EFFORTS, CLAUDE_PERMISSIONS, CLAUDE_AGENT_KINDS, changeClaudeCode } from '#shared/protocol/claude-code.ts'
import type { ClaudeCodeChange, ClaudeCodeSettings } from '#shared/protocol/claude-code.ts'
import { ANTIGRAVITY_MODEL_PATTERN, changeAntigravity } from '#shared/protocol/antigravity.ts'
import type { AntigravityChange, AntigravitySettings } from '#shared/protocol/antigravity.ts'
import { ClaudeCodeSettingsFile } from './claude-code/settings.ts'
import { AntigravitySettingsFile } from './antigravity/settings.ts'

type Provider = 'claude-code' | 'antigravity'
type Seat = { home: string; dataRoot: string; epoch: string }
type Availability = { installed: boolean | null; signedIn: boolean | null; models?: readonly {id:string; efforts:readonly string[]}[] }
type Settings = ClaudeCodeSettings | AntigravitySettings
const record = (x:unknown): x is Record<string,unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const oneOf = (x:unknown, values:readonly string[]) => typeof x === 'string' && values.includes(x)
const flag = (x:unknown) => typeof x === 'boolean'
const providerName = (x:unknown): x is Provider => x === 'claude-code' || x === 'antigravity'
const version = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const keys = (value:Record<string,unknown>, expected:readonly string[]) => Object.keys(value).every(key=>expected.includes(key))
function validPatch(provider:Provider, patch:unknown): patch is ClaudeCodeChange | AntigravityChange {
  if (!record(patch) || !Object.keys(patch).length || !keys(patch,['enabled','kinds','model','effort','permissions',...(provider==='antigravity'?['sandbox']:[])])) return false
  return (!('enabled' in patch) || flag(patch.enabled)) && (!('sandbox' in patch) || flag(patch.sandbox)) &&
    (!('kinds' in patch) || record(patch.kinds) && Object.keys(patch.kinds).length>0 && keys(patch.kinds,CLAUDE_AGENT_KINDS) && Object.values(patch.kinds).every(flag)) &&
    (!('model' in patch) || (provider==='claude-code' ? oneOf(patch.model,CLAUDE_MODELS) : typeof patch.model==='string' && ANTIGRAVITY_MODEL_PATTERN.test(patch.model))) &&
    (!('effort' in patch) || oneOf(patch.effort,CLAUDE_EFFORTS)) && (!('permissions' in patch) || oneOf(patch.permissions,CLAUDE_PERMISSIONS))
}
function defaults(settings:Settings) {
  const {enabled,kinds,model,effort,permissions} = settings
  return {enabled,kinds,model,effort,permissions,...('sandbox' in settings?{sandbox:settings.sandbox}:{})}
}
function readiness(raw:Availability) {
  const models = raw.models?.filter(model=>typeof model.id==='string' && ANTIGRAVITY_MODEL_PATTERN.test(model.id) && model.id!=='default' && Array.isArray(model.efforts))
    .slice(0,128).map(model=>({id:model.id,efforts:CLAUDE_EFFORTS.filter(effort=>effort!=='tier' && model.efforts.includes(effort))}))
  return { installed:flag(raw.installed)?raw.installed:null, signedIn:flag(raw.signedIn)?raw.signedIn:null, ...(models?{models}:{}) }
}

/** Closed operator path. Reads saved policies and an explicitly passive readiness source; never starts a provider. */
export function providerDefaultsHttp(token:string, capture:()=>Seat|null, availability:(provider:Provider)=>Availability, confirm?:(prompt:string,signal:AbortSignal)=>Promise<boolean>) {
  const authExpected = Buffer.from(`Bearer ${token}`)
  let pending = false
  return (req:IncomingMessage,res:ServerResponse) => {
    if (req.url !== '/providers/defaults') return false
    const reply = (status:number, body:object) => {
      if (!res.destroyed && !res.writableEnded) res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',connection:'close'}).end(JSON.stringify(body))
      return true
    }
    const refuse=(status:number,code:string)=>reply(status,{ok:false,code})
    const {remoteAddress,localPort}=req.socket
    if (req.headers.origin!==undefined || !['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress??'') || req.headers.host!==`127.0.0.1:${localPort}`) return refuse(403,'forbidden')
    const auth=Buffer.from(req.headers.authorization??'')
    if(auth.length!==authExpected.length || !timingSafeEqual(auth,authExpected)) return refuse(401,'unauthorized')
    if(req.method!=='POST' || req.headers['content-type']!=='application/json') return refuse(400,'invalid')
    const seat=capture()
    if(!seat || req.headers['x-hobkin-home']!==encodeURIComponent(seat.home) || req.headers['x-hobkin-data-root']!==encodeURIComponent(seat.dataRoot)) return refuse(409,'stale')
    const controller=new AbortController(), chunks:Buffer[]=[]
    let size=0
    const timer=setTimeout(()=>{controller.abort();refuse(408,'invalid')},2000)
    res.once('close',()=>{clearTimeout(timer);controller.abort()})
    req.once('error',()=>{clearTimeout(timer);controller.abort();refuse(400,'invalid')})
    req.on('data',(chunk:Buffer)=>{if(controller.signal.aborted)return;size+=chunk.length;if(size>2048){controller.abort();clearTimeout(timer);refuse(413,'invalid')}else chunks.push(chunk)})
    req.once('end',()=>{
      clearTimeout(timer)
      if(controller.signal.aborted)return
      let request:unknown
      try{request=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}catch{return refuse(400,'invalid')}
      if(!record(request)||!providerName(request.provider))return refuse(400,'invalid')
      const provider=request.provider
      const show=request.op==='show' && Object.keys(request).length===2
      const configure=request.op==='configure' && Object.keys(request).length===4 && typeof request.revision==='string' && /^[a-f0-9]{64}$/.test(request.revision) && validPatch(provider,request.patch)
      if(!show&&!configure)return refuse(400,'invalid')
      const claude=new ClaudeCodeSettingsFile(seat.dataRoot), agy=new AntigravitySettingsFile(seat.dataRoot)
      const read=()=>{
        const claudeSaved=claude.read(), agySaved=agy.read(), status=readiness(availability(provider))
        return {claudeSaved,agySaved,status,revision:version([seat.epoch,claudeSaved,agySaved,status])}
      }
      const pinned=()=>{const now=capture();return !controller.signal.aborted && !!now && now.home===seat.home && now.dataRoot===seat.dataRoot && now.epoch===seat.epoch}
      const receipt=(current:ReturnType<typeof read>, outcome:'observed'|'unchanged'|'saved') => {
        const saved=defaults(provider==='claude-code'?current.claudeSaved:current.agySaved)
        const futureWithoutOverride = Object.fromEntries(CLAUDE_AGENT_KINDS.map(kind => [kind,
          current.agySaved.enabled && current.agySaved.kinds[kind] ? 'antigravity'
          : current.claudeSaved.enabled && current.claudeSaved.kinds[kind] ? 'claude-code' : 'pi']))
        return {ok:true,home:seat.home,provider,revision:current.revision,main:'pi',outcome,saved,availability:current.status,other:defaults(provider==='claude-code'?current.agySaved:current.claudeSaved),futureWithoutOverride,scope:'future-defaults',live:'not-measured'}
      }
      const perform=async()=>{
        if(!pinned())return refuse(409,'stale')
        const before=read()
        if(show)return reply(200,receipt(before,'observed'))
        if(before.revision!==request.revision)return refuse(409,'stale')
        if(pending)return refuse(409,'busy')
        const patch=request.patch as AntigravityChange
        const own=provider==='claude-code'?before.claudeSaved:before.agySaved
        const next=provider==='claude-code'?changeClaudeCode(before.claudeSaved,patch as ClaudeCodeChange):changeAntigravity(before.agySaved,patch)
        if(JSON.stringify(defaults(own))===JSON.stringify(defaults(next)))return reply(200,receipt(before,'unchanged'))
        // As in the Settings tiles, provider-specific choices require an installed program. The
        // account-specific Antigravity catalog is never discovered as a side effect of this command.
        if(before.status.installed!==true || !confirm)return refuse(503,'unsupported')
        if(provider==='antigravity' && next.model!=='default' && (patch.model!==undefined || patch.effort!==undefined)) {
          const model=before.status.models?.find(row=>row.id===next.model)
          if(!model || next.effort!=='tier' && !model.efforts.includes(next.effort))return refuse(503,'unsupported')
        }
        const other=provider==='claude-code'?before.agySaved:before.claudeSaved
        const clearKinds:ClaudeCodeChange['kinds']={}
        if(next.enabled && other.enabled)for(const kind of CLAUDE_AGENT_KINDS)if(next.kinds[kind]&&other.kinds[kind])clearKinds[kind]=false
        pending=true
        try {
          // Request approval for the exact old/new policy, including permission expansions, even when
          // another process has already approved a different expansion. No await between recheck and write.
          const prompt=`Change ${provider==='claude-code'?'Claude Code':'Antigravity'} provider defaults?\nHome: ${JSON.stringify(seat.home)}\nPrevious: ${JSON.stringify(defaults(own))}\nNew: ${JSON.stringify(defaults(next))}\nOther provider kinds to clear: ${JSON.stringify(clearKinds)}\nFuture jobs only; no model or job starts. Main stays Pi. Approve the exact permission and sandbox choices shown above.`
          if(!await confirm(prompt,controller.signal))return refuse(409,'declined')
          if(!pinned() || read().revision!==before.revision)return refuse(409,'stale')
          try {
            if(provider==='claude-code') {claude.apply(patch as ClaudeCodeChange);if(Object.keys(clearKinds).length)agy.apply({kinds:clearKinds})}
            else {agy.apply(patch);if(Object.keys(clearKinds).length)claude.apply({kinds:clearKinds})}
          } catch {return refuse(503,'partial-or-unknown')}
          return reply(200,receipt(read(),'saved'))
        } finally {pending=false}
      }
      void perform().catch(()=>refuse(503,'unavailable'))
    })
    return true
  }
}
