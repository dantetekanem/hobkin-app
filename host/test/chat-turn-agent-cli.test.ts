import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { resolveDataRoot } from 'hobkin/src/cli/migration/admission.mjs'
// @ts-expect-error Native job fixture enters the existing MJS admission path, which has no public declaration.
import { startSessionJob } from 'hobkin/src/cli/session-jobs.mjs'
// @ts-expect-error Private native pairing fixture uses the real project-local MJS reader.
import { poolMachines } from 'hobkin/src/cli/pool/machines.mjs'
import { HomeOwner } from '../src/owner.ts'
import { OperatorHome } from '../src/operator-home.ts'
import { agentOperatorSeat } from '../src/agent-operator-seat.ts'
import { chatSendHttp } from '../src/chat-send-http.ts'
import { afterTest, temporaryDirectory } from './support.ts'

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no})
  return {promise,resolve,reject}
}

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('real CLI reaches the exact local durable and job dispatch, never a same-ID replacement; Stop/Force use native lifecycle guards', { timeout: 120_000 }, async t => {
  const directory = temporaryDirectory(t), root = join(directory, 'home')
  const oldHome = process.env.HOBKIN_HOME
  afterTest(t, () => { if (oldHome === undefined) delete process.env.HOBKIN_HOME; else process.env.HOBKIN_HOME = oldHome })
  const ready=deferred<void>()
  const owner=new HomeOwner({root,live:false,real:false,scripted:{reply:()=>{throw Error('Unexpected model call')}},onSessionEvent(){},onChange(){
    if(owner.state.state==='live')ready.resolve(undefined);if(owner.state.state==='failed')ready.reject(Error(owner.state.message))
  }})
  afterTest(t,()=>owner.close());owner.start();await ready.promise
  const app=owner.app! as any, runtime=app.runtime, runner=app.runner
  let admitted=deferred<any>()
  const firstRequests: any[]=[]
  let finishFixture: (()=>void)|undefined
  const messages: {run:string;text:string;queue:string}[]=[], forced:string[]=[]
  let delayAdmission: {entered:ReturnType<typeof deferred<void>>;release:ReturnType<typeof deferred<void>>}|undefined
  const transports=new Map<string,{signal:AbortSignal;force:()=>void}>()
  // This private in-process harness records only the accepted native note. No executable, model, worker or transport starts.
  runner.runHarness=async (request:any, options:any)=>{
    assert.ok(['pi','claude','antigravity'].includes(request.harness))
    if(request.warm)return {status:'completed',harness:'pi'}
    if(request.sessionFile)writeFileSync(request.sessionFile,'Fixture only\n')
    const active=[...runtime.active.values()].find((row:any)=>row.request.harnessId===request.id), run=active.request.id
    const ended=deferred<void>()
    if(request.signal.aborted)ended.resolve(undefined);else request.signal.addEventListener('abort',()=>ended.resolve(undefined),{once:true})
    const transport={closed:ended.promise,force:()=>{forced.push(run)}}
    runtime.bindHarness(run,request.id,transport)
    transports.set(run,{signal:request.signal,force:transport.force})
    options.onReady(async (text:string,_images:unknown,queue:string,assertCurrent?:()=>void)=>{
      if (delayAdmission) {delayAdmission.entered.resolve(undefined);await delayAdmission.release.promise}
      assertCurrent?.();messages.push({run,text,queue});return {disposition:'queued'}
    })
    firstRequests.push(request)
    finishFixture=()=>ended.resolve(undefined)
    admitted.resolve(run)
    await ended.promise
    return {status:request.signal.aborted?'interrupted':'completed',sessionId:request.harness==='claude'?'fixture-claude-session':undefined,harness:request.harness,id:request.id,text:'',model:request.model,effort:request.effort,cost:null}
  }
  const dataRoot=resolveDataRoot(root), operatorHome=new OperatorHome();operatorHome.pin(root,dataRoot)
  let approve=true, onConfirm:(()=>void)|undefined;const prompts:string[]=[]
  const seat=agentOperatorSeat({owner,root,dataRoot,operatorHome,home:()=>realpathSync(root),native:false,modelProblem:()=>null,claudeMissing:async()=>null,antigravityMissing:async()=>null,onEnd:async()=>{}},undefined,async prompt=>{prompts.push(prompt);onConfirm?.();return approve})
  const token='fixture-chat-turn-token', route=chatSendHttp(token,seat.captureChat,seat.chat)
  const server=createServer((req,res)=>{if(!route(req,res))res.writeHead(404).end()});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  afterTest(t,()=>new Promise<void>(resolve=>server.close(()=>resolve())))
  mkdirSync(join(root,'client'),{recursive:true});writeFileSync(join(root,'client','host.json'),JSON.stringify({port:(server.address() as AddressInfo).port,token}))
  const run=(target:string,args:string[])=>new Promise<any>((resolve,reject)=>execFile(process.execPath,[entry,'chat',...args,'--to',target,'--home',root],{cwd:directory,timeout:15000,env:{HOME:directory,HOBKIN_HOME:root,HOBKIN_TURN:'',PATH:process.env.PATH??''}},(_err,out,err)=>{try{resolve(JSON.parse(out))}catch{reject(Error(err||out))}}))
  const turn=async(target:string)=>(await run(target,['turn'])).turn
  const action=(target:string,name:string,request:string,held:{run:string;generation:string},text?:string)=>{
    const file=join(directory,'message.txt');if(text!==undefined)writeFileSync(file,text)
    return run(target,[name,'--request-id',request,'--run',held.run,'--generation',held.generation,...(text===undefined?[]:['--text-file',file])])
  }
  const d=await app.hobkins.start({cwd:directory,engine:{kind:'pi',model:'openai/gpt-5.4',effort:'low'},text:'Initial durable'}), durable=`durable:${d.id}`
  assert.equal(await admitted.promise,d.run);let held=await turn(durable)
  assert.equal(held.run,d.run);assert.ok(['steer','follow-up','stop','force'].every(name=>held.actions.includes(name)))
  approve=false;assert.equal((await action(durable,'steer','refused',held,'Declined')).status,'cancelled');approve=true
  const note=await action(durable,'steer','durable-note',held,'Approved durable word')
  assert.equal(note.outcome,'queued');assert.deepEqual(await action(durable,'steer','durable-note',held,'Approved durable word'),note)
  assert.equal((await action(durable,'follow-up','durable-after',held,'Follow durable')).outcome,'queued')
  assert.equal(messages.length,2);assert.deepEqual(messages.map(({queue})=>queue),['steer','follow-up']);assert.match(messages[0]!.text,/Approved durable word$/)
  const original=runtime.active.get(d.run);const replacement={...original,controller:new AbortController()}
  onConfirm=()=>runtime.active.set(d.run,replacement)
  assert.equal((await action(durable,'follow-up','same-id-replacement',held,'Must not arrive')).status,'stale');onConfirm=undefined;runtime.active.set(d.run,original)
  assert.equal(messages.length,2)
  assert.equal((await action(durable,'stop','durable-stop',held)).outcome,'stopped');assert.equal(transports.get(d.run)!.signal.aborted,true)
  await app.hobkins.idle();await runtime.idle();await app.refresh();const stopped=await turn(durable)
  assert.deepEqual(stopped.actions,['continue']);admitted=deferred<any>()
  const continued=await action(durable,'continue','durable-continue',stopped);assert.equal(continued.outcome,'accepted');assert.equal(await admitted.promise,continued.run)
  held=await turn(durable);assert.notEqual(held.generation,stopped.generation)
  assert.equal((await action(durable,'force','durable-force',held)).outcome,'stopped');assert.deepEqual(forced,[continued.run]);await runtime.idle();await app.hobkins.idle()
  const makeJob=async(name:string)=>{
    admitted=deferred<any>();const brief=join(directory,`${name}.md`),report=join(directory,`${name}.report.md`);writeFileSync(brief,'Fixture')
    const work=startSessionJob({root:dataRoot,runner,model:'openai/gpt-5.4',effort:'low',tier:'fast'},{name,title:'Fixture job',cwd:directory,brief,report,wake:false})
    const runId=await admitted.promise;return {target:`job:${runId}`,runId,work}
  }
  const job=await makeJob('hobkin-test-1234');held=await turn(job.target)
  assert.ok(held.actions.includes('stop')&&held.actions.includes('force')&&!held.actions.includes('continue'))
  assert.equal((await action(job.target,'steer','job-note',held,'First job word')).outcome,'queued')
  assert.equal((await action(job.target,'follow-up','job-after',held,'After job word')).outcome,'queued')
  const pre=runtime.active.get(job.runId);onConfirm=()=>runtime.active.set(job.runId,{...pre,controller:new AbortController()})
  assert.notEqual((await action(job.target,'force','job-replaced',held)).outcome,'stopped');onConfirm=undefined;runtime.active.set(job.runId,pre)
  assert.equal(forced.length,1);assert.equal(transports.get(job.runId)!.signal.aborted,false)
  const force=await action(job.target,'force','job-force',held);assert.equal(force.outcome,'stopped');await job.work
  assert.deepEqual(await action(job.target,'force','job-force',held),force);assert.deepEqual(forced,[continued.run,job.runId])
  const job2=await makeJob('hobkin-test-1235');held=await turn(job2.target)
  assert.equal((await action(job2.target,'stop','job-stop',held)).outcome,'stopped');await job2.work
  assert.equal(messages.length,4);assert.equal(prompts.filter(p=>p.includes('Approved durable word')).length,1)
  for (const engine of ['claude','antigravity']) {
    admitted=deferred<any>();const created=await app.hobkins.start({cwd:directory,engine:{kind:engine},text:`Initial ${engine}`}), target=`durable:${created.id}`
    await admitted.promise;held=await turn(target);assert.ok(held.actions.includes('steer')&&held.actions.includes('follow-up'))
    assert.equal((await action(target,'steer',`${engine}-steer`,held,`${engine} steering`)).outcome,'queued')
    assert.equal((await action(target,'follow-up',`${engine}-follow`,held,`${engine} follow`)).outcome,'queued')
    if(engine==='antigravity') {
      const before: number=messages.length,old=runtime.active.get(created.run)
      delayAdmission={entered:deferred<void>(),release:deferred<void>()}
      const late=action(target,'steer','antigravity-late',held,'Do not dispatch after replacement')
      await delayAdmission.entered.promise;runtime.active.set(created.run,{...old,controller:new AbortController()});delayAdmission.release.resolve(undefined)
      assert.equal((await late).status,'stale');delayAdmission=undefined;runtime.active.set(created.run,old)
      assert.equal(messages.length,before);assert.ok([...runner.pendingNotes.values()].every((note:any)=>!note.text.includes('Do not dispatch')))
    }
    assert.equal((await action(target,'stop',`${engine}-stop`,held)).outcome,'stopped');await app.hobkins.idle();await runtime.idle()
  }
  assert.ok(prompts.some(p=>p.includes('Claude Code accepts both steering and follow-up only after the current response.')))
  assert.equal(messages.length,8)
  // A waiting external-engine destination was outside B15a. Use the real durable admission,
  // exact CLI send and seat confirmation, with an escaped checkout name and no native process.
  const externalFolder=join(directory,'checkout\u2028\u202e');mkdirSync(externalFolder)
  admitted=deferred<any>()
  const external=await app.hobkins.start({cwd:externalFolder,engine:{kind:'claude'},text:'Initial waiting fixture'})
  await admitted.promise;finishFixture!();await runtime.idle();await app.hobkins.idle();await app.refresh()
  const externalTarget=`durable:${external.id}`, file=join(directory,'waiting.txt')
  const send=(id:string,text:string)=>{writeFileSync(file,text);return run(externalTarget,['send','--request-id',id,'--text-file',file])}
  const before=firstRequests.length
  approve=false;assert.equal((await send('waiting-decline','Declined waiting text')).status,'cancelled');approve=true
  assert.equal(firstRequests.length,before)
  const originalSession=(await runtime.state()).hobkins[external.id].engineSession
  onConfirm=()=>{app.hobkins.records[external.id].engineSession='replacement-session'}
  assert.equal((await send('waiting-replacement','Must not resume replacement')).status,'stale');onConfirm=undefined
  app.hobkins.records[external.id].engineSession=originalSession
  assert.equal(firstRequests.length,before)
  admitted=deferred<any>()
  const waiting=await send('waiting-accept','Approved waiting text')
  assert.equal(waiting.status,'accepted');assert.equal(await admitted.promise,waiting.run)
  assert.equal(firstRequests.length,before+1);assert.equal(firstRequests.at(-1).resume,'fixture-claude-session')
  assert.match(firstRequests.at(-1).prompt,/Approved waiting text$/)
  assert.equal((await runtime.state()).runs[waiting.run].hobkin.noteId,waiting.messageId)
  assert.deepEqual(await send('waiting-accept','Approved waiting text'),waiting)
  assert.equal(firstRequests.length,before+1)
  const approval=prompts.filter(p=>p.includes('Approved waiting text'));assert.equal(approval.length,1)
  assert.ok(approval[0].includes('Native context: '));assert.ok(approval[0].includes('"engine":"claude"'))
  assert.ok(approval[0].includes('checkout\\u{2028}\\u{202e}'));assert.ok(!/[\u2028\u202e]/u.test(approval[0]))
  assert.ok(Buffer.byteLength(approval[0].split('Native context: ')[1].split('\n')[0])<=4000)
  finishFixture!();await runtime.idle();await app.hobkins.idle()
  // An empty named workspace has a native cancellation path but never a local steering inbox or Force.
  // The test completely disables worker ticking; the local fixture is only a persisted pairing and admission.
  app.tickPool=()=>{};app.hobkins.tick=async()=>{};app.hobkins.home=directory
  const pool=join(dataRoot,'runtime','pool');mkdirSync(pool,{recursive:true,mode:0o700})
  const machine={name:'fixture-worker',workerId:randomUUID(),pairedAt:new Date().toISOString(),token:'ab'.repeat(32),slots:1,link:{kind:'local',home:join(directory,'absent-worker')}}
  writeFileSync(join(pool,'machines.json'),JSON.stringify({[machine.name]:machine}),{mode:0o600})
  writeFileSync(join(pool,'contact.json'),JSON.stringify({[machine.name]:{reachable:true,facts:{capabilities:['workspace-chat-v1']}}}),{mode:0o600})
  const pairing=poolMachines(dataRoot)[machine.name].pairingId
  const remote=await app.hobkins.startWorkspaceOnCompute({cwd:directory,engine:{kind:'pi',model:'openai/gpt-5.4',effort:'low'},machine:{name:machine.name,workerId:machine.workerId,pairedAt:machine.pairedAt,pairingId:pairing},workspace:{name:'fixture-workspace',source:'empty',testing:false},text:'Fixture remote turn'})
  const remoteTarget=`durable:${remote.id}`, remoteTurn=await turn(remoteTarget)
  assert.deepEqual(remoteTurn.actions,['stop'])
  approve=false;assert.equal((await action(remoteTarget,'stop','remote-declined',remoteTurn)).status,'cancelled');approve=true
  assert.equal((await runtime.state()).runs[remote.run].poolChatStopping,undefined)
  const requested=await action(remoteTarget,'stop','remote-stop',remoteTurn)
  assert.equal(requested.outcome,'cancellation-requested');assert.deepEqual(await action(remoteTarget,'stop','remote-stop',remoteTurn),requested)
  assert.equal((await runtime.state()).runs[remote.run].poolChatStopping,true)
  assert.equal((await runtime.state()).runs[remote.run].status,'running','a cancellation request is not a worker completion')
  assert.equal(messages.length,8)
})
