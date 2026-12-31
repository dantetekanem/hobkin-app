import { describe, expect, test } from 'bun:test'
import { createServer } from 'node:http'
import { reviewVerdictHttp,reviewVerdictOperator } from '../src/review/verdict-operator.ts'

const head = 'a'.repeat(40), base = 'b'.repeat(40)
const seat = { home: '/fixture', dataRoot: '/fixture/data', epoch: '1' }
const request = { id: 'change:fixture:one', head, verdict: 'remove-review' as const, op: 'submit' as const }
function fixture() {
  let changed = false, removed = 0, confirmed = 0
  const read = async () => ({ id: request.id, head, base, fingerprint: changed ? 'edited' : 'original', snapshot: 's', layer: 'one', project: 'fixture', notes: [], draft: null, unseen: null, stack: null, conflict: null, lines: ['Remove review and notes only.'], handoff: null })
  const state = { read, remove: (_r: typeof request, guard: () => void) => { guard(); removed++; return {id:request.id,removed:true as const} }, confirm: async () => { confirmed++; return true }, capture: () => seat }
  return { state, change: () => { changed = true }, counts: () => ({ removed, confirmed }) }
}
describe('review verdict operator', () => {
  test('preview does not confirm or dispatch', async () => {
    const f = fixture(), run = reviewVerdictOperator(f.state)
    expect((await run({ ...request, op: 'preview' }, seat, new AbortController().signal)).status).toBe('preview')
    expect(f.counts()).toEqual({ removed: 0, confirmed: 0 })
  })
  test('only native confirmation followed by equal facts admits removal', async () => {
    const f = fixture(), run = reviewVerdictOperator(f.state)
    expect((await run(request, seat, new AbortController().signal)).status).toBe('removed')
    expect(f.counts()).toEqual({ removed: 1, confirmed: 1 })
  })
  test('changed facts, declined or aborted approval never remove', async () => {
    for (const outcome of ['edited', 'declined', 'aborted']) {
      const f = fixture(), signal = new AbortController()
      const run = reviewVerdictOperator({ ...f.state, confirm: async () => { if (outcome === 'edited') f.change(); if (outcome === 'aborted') signal.abort(); return outcome !== 'declined' } })
      await expect(run(request, seat, signal.signal)).rejects.toThrow()
      expect(f.counts().removed).toBe(0)
    }
  })
  test('unattestable action only hands off, never confirms or removes', async () => {
    const f = fixture(), run = reviewVerdictOperator({ ...f.state, read: async () => ({ ...await f.state.read(), handoff: 'Review actions / Approve and merge' }) })
    expect((await run({ ...request, verdict: 'approve-merge' }, seat, new AbortController().signal)).status).toBe('handoff')
    expect(f.counts()).toEqual({ removed: 0, confirmed: 0 })
  })
})

describe('exact verdict admission', () => {
  test('replaced seat at final dispatch guard admits no mutation', async () => {
    const f=fixture();let actualSeat=seat
    const run=reviewVerdictOperator({...f.state,capture:()=>actualSeat,remove:(r,guard)=>{actualSeat={...seat,epoch:'2'};return f.state.remove(r,guard)}})
    await expect(run(request,seat,new AbortController().signal)).rejects.toThrow()
    expect(f.counts().removed).toBe(0)
  })
  test('concurrent confirmations do not double dispatch', async () => {
    const f=fixture();let decide!:(value:boolean)=>void;let start!:()=>void
    const decision=new Promise<boolean>(resolve=>{decide=resolve});const started=new Promise<void>(resolve=>{start=resolve})
    const run=reviewVerdictOperator({...f.state,confirm:()=>{start();return decision}})
    const first=run(request,seat,new AbortController().signal)
    await started
    await expect(run(request,seat,new AbortController().signal)).rejects.toThrow('pending')
    decide(true)
    expect((await first).status).toBe('removed')
    expect(f.counts().removed).toBe(1)
  })
})

// A private synthetic home and injected transport exercise the public argument/receipt boundary.
import { mkdtemp, mkdir, writeFile, rm, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseReviewVerdictArgs,runReviewVerdict } from 'hobkin/src/cli/review-verdict-contract.mjs'

