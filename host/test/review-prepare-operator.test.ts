import { test, expect } from 'bun:test'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reviewPreparationOperator, reviewPreparationHttp } from '../src/review/prepare-operator.ts'
import type { Reviews } from '../src/review/reviews.ts'
import type { ReviewStatus } from '#shared/review/status.ts'

const id = 'change:demo:item', head='a'.repeat(40), other='b'.repeat(40), base='c'.repeat(40)
const seat={home:'/unused',dataRoot:'/unused',epoch:'owner'}
function harness(opts: { confirm?: () => Promise<boolean>; state?: ReviewStatus['state']; active?: boolean; waiting?: boolean } = {}) {
  let currentHead=head, generation={}, owner=seat, calls:string[]=[]
  const status={id,state:opts.state??'idle',phase:null,head,stale:false,preparedAt:null,error:null,storyBy:null} satisfies ReviewStatus
  const admitted={...status,phase:'queued' as const,startedAt:'2026-12-01T00:00:00Z'}
  const reviews = {
    operatorPreparation:async()=>{
      const held=generation
      return {id,head:currentHead,base,status,active:!!opts.active,waiting:opts.waiting??true,stale:false,generation:'inert-generation',current:()=>held===generation}
    },
    operatorGeneration:()=> 'inert-run',
    prepare:()=>{calls.push('prepare');return admitted},
    refresh:async(_id:string,_change:boolean,_agent:boolean,exact:{guard:()=>void})=>{exact.guard();calls.push('refresh');return admitted},
    stop:()=>{calls.push('stop');return status},
  } as unknown as Reviews
  const run=reviewPreparationOperator({capture:()=>owner,reviews,confirm:opts.confirm??(async()=>true),stack:async(_id,_head,_base,guard,assertCurrent)=>{await guard();assertCurrent();calls.push('stack');return {hobkin:'unused',run:'inert',already:false}}})
  return {calls,run:(op:'prepare'|'refresh'|'stop'|'make-stack',preview=false,pin?:string)=>run({op,id,preview,...(pin?{head:pin}:{})},seat,new AbortController().signal),changeHead:()=>{currentHead=other},replace:()=>{generation={}},replaceOwner:()=>{owner={...seat,epoch:'replacement'}}}
}
test('preview reads the exact target and does not admit or show an approval',async()=>{
  const h=harness({confirm:async()=>{throw Error('must not ask')}})
  expect(await h.run('prepare',true)).toMatchObject({status:'preview',head,base,approvalRequired:true})
  expect(h.calls).toEqual([])
})
test('admission is not completion and all actions use their own inert sink',async()=>{
  for(const [op,state,active] of [['prepare','idle',false],['refresh','failed',false],['stop','preparing',true],['make-stack','ready',false]] as const){
    const h=harness({state,active})
    const result=await h.run(op)
    expect(result.status).toBe(op==='stop'?'stop-requested':'admitted')
    expect(h.calls).toEqual([op==='make-stack'?'stack':op])
  }
})
test('a rebuild runs once without asking, and still refuses a wrong commit, one under way or a replaced seat',async()=>{
  const never=async():Promise<boolean>=>{throw Error('must not ask')}
  for(const state of ['ready','failed'] as const){
    const h=harness({state,confirm:never})
    expect(await h.run('refresh',true)).toMatchObject({status:'preview',approvalRequired:false})
    expect(h.calls).toEqual([])
    expect((await h.run('refresh',false,head)).status).toBe('admitted')
    expect(h.calls).toEqual(['refresh'])
  }
  const moved=harness({state:'ready',confirm:never})
  await expect(moved.run('refresh',false,other)).rejects.toThrow('not offered')
  const busy=harness({state:'ready',active:true,confirm:never})
  await expect(busy.run('refresh',false,head)).rejects.toThrow('not offered')
  const replaced=harness({state:'ready',confirm:never}); replaced.replaceOwner()
  await expect(replaced.run('refresh',false,head)).rejects.toThrow('changed')
  for(const h of [moved,busy,replaced]) expect(h.calls).toEqual([])
  // The other operations keep their separate approval.
  for(const [op,state,active] of [['prepare','idle',false],['stop','preparing',true],['make-stack','ready',false]] as const){
    const h=harness({state,active,confirm:async()=>false})
    expect(await h.run(op,true)).toMatchObject({approvalRequired:true})
    await expect(h.run(op)).rejects.toThrow('cancelled')
    expect(h.calls).toEqual([])
  }
})
test('cancel, stale head, replacement generation or owner do not touch work; new approval can retry',async()=>{
  let allowed=false
  const cancelled=harness({confirm:async()=>allowed})
  await expect(cancelled.run('prepare')).rejects.toThrow('cancelled')
  expect(cancelled.calls).toEqual([])
  allowed=true
  expect((await cancelled.run('prepare')).status).toBe('admitted')
  for(const replace of ['changeHead','replace','replaceOwner'] as const){
    let h:ReturnType<typeof harness>
    h=harness({confirm:async()=>{h[replace]();return true}})
    await expect(h.run('prepare')).rejects.toThrow()
    expect(h.calls).toEqual([])
  }
  const pinned=harness()
  await expect(pinned.run('prepare',false,other)).rejects.toThrow()
  expect(pinned.calls).toEqual([])
})

