import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DecisionOperator,type DecisionSeat} from '../src/decision-operator.ts'
import {hostRows} from '../../ui/src/features/actions/host.ts'
import {isActionItem} from '../../ui/src/features/actions/items.ts'
import {parseDecisionOperator} from 'hobkin/src/cli/decision-operator-contract.mjs'

const selectedHome={home:'/fixture-home',dataRoot:'/fixture-data'}
const ask=(id:string)=>({id,key:`key-${id}`,from:'fixture',question:'Same title?',tldr:'Same title?',choices:[{value:'yes',label:'Yes'},{value:'no',label:'No'}],answerTo:{kind:'routine',id:`routine-${id}`},recommended:null,why:null,changed:null,at:'2026-11-08T08:00:00Z'})
const rows=()=>hostRows({decisions:[ask('a'),ask('b')],waiting:{asks:[{kind:'proposal',slug:'demo',project:'Demo',title:'Same title?',offeredAt:'2026-11-09T09:00:00Z'}],proposals:[{id:'a1b2c3',scope:'work.demo',title:'Plan it',question:'Plan it?',at:'2026-11-09T08:00:00Z'}],reports:[{id:'report',title:'Not a decision'}]}}).filter(isActionItem)
function fixture(confirm?:(prompt:string,signal:AbortSignal)=>Promise<boolean>) {
  let published=rows(),fresh=published,epoch='epoch-1',calls:string[]=[]
  const seat=():DecisionSeat=>({...selectedHome,epoch,rows:()=>published,freshRows:()=>fresh,
    answerItem:async(row,answer)=>{calls.push(`answer:${row.id}:${JSON.stringify(answer)}`);published=published.filter(r=>r.id!==row.id);fresh=published;return {status:'handler-completed',delivery:{recipient:'main',message:'fixture-message',status:'queued'}}},
    dismissItem:async(row)=>{calls.push(`dismiss:${row.id}`);published=published.filter(r=>r.id!==row.id);fresh=published;return true}})
  const operator=new DecisionOperator(seat,confirm)
  const signal=new AbortController().signal
  const list=async()=>{const result=await operator.run({op:'list'},signal,selectedHome);assert.ok(result.ok&&'rows'in result);return result.rows}
  return {operator,signal,list,calls,replace:()=>{published=hostRows({decisions:[{...ask('a'),question:'Replacement asks something else.'},ask('b')]}).filter(isActionItem);fresh=published},replacePersisted:()=>{fresh=hostRows({decisions:[{...ask('a'),question:'Replacement not yet published.'},ask('b')]}).filter(isActionItem)},epoch:()=>{epoch='epoch-2'}}
}

test('lists native filed and generated cards in order, not a report or a duplicate display-title guess',async()=>{
  const f=fixture(),all=await f.list()
  assert.deepEqual(all.map(row=>row.id),['a','b','waiting:proposals:a1b2c3','waiting:asks:demo:'])
  assert.equal(all[0]!.title,all[1]!.title)
  assert.notEqual(all[0]!.ref,all[1]!.ref)
  assert.equal(all[2]!.target,'learning:a1b2c3:2026-11-09T08:00:00Z')
  assert.equal(all[3]!.target,'project:demo:2026-11-09T09:00:00Z')
  assert.equal(all[3]!.typed,false)
  assert.equal((await f.operator.run({op:'show',id:'Same title?'},f.signal,selectedHome)).ok,false)
  assert.deepEqual(await f.operator.run({op:'answer',id:'a',ref:all[0]!.ref,answer:{value:'yes'}},f.signal,selectedHome),{ok:false,code:'unsupported'})
  assert.deepEqual(f.calls,[])
})

test('a single explicit native approval pins the exact card/choice; queue receipt is never execution and replay is stale',async()=>{
  let prompts:string[]=[],release!:(_:boolean)=>void
  const f=fixture(async prompt=>{prompts.push(prompt);return await new Promise<boolean>(resolve=>{release=resolve})})
  const [a,b]=await f.list(),ref=b!.ref
  const pending=f.operator.run({op:'answer',id:'b',ref,answer:{number:1}},f.signal,selectedHome)
  assert.match(prompts[0]!,/Exact ID: b.*Yes/s)
  assert.deepEqual(f.calls,[])
  assert.deepEqual(await f.operator.run({op:'answer',id:'b',ref,answer:{value:'no'}},f.signal,selectedHome),{ok:false,code:'busy'})
  release(true)
  assert.deepEqual(await pending,{ok:true,home:selectedHome.home,op:'answer',id:'b',status:'handler-completed',delivery:{recipient:'main',message:'fixture-message',status:'queued'}})
  assert.deepEqual(f.calls,['answer:b:{"value":"yes"}'])
  assert.deepEqual(await f.operator.run({op:'answer',id:'b',ref,answer:{value:'yes'}},f.signal,selectedHome),{ok:false,code:'stale'})
  assert.equal((await f.list()).find(row=>row.id==='a')!.ref,a!.ref)
})

