import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { temporaryDirectory, afterTest } from './support.ts'
import { agentChildHttp } from '../src/agent-child-control.ts'
import { agentReplyHttp } from '../src/agent-reply-control.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import type { HobkinConversation } from '#shared/protocol/hobkins.ts'
// @ts-expect-error Native JS class does not publish declarations.
import { Hobkins, hobkinSummaries } from 'hobkin/src/cli/hobkins.mjs'
const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
const id = 'deadbeef', owner = `durable:${id}`, run = `hobkin:${id}:1`, child = `teams:${run}/tool:one`
const engine = {kind:'tier',tier:'fast'}, createdAt='2026-01-01T00:00:00.000Z'
function command(home:string,...args:string[]) {
  return new Promise<{status:number|null,out:string,err:string}>((resolve,reject)=>{
    const proc=spawn(process.execPath,[cli,'agents',...args],{cwd:home,env:{HOME:home,HOBKIN_HOME:home,HOBKIN_TURN:'',PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']})
    let out='',err='';proc.stdout.on('data',data=>out+=data);proc.stderr.on('data',data=>err+=data);proc.on('error',reject);proc.on('close',status=>resolve({status,out,err}))
  })
}
async function mount(t: Parameters<typeof temporaryDirectory>[0], home:string, token:string, handler:(req:import('http').IncomingMessage,res:import('http').ServerResponse)=>boolean) {
  const server=createServer((req,res)=>{if(!handler(req,res))res.writeHead(404).end()})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));afterTest(t,()=>server.close())
  mkdirSync(join(home,'client'),{recursive:true});writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as {port:number}).port,token}))
}

test('Teams controls call native current turn with exact lifecycle after approval and never act on its replacement', {timeout:30_000},async t=>{
  const home=realpathSync(temporaryDirectory(t)), token='native-fixture-teams'
  let epoch='one',approved=false,drift=false,duringRead=false,prompts=0
  const record={id,state:'working',run,turns:1,createdAt}
  const teams=[{key:'tool:one',name:'same name',lifecycle:'life-one',state:'running'},{key:'tool:two',name:'same name',lifecycle:'life-two',state:'running'}]
  const outbound:unknown[]=[]
  const native=new Hobkins({root:home,runner:{},runtime:{state:async()=>{if(duringRead)teams[0]!.lifecycle='at-dispatch';return {hobkins:{[id]:record}}},controlSubagent:async(targetRun:string,target:unknown)=>{outbound.push({targetRun,target});return {message:'Private fixture transcript'}}}})
  const capture=()=>({home,dataRoot:home,epoch,snapshot:{hobkins:[record],teamsAgents:{[run]:teams}} as unknown as WireSnapshot,send:(id:string,run:string,target:any,guard:()=>boolean)=>native.subagent(id,run,target,guard)})
  const handler=agentChildHttp(token,capture,async prompt=>{prompts++;assert.match(prompt,/life-one/);if(drift)teams[0]!.lifecycle='replacement';return approved})
  await mount(t,home,token,handler)
  const control=(action:string,lifecycle='life-one',...text:string[])=>command(home,'child',action,owner,child,'--lifecycle',lifecycle,...text,'--json')
  assert.notEqual((await control('stop','wrong-life')).status,0);assert.equal(prompts,0)
  assert.notEqual((await control('message','life-one','fixture-only text')).status,0);assert.equal(outbound.length,0)
  approved=true;drift=true
  assert.notEqual((await control('stop')).status,0);assert.equal(outbound.length,0)
  drift=false;teams[0]!.lifecycle='life-one';duringRead=true
  assert.notEqual((await control('interrupt')).status,0);assert.equal(outbound.length,0)
  duringRead=false;teams[0]!.lifecycle='life-one';epoch='one'
  for(const action of ['message','interrupt','stop']){
    const result=await control(action,'life-one',...(action==='message'?['fixture-only text']:[]));assert.equal(result.status,0,result.err);assert.equal(JSON.parse(result.out).status,'requested');assert.doesNotMatch(result.out,/fixture-only text|Private fixture transcript/)
  }
  assert.equal(outbound.length,3);assert.deepEqual(outbound[0],{targetRun:run,target:{action:'message',lifecycle:'life-one',name:'same name',text:'fixture-only text'}})
  teams[0]!.state='done';assert.notEqual((await control('stop')).status,0);assert.equal(outbound.length,3)
})