test('CLI parses only the protected family, exact full SHA and bounded flags', async()=>{
  const {parseReviewPrepareArgs}=await import('../../packages/hobkin/src/cli/review-prepare-contract.mjs')
  expect(parseReviewPrepareArgs('reviews',['list'])).toBeUndefined()
  expect(parseReviewPrepareArgs('review',['refresh',id])).toBeUndefined()
  expect(parseReviewPrepareArgs('reviews',['refresh',id,'--preview','--head',head])).toEqual({action:{op:'refresh',id,head,preview:true},json:false})
  for(const words of [['refresh',id,'--head','aaaa'],['stop',id,'--confirm','yes'],['prepare',id,'--preview','--preview'],['make-stack','https://github.com/demo/repo/pull/12']]) expect(()=>parseReviewPrepareArgs('reviews',words)).toThrow()
})

test('a rebuild sent to a host that would still ask is refused before any question',async()=>{
  const home=mkdtempSync(join(tmpdir(),'review-old-host-'))
  let asked=0
  // The check a host had before rebuilds stopped asking: any key it does not know is a 400, ahead of its sheet.
  const server=createServer((req,res)=>{const chunks:Buffer[]=[];req.on('data',(part:Buffer)=>chunks.push(part));req.on('end',()=>{
    const known=Object.keys(JSON.parse(Buffer.concat(chunks).toString())).every(key=>['op','id','preview','head'].includes(key))
    if(known)asked++
    res.writeHead(known?409:400,{'content-type':'application/json'}).end(JSON.stringify({error:known?'cancelled':'Invalid request.'}))
  })})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  try {
    const address=server.address();if(!address||typeof address==='string')throw Error('No disposable listener')
    mkdirSync(join(home,'client'));writeFileSync(join(home,'client','host.json'),JSON.stringify({port:address.port,token:'old-host-token'}))
    const {parseReviewPrepareArgs,runReviewPrepare}=await import('../../packages/hobkin/src/cli/review-prepare-contract.mjs')
    await expect(runReviewPrepare(home,parseReviewPrepareArgs('reviews',['refresh',id,'--head',head])!,{output:{write:()=>{}},env:{HOBKIN_TURN:'a'.repeat(32)}})).rejects.toThrow('has not loaded')
    expect(asked).toBe(0)
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(home,{recursive:true,force:true})}
})

test('isolated loopback denies forged approval and accepts only the bound operator receipt',async()=>{
  const home=mkdtempSync(join(tmpdir(),'review-operator-'))
  const localSeat={home,dataRoot:home,epoch:'local'}
  let asked=0, admitted=0
  const status={id,state:'failed',phase:null,head,stale:false,preparedAt:null,error:'placeholder',storyBy:null} satisfies ReviewStatus
  const reviews={operatorPreparation:async()=>({id,head,base,status,active:false,waiting:false,stale:false,generation:'old-run',current:()=>true}),operatorGeneration:()=> 'new-run',refresh:async()=>{admitted++;return {...status,phase:'queued'}}} as unknown as Reviews
  const token='test-private-loopback-token', handle=reviewPreparationHttp(token,{capture:()=>localSeat,reviews,confirm:async()=>{asked++;return false},stack:async()=>{throw Error('no actual stack')}})
  const server=createServer((req,res)=>{if(!handle(req,res))res.writeHead(404).end()})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  try {
    const address=server.address();if(!address||typeof address==='string')throw Error('No disposable listener')
    // Canonical home in the client is realpath; use that same path in the fake seat.
    const {realpathSync}=await import('node:fs'); localSeat.home=localSeat.dataRoot=realpathSync(home)
    mkdirSync(join(home,'client')); writeFileSync(join(home,'client','host.json'),JSON.stringify({port:address.port,token}))
    const headers={authorization:`Bearer ${token}`,'x-hobkin-home':encodeURIComponent(localSeat.home),'x-hobkin-data-root':encodeURIComponent(localSeat.dataRoot),'content-type':'application/json'}
    const url=`http://127.0.0.1:${address.port}/reviews/preparation`
    const request=await fetch(url,{method:'POST',headers,body:JSON.stringify({id,op:'refresh',preview:false,approval:true})});expect(request.status).toBe(400)
    for(const body of [{id,op:'stop',preview:false,quiet:true},{id,op:'refresh',preview:false,quiet:false}]) expect((await fetch(url,{method:'POST',headers,body:JSON.stringify(body)})).status).toBe(400)
    const wrongHome=await fetch(url,{method:'POST',headers:{...headers,'x-hobkin-home':'wrong'},body:JSON.stringify({id,op:'refresh',preview:false})});expect(wrongHome.status).toBe(409)
    const {parseReviewPrepareArgs,runReviewPrepare}=await import('../../packages/hobkin/src/cli/review-prepare-contract.mjs')
    const output={write:()=>{}}
    const run=(words: string[], env: Record<string,string>) => runReviewPrepare(home,parseReviewPrepareArgs('reviews',words)!,{output,env})
    const turn={HOBKIN_TURN:'a'.repeat(32)}
    for(const words of [['refresh',id,'--preview'],...['prepare','stop','make-stack'].map(op=>[op,id,'--head',head])]) {
      await expect(run(words,turn)).rejects.toThrow('must use hobkin review')
    }
    expect((await run(['refresh',id,'--preview'],{})).status).toBe('preview')
    expect((await run(['refresh',id,'--head',head,'--preview'],turn)).status).toBe('preview')
    await expect(run(['refresh',id,'--head',other],turn)).rejects.toThrow('not offered')
    expect(asked).toBe(0);expect(admitted).toBe(0)
    const result=await run(['refresh',id,'--head',head],turn)
    expect(result).toMatchObject({status:'admitted',run:'new-run',head});expect(asked).toBe(0);expect(admitted).toBe(1)
    await expect(run(['make-stack',id,'--head',head],{})).rejects.toThrow('cancelled')
    expect(asked).toBe(1);expect(admitted).toBe(1)
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(home,{recursive:true,force:true})}
})