test('CLI requires canonical pin and has no answer or summary argument',()=>{
  const words=['submit',request.id,'--head',head,'--verdict','remove-review']
  expect(parseReviewVerdictArgs('reviews',words)?.action).toEqual(request)
  expect(parseReviewVerdictArgs('reviews',[...words,'--repo','owner/repo'])?.action).toEqual({...request,repo:'owner/repo'})
  expect(()=>parseReviewVerdictArgs('reviews',[...words,'--repo',''])).toThrow()
  expect(()=>parseReviewVerdictArgs('reviews',[...words,'--repo','owner/repo','--repo','owner/other'])).toThrow()
  expect(()=>parseReviewVerdictArgs('reviews',[...words,'--confirm','yes'])).toThrow()
  expect(()=>parseReviewVerdictArgs('reviews',['submit',request.id,'--head',head.slice(0,7),'--verdict','approve'])).toThrow()
  expect(()=>parseReviewVerdictArgs('reviews',[...words,'--verdict','approve'])).toThrow()
})
test('injected CLI previews read only, and handoff reports verified focus, never a merge',async()=>{
  const home=await mkdtemp(join(tmpdir(),'rv10-fixture-'))
  try {
    await mkdir(join(home,'client'));await writeFile(join(home,'client','host.json'),JSON.stringify({port:19999,token:'fixture-token'}))
    const f=fixture();const {fingerprint: _fingerprint,...visible}=await f.state.read();const receipt={...visible,op:'submit',verdict:'approve-merge',status:'handoff',handoff:'Review actions / Approve and merge'}
    const fetchImpl=(async (_url:unknown,init?:RequestInit)=>{
      expect(JSON.parse(String(init?.body))).toEqual({id:request.id,head,verdict:'approve-merge',op:'submit'})
      return new Response(JSON.stringify(receipt))
    }) as typeof fetch
    let output=''
    await runReviewVerdict(home,{action:{...request,verdict:'approve-merge'},json:true},{env:{},fetchImpl,output:{write(v){output+=v}},focusUi:async(_root,{action})=>JSON.stringify({view:{screen:'review',visible:true,reviewDetail:{action,state:{status:'human-handoff',control:'Approve and merge'}}}})})
    expect(JSON.parse(output)).toMatchObject({status:'handoff',focused:'Approve and merge',notice:'Native control focused. Nothing was submitted.'})
    let focusCalls=0
    await expect(runReviewVerdict(home,{action:{...request,verdict:'approve-merge',repo:'owner/repo'},json:true},{env:{},fetchImpl:(async()=>new Response(JSON.stringify(receipt))) as typeof fetch,output:{write(){throw Error('Unverified receipt')}},focusUi:async()=>{focusCalls++;return ''}})).rejects.toThrow('Invalid verdict receipt')
    expect(focusCalls).toBe(0)
  } finally {await rm(home,{recursive:true,force:true})}
})

import { Reviews } from '../src/review/reviews.ts'
import { reviewStore } from '../src/review/store.ts'
import { targetOfReviewId } from '#shared/review/ids.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'

test('native review service plans saved-note removal and rechecks live head and edited artifact',async()=>{
  const home=await mkdtemp(join(tmpdir(),'rv10-service-'))
  try {
    const sample=JSON.parse(await readFile(new URL('../../ui/src/features/review/sample/review.json',import.meta.url),'utf8')) as Review
    const files=JSON.parse(await readFile(new URL('../../ui/src/features/review/sample/files.json',import.meta.url),'utf8')) as ReviewFileContents[]
    const id='change:hobkin:7d02c9', target=targetOfReviewId(id)!, store=reviewStore(home)
    const review={...sample,id}
    store.write(target,review,files)
    let tip=review.change.head,workers=0, repo="owner/actual", asks=0, removals=0
    const source={head:async()=>tip,read:async()=>{throw Error('No review preparation may run.')}}
    const reviews=new Reviews({store,projectRepository:()=>repo,sources:{change:source,pull:source},head:()=>tip,work:()=>({workAction:async()=>{workers++;throw Error('No worker may run.')}}),card:()=>({landing:'merge',yes:'Merge exactly this commit',branch:review.change.branch,pr:null,stack:{id:'stack',layer:2,of:2,name:null,below:'one',base:review.change.base}})})
    const targetRequest={id,head:tip,verdict:'remove-review',op:'submit'} as const
    const context={capture:()=>seat,read:reviews.operatorVerdictPreview.bind(reviews),remove:reviews.operatorRemove.bind(reviews)}
    const facts=await context.read({...targetRequest,op:'preview'})
    expect(await context.read({...targetRequest,op:'preview',repo:'hobkin'})).toMatchObject({repo:'hobkin'})
    expect(facts.stack).toMatchObject({layer:2,below:'one'})
    expect(facts.lines.join(' ')).toContain('Keep the branch and pull request')
    const edited=reviewVerdictOperator({...context,confirm:async()=>{store.saveNotes(target,{entries:[],draft:{text:'new draft',intent:'comment'}});return true}})
    await expect(edited(targetRequest,seat,new AbortController().signal)).rejects.toThrow()
    expect(store.latest(target)).not.toBeNull()
    const moved=reviewVerdictOperator({...context,confirm:async()=>{tip='f'.repeat(40);return true}})
    await expect(moved(targetRequest,seat,new AbortController().signal)).rejects.toThrow()
    tip=review.change.head
    const liveHome=await realpath(home), liveSeat={...seat,home:liveHome,dataRoot:liveHome}
    const token='fixture-only-token'
    const handle=reviewVerdictHttp(token,{...context,capture:()=>liveSeat,confirm:async()=>{asks++;return true},remove:(r,guard,fingerprint)=>{removals++;return context.remove(r,guard,fingerprint)}})
    const server=createServer((req,res)=>{if(!handle(req,res))res.writeHead(404).end()})
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    try {
      const address=server.address();if(!address||typeof address==='string')throw Error('No fixture listener')
      await mkdir(join(home,'client'),{recursive:true});await writeFile(join(home,'client','host.json'),JSON.stringify({port:address.port,token}))
      const submit=(repo:string)=>runReviewVerdict(home,parseReviewVerdictArgs('reviews',['submit',id,'--head',tip,'--repo',repo,'--verdict','remove-review','--json'])!,{env:{},output:{write(){}}})
      await expect(submit('owner/wrong')).rejects.toThrow('repository')
      expect([asks,removals,workers]).toEqual([0,0,0])
      expect(store.latest(target)).not.toBeNull()
      const swapped=reviewVerdictOperator({...context,confirm:async()=>{repo='other/project';return true}})
      await expect(swapped({...targetRequest,repo:'owner/actual'},seat,new AbortController().signal)).rejects.toThrow()
      expect(store.latest(target)).not.toBeNull()
      repo='owner/actual'
      const direct=await context.read({...targetRequest,repo:'owner/actual'})
      repo='other/project'
      expect(()=>context.remove({...targetRequest,repo:'owner/actual'},()=>{},direct.fingerprint)).toThrow('repository')
      expect(store.latest(target)).not.toBeNull()
      repo='owner/actual'
      expect(await submit(repo)).toMatchObject({status:'removed',repo})
      expect([asks,removals,workers]).toEqual([1,1,0])
    } finally {await new Promise<void>(resolve=>server.close(()=>resolve()))}
    expect(store.latest(target)).toBeNull()
    expect(workers).toBe(0)
  } finally {await rm(home,{recursive:true,force:true})}
})