test('only an exact approved current turn reply is dispatched through the native waiting-turn transaction', {timeout:30_000}, async t=>{
  const home=realpathSync(temporaryDirectory(t)),token='native-fixture-reply'
  const manifest={project:'fixture-project',branch:'topic',action:'push',files:['example.ts']}
  const reply='Private printed fixture answer.\n\n```hobkin-files\n'+JSON.stringify(manifest)+'\n```'
  const record={id,state:'waiting',run:null,turns:1,createdAt,cwd:home,engine,title:'Same name',waiting:{since:createdAt,seen:true},last:{status:'completed',said:'fixture',at:createdAt}}
  const state={hobkins:{[id]:record},runs:{[run]:{id:run,status:'completed',hobkin:{id,turn:1,asked:'Private question'},result:{text:reply},cwd:home}}}
  let approved=false,drift=false,transactionDrift=false,prompts=0
  const native=new Hobkins({root:home,runner:{},runtime:{state:async()=>state,change:async(fn:(state:unknown)=>unknown)=>{if(transactionDrift)state.runs[run]!.result.text='Changed at commit';return fn(state)}}})
  const outbound:unknown[]=[]
  native.startTurn=(next:any,text:string)=>{outbound.push({run:next.run,text})}
  const snapshot=()=>({hobkins:hobkinSummaries(state),jobActivity:{}} as WireSnapshot)
  const handler=agentReplyHttp(token,()=>({home,dataRoot:home,epoch:'one',snapshot,read:async()=>({hobkin:snapshot().hobkins?.[0],turns:[{n:1,run,status:'completed',asked:state.runs[run]!.hobkin.asked,reply:state.runs[run]!.result.text}]}) as unknown as HobkinConversation,send:(id,text,binding,guard)=>native.sayApprovedReply(id,text,binding,guard)}),async prompt=>{prompts++;assert.match(prompt,/Commit and push/);assert.match(prompt,/fixture-project \/ topic/);assert.doesNotMatch(prompt,/Private printed/);if(drift)state.runs[run]!.result.text='Changed offer';return approved})
  await mount(t,home,token,handler)
  const request=(label='Commit and push',turn='1')=>command(home,'reply',owner,'--turn',turn,label,'--json')
  assert.notEqual((await request('Open a Pull Request')).status,0);assert.equal(prompts,0)
  assert.notEqual((await request()).status,0);assert.equal(outbound.length,0)
  approved=true;drift=true;assert.notEqual((await request()).status,0);assert.equal(outbound.length,0)
  drift=false;state.runs[run]!.result.text=reply;transactionDrift=true;assert.notEqual((await request()).status,0);assert.equal(outbound.length,0)
  transactionDrift=false;state.runs[run]!.result.text=reply
  const sent=await request();assert.equal(sent.status,0,sent.err);assert.deepEqual(JSON.parse(sent.out),{status:'requested',owner,turn:1,label:'Commit and push',run:`hobkin:${id}:2`});assert.doesNotMatch(sent.out,/Private|fixture-project/)
  assert.equal(outbound.length,1);assert.match((outbound[0] as {text:string}).text,/Verify the project, branch, remote, and exact edits/);assert.match((outbound[0] as {text:string}).text,/Do not force-push, merge, or deploy/)
  assert.notEqual((await request()).status,0);assert.equal(outbound.length,1)
})

// Exact labels that the native completed reply can display, independently checked against the same HTTP request guard.
test('all displayable fixed reply labels reach only the confirmed native request, not a shipping command', {timeout:30_000}, async t=>{
  const home=realpathSync(temporaryDirectory(t)),token='native-fixture-offer-table'
  const record={id,state:'waiting',run:null,turns:1,createdAt,cwd:home,engine,title:'Fixture',waiting:{since:createdAt,seen:true}}
  const snapshot=()=>({hobkins:[record],jobActivity:{}} as unknown as WireSnapshot)
  const nativeText=await import('../../ui/src/features/hobkins/task-files.ts')
  const manifest=(action:string)=>'Fixture completed.\n\n```hobkin-files\n'+JSON.stringify({project:'fixture-project',branch:'topic',action,files:['example.ts']})+'\n```'
  const cases=[
    ['Should I continue?', 'Yes, go ahead', false],
    ['Should I continue?', 'No, let’s rethink', false],
    [manifest('pr'), 'Open a Pull Request', true],
    [manifest('update-pr'), 'Update Pull Request', true],
    [manifest('push'), 'Commit and push', true],
  ] as const
  let reply='',label='',shipping=false,prompts=0
  const requested:unknown[]=[]
  const handler=agentReplyHttp(token,()=>({home,dataRoot:home,epoch:'one',snapshot,read:async()=>({hobkin:record,turns:[{n:1,run,status:'completed',asked:'Fixture question',reply}]}) as unknown as HobkinConversation,send:async(_id,text,binding,guard)=>{assert(guard());assert.equal(binding.sourceReply,reply);requested.push(text);return {run:`hobkin:${id}:2`,started:true,queued:false}}}), async prompt=>{prompts++;assert.match(prompt,new RegExp(label));assert.equal(prompt.includes('Shipping request:'),shipping);return true})
  await mount(t,home,token,handler)
  for(const [raw,offer,isShipping] of cases){
    reply=raw;label=offer;shipping=isShipping
    const result=await command(home,'reply',owner,'--turn','1',label,'--json')
    assert.equal(result.status,0,result.err);assert.equal(JSON.parse(result.out).label,label)
    assert.equal(requested.at(-1),nativeText.replyRequestText(label,shipping,1))
  }
  assert.equal(prompts,cases.length);assert.equal(requested.length,cases.length)
  reply=manifest('local');assert.notEqual((await command(home,'reply',owner,'--turn','1','Commit and push')).status,0)
  assert.equal(requested.length,cases.length)
})
