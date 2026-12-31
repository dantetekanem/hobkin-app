import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { Reviews } from './reviews.ts'
import type { Started } from './agent-prompt.ts'

type Op = 'prepare' | 'refresh' | 'stop' | 'make-stack'
/** `quiet` says the caller must not cause a question. Only a rebuild has it, and a host too old to know it refuses the request. */
type Request = { op: Op; id: string; preview: boolean; head?: string; quiet?: true }
interface Seat { home: string; dataRoot: string; epoch: string }
interface Options {
  capture: () => Seat | null
  reviews: Pick<Reviews, 'operatorPreparation' | 'operatorGeneration' | 'prepare' | 'refresh' | 'stop'>
  confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>
  stack: (id: string, head: string, base: string, guard: () => Promise<void>, assertCurrent: () => void) => Promise<Started>
}
function valid(value: unknown): value is Request {
  if (!value || typeof value !== 'object') return false
  const r = value as Request
  const target = typeof r.id === 'string' && targetOfReviewId(r.id)
  return !!target && reviewIdOf(target) === r.id && ['prepare','refresh','stop','make-stack'].includes(r.op) && typeof r.preview === 'boolean' && (r.head === undefined || typeof r.head === 'string' && /^[a-f0-9]{40}$/.test(r.head)) && (r.quiet === undefined || r.quiet === true && r.op === 'refresh' && !r.preview) && Object.keys(r).every(key => ['op','id','preview','head','quiet'].includes(key))
}

/**
 * The CLI can ask for approval, never answer it. An exact native operation is dispatched once. A rebuild asks nothing:
 * it changes no verdict and merges nothing, and the user wants it done, not asked about. Its commit, range and
 * generation are still checked, and a review already under way is refused.
 */
export function reviewPreparationOperator(options: Options) {
  const pending = new Set<string>()
  return async (request: Request, seat: Seat, signal: AbortSignal) => {
    const guardSeat = () => {
      const now = options.capture()
      if (!now || now.epoch !== seat.epoch || now.home !== seat.home || now.dataRoot !== seat.dataRoot || signal.aborted) throw Error('The active review seat or approval changed. Nothing was dispatched.')
    }
    guardSeat()
    const { id, op, preview } = request
    if (!preview && pending.has(id)) throw Error('A review approval is already pending.')
    if (!preview) pending.add(id)
    try {
      const target = await options.reviews.operatorPreparation(id)
      const {head,base} = target
      const offered = op === 'stop' ? target.active : op === 'prepare' ? !target.active && (target.waiting && !target.stale || target.status.state === 'idle') : op === 'refresh' ? !target.active && (target.stale || ['ready','failed'].includes(target.status.state)) : true
      if (!offered || request.head && request.head !== head) throw Error('That operation is not offered on this review and commit.')
      const generation = target.generation
      const facts = { op,id,head,base,generation, state:target.status.state, phase:target.status.phase }
      const guard = () => { guardSeat(); if (!target.current()) throw Error('The review generation changed. Nothing was dispatched.') }
      const recheck = async () => {
        guard()
        const next = await options.reviews.operatorPreparation(id)
        if (next.head !== head || next.base !== base || !next.current()) throw Error('The review range changed. Nothing was dispatched.')
        guard()
      }
      guard()
      if (preview) return {...facts,status:'preview',approvalRequired:op !== 'refresh',waiting:target.waiting,stale:target.stale,startedAt:target.status.startedAt??target.status.assessment?.startedAt??null,error:target.status.error??target.status.assessment?.error??null, assessment:target.status.assessment&&{state:target.status.assessment.state,steps:target.status.assessment.steps,log:target.status.assessment.log?.slice(-20).map(line=>({...line,text:line.text.slice(0,500)}))}}
      if (op !== 'refresh') {
        if (!options.confirm) throw Error('Open the live Mac app for independent native approval.')
        const effect = op === 'make-stack' ? 'Start a max-tier agent to split the change' : op === 'stop' ? 'Stop this exact preparation generation' : 'Review now'
        if (!await options.confirm(`${effect}\nReview: ${id}\nCommit: ${head}\nBase: ${base ?? 'unknown'}`,signal)) throw Error('Review operation cancelled; nothing was dispatched.')
      }
      await recheck()
      if (op === 'make-stack') {
        const result = await options.stack(id,head,base,recheck,guard)
        return {...facts,status:result.already?'already':'admitted',hobkin:result.hobkin,run:result.run}
      }
      if (op === 'stop') {
        options.reviews.stop(id,head)
        return {...facts,status:'stop-requested'}
      }
      const result = op === 'refresh' ? await options.reviews.refresh(id,true,false,{head,base,guard}) : options.reviews.prepare(id,{head,asked:true})
      const admitted = !!result.phase || ['queued','running'].includes(result.assessment?.state??'')
      return {...facts,status:admitted?'admitted':'refused',run:admitted?options.reviews.operatorGeneration(id,head):null,startedAt:result.startedAt??result.assessment?.startedAt??null,phase:result.phase}
    } finally { if (!preview) pending.delete(request.id) }
  }
}

/** Strict loopback-only route, no other registry command can be dispatched here. */
export function reviewPreparationHttp(token: string, options: Options) {
  const run = reviewPreparationOperator(options)
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage,response: ServerResponse): boolean => {
    if (request.url !== '/reviews/preparation') return false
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
      if(!valid(data))return void refuse(400,'Invalid request.')
      void run(data,seat,stop.signal).then(receipt=>reply(200,receipt),error=>refuse(409,error instanceof Error && !error.message.includes(token) ? error.message : 'Review operation was refused or unconfirmed.'))
    })
    return true
  }
}