test('PR preview distinguishes closure, branch removal and draft stack hold with no post or delete',async()=>{
  const home=await mkdtemp(join(tmpdir(),'rv10-pr-'))
  try {
    const sample=JSON.parse(await readFile(new URL('../../ui/src/features/review/sample/review.json',import.meta.url),'utf8')) as Review
    const files=JSON.parse(await readFile(new URL('../../ui/src/features/review/sample/files.json',import.meta.url),'utf8')) as ReviewFileContents[]
    const id='pr:fixture/repo/7',target=targetOfReviewId(id)!,store=reviewStore(home)
    const review={...sample,id,change:{...sample.change,project:'fixture/repo',item:'#7',branch:'topic'}}
    store.write(target,review,files,{preparedAt:'2026-11-19T12:00:00.000Z',storyBy:'host',owner:{author:'fixture-user',mine:true}})
    const pin=review.change.head
    let hostedReads=0,writes=0,headReads=0
    const source={head:async()=>{headReads++;return pin},read:async()=>{throw Error('No preparation allowed.')}}
    const reviews=new Reviews({store,sources:{change:source,pull:source},head:()=>pin,work:()=>({workAction:async()=>{throw Error('No worker allowed.')}}),card:()=>null,gh:async(args)=>{
      if(args.includes('--method')){writes++;throw Error('No mutation allowed.')}
      hostedReads++
      const path=args.at(-1)??''
      let body:unknown
      if(path==='user')body={login:'fixture-user'}
      else if(path==='repos/fixture/repo')body={default_branch:'main',node_id:'inert'}
      else if(path==='repos/fixture/repo/pulls/7')body={state:'open',draft:true,mergeable:false,user:{login:'fixture-user'},head:{sha:pin,ref:'topic',repo:{full_name:'fixture/repo'}},base:{ref:'lower',repo:{full_name:'fixture/repo'}}}
      else if(path==='repos/fixture/repo/branches/topic')body={protected:false}
      else if(path.includes('head=fixture%3Alower'))body=[{number:6,head:{ref:'lower',repo:{full_name:'fixture/repo'}},base:{ref:'main'}}]
      else if(path.includes('head=fixture%3Atopic'))body=[{number:7}]
      else if(path.includes('state=open'))body=[]
      else throw Error('Unexpected inert read: '+path)
      return {kind:'done',stdout:JSON.stringify(body)}
    }})
    const run=reviewVerdictOperator({capture:()=>seat,read:reviews.operatorVerdictPreview.bind(reviews),remove:reviews.operatorRemove.bind(reviews),confirm:async()=>{throw Error('No approval may be requested for handoff.')}})
    const examine=(verdict:'discard'|'discard-branch'|'approve-merge',op:'preview'|'submit'='preview')=>run({id,head:pin,verdict,op},seat,new AbortController().signal)
    await expect(run({id,head:pin,verdict:'approve-merge',op:'submit',repo:'other/repo'},seat,new AbortController().signal)).rejects.toThrow('repository')
    expect([hostedReads,headReads,writes]).toEqual([0,0,0])
    expect((await run({id,head:pin,verdict:'discard',op:'preview',repo:'fixture/repo'},seat,new AbortController().signal)).repo).toBe('fixture/repo')
    expect((await examine('discard')).lines.join(' ')).toContain('Its branch stays')
    expect((await examine('discard-branch')).lines.join(' ')).toContain('delete its branch topic')
    const merge=await examine('approve-merge','submit')
    expect(merge).toMatchObject({status:'handoff',handoff:'Review actions / Merge (draft must be made ready by the user)',pullDraft:true,conflict:true,stack:{below:[6],of:2}})
    expect(merge.blocked).toContain('merge #6 first')
    expect(writes).toBe(0)
  } finally {await rm(home,{recursive:true,force:true})}
})

