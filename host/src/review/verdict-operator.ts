import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { ReviewNotes, VerdictPreview } from '#shared/review/status.ts'
import { repoWord } from 'hobkin/src/cli/review-verdict-focus-contract.mjs'
import type { Verdict } from '#shared/review/verdict.ts'
export type OperatorVerdict = Verdict | 'remove-review' | 'discuss'
export type VerdictRequest = { id: string; head: string; verdict: OperatorVerdict; op: 'preview' | 'submit'; repo?: string }
export interface VerdictFacts {
  id: string; head: string; repo?: string; base: string; project: string; layer: string; snapshot: string; fingerprint: string;
  lines: string[]; notes: ReviewNotes['entries']; draft: ReviewNotes['draft']; unseen: number | null; needsReview?:number|null; pullDraft?:boolean|null; rangeVerified?:boolean; pendingComments?:number; pendingQuestions?:number; blocked?:string; stack: unknown; conflict: boolean | null;
  post?: VerdictPreview['post']; note?: string; handoff: string | null;
}
interface Seat { home: string; dataRoot: string; epoch: string }
interface Options {
  capture: () => Seat | null
  read: (request: VerdictRequest) => Promise<VerdictFacts>
  remove: (request: VerdictRequest & { verdict: 'remove-review'; op: 'submit' }, guard: () => void, fingerprint: string) => {id:string;removed:true} | Promise<{id:string;removed:true}>
  confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>
}
export function validVerdictRequest(value: unknown): value is VerdictRequest {
  if (!value || typeof value !== 'object') return false
  const r = value as VerdictRequest
  const target = typeof r.id === 'string' && targetOfReviewId(r.id)
  return !!target && reviewIdOf(target) === r.id && typeof r.head==='string' && /^[0-9a-f]{40}$/.test(r.head) && ['preview','submit'].includes(r.op) && ['approve','approve-merge','request-changes','comment','discard','discard-branch','remove-review','discuss'].includes(r.verdict) && Object.keys(r).length === (Object.hasOwn(r,'repo') ? 5 : 4) && Object.keys(r).every(k=>['id','head','op','verdict','repo'].includes(k)) && (!Object.hasOwn(r,'repo') || repoWord(r.repo))
}
/** The shell may request a native decision. It cannot provide that decision or a reusable confirmation token. */
export function reviewVerdictOperator(options: Options) {
  const pending = new Set<string>()
  return async (request: VerdictRequest, seat: Seat, signal: AbortSignal) => {
    const guard=()=>{ const now=options.capture(); if(signal.aborted || !now || now.epoch!==seat.epoch || now.home!==seat.home || now.dataRoot!==seat.dataRoot) throw Error('Review seat or approval changed; nothing was dispatched.') }
    if(!validVerdictRequest(request)) throw Error('Invalid review verdict.')
    guard()
    if(pending.has(request.id)) throw Error('A review verdict is already pending.')
    pending.add(request.id)
    try {
      const facts=await options.read(request)
      guard()
      if(facts.id!==request.id || facts.head!==request.head) throw Error('The review changed; nothing was dispatched.')
      if(facts.repo!==request.repo) throw Error('The review repository changed; nothing was dispatched.')
      const {fingerprint,...visible}=facts
      const receipt={...visible,verdict:request.verdict,op:request.op}
      if(request.op==='preview') return {...receipt,status:'preview' as const}
      if(facts.handoff) return {...receipt,status:'handoff' as const}
      if(request.verdict!=='remove-review' || !options.confirm) throw Error('Open the native review actions to confirm; nothing was dispatched.')
      const prompt=JSON.stringify(receipt,null,2)
      if(prompt.length>24000)throw Error('The preview is too large for native confirmation. Open the review actions instead.')
      if(!await options.confirm(prompt,signal)) throw Error('Cancelled; nothing was dispatched.')
      guard()
      const reread=await options.read(request)
      guard()
      if(JSON.stringify(reread)!==JSON.stringify(facts)) throw Error('The review or its notes changed; nothing was dispatched.')
      const removed=await options.remove({...request,verdict:'remove-review',op:'submit'},guard,fingerprint)
      if(removed.id!==request.id || removed.removed!==true) throw Error('Local removal was not confirmed; inspect the review before retrying.')
      return {...receipt,status:'removed' as const}
    } finally {pending.delete(request.id)}
  }
}

/** Strict loopback-only route, no other registry command can be dispatched here. */
export function reviewVerdictHttp(token: string, options: Options) {
  const run = reviewVerdictOperator(options)
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage,response: ServerResponse): boolean => {
    if (request.url !== '/reviews/verdict') return false
    const reply = (status: number,body: unknown) => {
      if (response.destroyed || response.writableEnded) return
      let text = JSON.stringify(body)
      if (text.includes(token)) { status = 503; text = JSON.stringify({error:'Review operation result unconfirmed.'}) }
      response.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'}).end(text)
    }
    const refuse = (status: number,error: string) => { reply(status,{error}); return true }
    const {remoteAddress,localPort}=request.socket
    if (request.headers.origin!==undefined || !['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress??'') || ![`localhost:${localPort}`,`127.0.0.1:${localPort}`].includes(request.headers.host??'')) return refuse(403,'Forbidden.')
    const actual=Buffer.from(request.headers.authorization??'')
    if (actual.length!==expected.length || !timingSafeEqual(expected,actual)) return refuse(401,'Unauthorized.')
    const seat=options.capture()
    if (!seat || request.headers['x-hobkin-home']!==encodeURIComponent(seat.home) || request.headers['x-hobkin-data-root']!==encodeURIComponent(seat.dataRoot)) return refuse(409,'The selected live home changed.')
    if (request.method!=='POST'||request.headers['content-type']?.split(';')[0]!=='application/json') return refuse(400,'Invalid request.')
    const stop=new AbortController(); const chunks:Buffer[]=[]; let size=0,done=false
    const timer=setTimeout(()=>{done=true;stop.abort();refuse(408,'Request expired.')},2000)
    response.once('close',()=>{clearTimeout(timer);stop.abort();done=true})
    request.once('error',()=>{clearTimeout(timer);stop.abort();done=true;refuse(400,'Invalid request.')})
    request.on('data',(chunk:Buffer)=>{if(done)return;size+=chunk.length;if(size>2048){done=true;clearTimeout(timer);refuse(413,'Request too large.')}else chunks.push(chunk)})
    request.once('end',()=>{
      clearTimeout(timer);if(done)return;done=true
      let data:unknown;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return void refuse(400,'Invalid request.')}
      if(!validVerdictRequest(data))return void refuse(400,'Invalid request.')
      void run(data,seat,stop.signal).then(receipt=>reply(200,receipt),error=>refuse(409,error instanceof Error && !error.message.includes(token) ? error.message : 'Review operation was refused or unconfirmed.'))
    })
    return true
  }
}