for(const change of ['replace','replacePersisted','epoch'] as const)test(`${change} during approval refuses dispatch`,async()=>{
  let release!:(_:boolean)=>void
  const f=fixture(async()=>await new Promise<boolean>(resolve=>{release=resolve}))
  const [a]=await f.list()
  const pending=f.operator.run({op:'dismiss',id:'a',ref:a!.ref},f.signal,selectedHome)
  f[change]();release(true)
  assert.deepEqual(await pending,{ok:false,code:'stale'})
  assert.deepEqual(f.calls,[])
})

test('declines, invalid choices, cross-home, forged revision and typed generated choice refuse; dismissal never answers',async()=>{
  let allow=false,confirmations=0
  const f=fixture(async()=>{confirmations++;return allow})
  const all=await f.list(),a=all[0]!,learning=all[2]!
  assert.deepEqual(await f.operator.run({op:'answer',id:'a',ref:a.ref,answer:{value:'bad'}},f.signal,selectedHome),{ok:false,code:'invalid'})
  assert.deepEqual(await f.operator.run({op:'answer',id:learning.id!,ref:learning.ref,answer:{typed:'fixture'}},f.signal,selectedHome),{ok:false,code:'invalid'})
  assert.deepEqual(await f.operator.run({op:'dismiss',id:'a',ref:a.ref},f.signal,{...selectedHome,home:'/other'}),{ok:false,code:'unavailable'})
  assert.deepEqual(await f.operator.run({op:'dismiss',id:'a',ref:'0'.repeat(64)},f.signal,selectedHome),{ok:false,code:'stale'})
  assert.equal(confirmations,0)
  assert.deepEqual(await f.operator.run({op:'dismiss',id:'a',ref:a.ref},f.signal,selectedHome),{ok:false,code:'declined'})
  allow=true
  assert.deepEqual(await f.operator.run({op:'dismiss',id:'a',ref:a.ref},f.signal,selectedHome),{ok:true,home:selectedHome.home,op:'dismiss',id:'a',status:'dismissed-unanswered'})
  assert.deepEqual(f.calls,['dismiss:a'])
  assert.throws(()=>parseDecisionOperator(['answer','a','yes','--approved']))
  assert.throws(()=>parseDecisionOperator(['answer','a','yes','--ref',a.ref,'--name','decision.answer']))
})

import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {initialize} from 'hobkin/src/cli/config.mjs'
import {fileDecision} from 'hobkin/src/cli/decisions.mjs'
import {readActionDecisions,readWaiting} from 'hobkin/src/cli/pending-read.mjs'
import {beginActionSelection,finishActionSelection,actionSelection,readDismissedActionIds} from 'hobkin/src/cli/action-dismissal.mjs'
import {actionOperatorSeat} from '../src/action-operator-seat.ts'
import type {HobkinApplication,HobkinSnapshot} from 'hobkin/src/cli/application.mjs'

test('the production seat verifies the exact durable choice and notice even when native refresh fails',async t=>{
  const root=mkdtempSync(join(tmpdir(),'action-seat-fixture-'));t.after(()=>rmSync(root,{recursive:true,force:true}));initialize(root,{cwd:root})
  const choices=[{value:'yes',label:'Yes'},{value:'no',label:'No'}]
  const a=fileDecision(root,{from:'fixture',question:'Which?',choices,answerTo:{kind:'chat'}}).id
  const b=fileDecision(root,{from:'fixture',question:'Other?',choices,answerTo:{kind:'chat'}}).id
  const snapshot:HobkinSnapshot={decisions:readActionDecisions(root),waiting:readWaiting(root),connection:'connected'}
  const sent:unknown[][]=[]
  const app:Pick<HobkinApplication,'workAction'|'refresh'|'snapshot'>={snapshot,refresh:async()=>snapshot,workAction:async(...args:unknown[])=>{
    sent.push(args);const [,id]=args as [string,string]
    beginActionSelection(root,{id,title:'Fixture',choice:'Yes'},Date.now());finishActionSelection(root,id,'unknown');throw Error('Fake delivery failure; persisted notice remains.')
  }}
  const bound={home:root,dataRoot:root,epoch:'fixture-live'}
  const op=new DecisionOperator(()=>actionOperatorSeat(app,bound),async()=>true),signal=new AbortController().signal
  const list=await op.run({op:'list'},signal,bound);assert.ok(list.ok&&'rows'in list)
  const first=list.rows.find(row=>row.id===a)!,second=list.rows.find(row=>row.id===b)!
  assert.deepEqual(await op.run({op:'answer',id:a,ref:first.ref,answer:{value:'yes'}},signal,bound),{ok:true,home:root,op:'answer',id:a,status:'selection-saved'})
  assert.equal(actionSelection(root,a)?.outcome,'unknown')
  assert.equal(sent.length,1)
  assert.deepEqual(await op.run({op:'dismiss',id:b,ref:second.ref},signal,bound),{ok:true,home:root,op:'dismiss',id:b,status:'dismissed-unanswered'})
  assert.ok(readDismissedActionIds(root).includes(b));assert.equal(actionSelection(root,b),undefined)
  assert.equal(sent.length,1,'dismiss never invokes the answer route')
  assert.deepEqual(await op.run({op:'answer',id:a,ref:first.ref,answer:{value:'yes'}},signal,bound),{ok:false,code:'stale'})
})