test('named-host preview does not fetch a checkout to attest an unknown comparison',async()=>{
  const home=await mkdtemp(join(tmpdir(),'rv10-named-pr-'))
  try {
    const sample=JSON.parse(await readFile(new URL('../../ui/src/features/review/sample/review.json',import.meta.url),'utf8')) as Review
    const files=JSON.parse(await readFile(new URL('../../ui/src/features/review/sample/files.json',import.meta.url),'utf8')) as ReviewFileContents[]
    const id='pr:fixture:demo/repo/8',target=targetOfReviewId(id)!,store=reviewStore(home)
    const review={...sample,id,change:{...sample.change,project:'demo/repo',item:'#8'}}
    store.write(target,review,files,{preparedAt:'2026-11-19T12:00:00.000Z',storyBy:'host',owner:{author:'me',mine:true}})
    let reads=0,checkouts=0
    const source={head:async()=>review.change.head,start:async()=>{checkouts++;throw Error('No checkout allowed.')},read:async()=>{throw Error('No preparation allowed.')}}
    const reviews=new Reviews({store,sources:{change:source,pull:source},head:()=>review.change.head,card:()=>null,work:()=>({workAction:async()=>{throw Error('No worker allowed.')}}),apiOf:()=>async(call)=>{
      if(call.method&&call.method!=='GET')throw Error('No write allowed.')
      reads++
      return JSON.stringify({state:'open',draft:false,mergeable:true,user:{login:'me'},head:{sha:review.change.head,ref:'topic'},base:{ref:'main'}})
    }})
    const facts=await reviews.operatorVerdictPreview({id,head:review.change.head,verdict:'remove-review',op:'preview'})
    expect(facts.rangeVerified).toBe(false)
    expect(facts.handoff).toBe('Review actions / Only remove the review')
    expect(reads).toBeGreaterThan(0)
    expect(checkouts).toBe(0)
    expect(store.latest(target)).not.toBeNull()
  } finally {await rm(home,{recursive:true,force:true})}
})


test('disposable loopback rejects shell answers, foreign home, and declined native confirmation',async()=>{
  const f=fixture(), token='fixture-only-token'
  let asked=0
  const handle=reviewVerdictHttp(token,{...f.state,confirm:async()=>{asked++;return false}})
  const server=createServer((req,res)=>{if(!handle(req,res))res.writeHead(404).end()})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  try {
    const address=server.address();if(!address||typeof address==='string')throw Error('No fixture listener')
    const url=`http://127.0.0.1:${address.port}/reviews/verdict`
    const headers={authorization:`Bearer ${token}`,'x-hobkin-home':encodeURIComponent(seat.home),'x-hobkin-data-root':encodeURIComponent(seat.dataRoot),'content-type':'application/json'}
    const call=(body:unknown,extra:Record<string,string>={})=>fetch(url,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)})
    expect((await call({...request,confirm:'yes'})).status).toBe(400)
    for (const repo of [null,42,'','owner/repo\n']) expect((await call({...request,repo})).status).toBe(400)
    expect((await call(request,{'x-hobkin-home':'other'})).status).toBe(409)
    const preview=await call({...request,op:'preview'})
    expect(await preview.json()).toMatchObject({status:'preview',head})
    expect(asked).toBe(0)
    expect((await call(request)).status).toBe(409)
    expect(asked).toBe(1)
    expect(f.counts().removed).toBe(0)
  } finally { await new Promise<void>(resolve=>server.close(()=>resolve())) }
})
