import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { hobkinHandlers } from '../src/hobkins.ts'
import { runCommand } from '../src/commands.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'
import type { UiDriveRequest } from '#shared/protocol/ui-drive.ts'
import type { CommandArgs } from '#shared/commands/registry.ts'
const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))

test('AR-02 real CLI prepares a completed planning turn; only independent scripted window approval starts it', { timeout: 30_000 }, async t=>{
  const home=temporaryDirectory(t), root=join(home,'state'), cwd=join(home,'project'), linked=join(home,'linked')
  mkdirSync(root); mkdirSync(cwd)
  execFileSync('git',['-C',cwd,'init','-q']);execFileSync('git',['-C',cwd,'-c','user.name=Fixture','-c','user.email=fixture@local.invalid','commit','--allow-empty','-qm','base'])
  execFileSync('git',['-C',cwd,'worktree','add','-q','-b','fixture-linked',linked]);mkdirSync(join(root,'work'))
  writeFileSync(join(root,'work','projects.jsonl'),JSON.stringify({slug:'project',name:'Twin',level:'important',state:'chosen',path:cwd})+'\n'+JSON.stringify({slug:'linked',name:'Twin',level:'important',state:'chosen',path:linked})+'\n')
  const host=await hostFor(t,{root,keychain:false,integrationFolder:[],scripted:{reply:()=>{throw Error('unexpected model')}}})
  const observer=await Client.connect(host);afterTest(t,()=>observer.close());await observer.live()
  const id='abcdef01', run=`hobkin:${id}:2`, target=`durable:${id}`, task='Measure the fixture accurately.\n'
  let waiting=true, approved:CommandArgs<'hobkin.startExperiment'>|null=null
  const effects:unknown[][]=[]
  const fakeRuntime={read:async()=>({hobkin:{id,cwd:home,state:waiting?'waiting':'working',run:waiting?null:`hobkin:${id}:3`,turns:2,mode:'autoresearch',engine:{kind:'tier',tier:'high'}},turns:[{n:2,run,from:{kind:'user'},status:'completed',reply:'Ready to compare.'}]}),continueInProject:async (...args:unknown[])=>{effects.push(args);waiting=false;return {id,run:`hobkin:${id}:3`}}}
  const handlers=hobkinHandlers({ app:()=>({hobkins:fakeRuntime as never}),data:()=>root,home,claudeMissing:async()=>null,modelProblem:()=>null,autoresearchMissing:async()=>null})
  const hooks={from:'window' as const,before:async()=>{throw Error('private')},after(){throw Error('private')}}
  const invokeAt=(selectedHome:string,...flags:string[])=>new Promise<{code:number|null,out:string,err:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'autoresearch','start',id,'--from-run',run,'--project','project','--goal-file','-','--json','--home',selectedHome,...flags],{cwd:home,env:{HOME:home,HOBKIN_HOME:selectedHome,PATH:process.env.PATH??''},stdio:['pipe','pipe','pipe']})
    const out:Buffer[]=[],err:Buffer[]=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',b=>err.push(b));child.on('error',reject);child.on('close',code=>resolve({code,out:Buffer.concat(out).toString(),err:Buffer.concat(err).toString()}));child.stdin.end(task)
  })
  const invoke=(...flags:string[])=>invokeAt(root,...flags)
  const foreign=join(home,'foreign');mkdirSync(join(foreign,'client'),{recursive:true});copyFileSync(join(root,'client','host.json'),join(foreign,'client','host.json'))
  assert.notEqual((await invokeAt(foreign,'--worktree',linked)).code,0)
  assert.notEqual((await invoke()).code,0)
  assert.equal(effects.length,0)
  const socket=new WebSocket(`${host.url}/?token=${host.token}&ui=1`,{origin:DEV_UI_ORIGIN});afterTest(t,()=>socket.close());await once(socket,'open')
  const common={revision:3,visible:true,focus:null,overlay:null,selection:null}
  const respond=(message:UiDriveRequest,view:object|null)=>socket.send(JSON.stringify({type:'ui-receipt',id:message.id,...(view?{ok:true,view}:{ok:false,error:{code:'unavailable',message:'No exact native control'}})}))
  socket.on('message',bytes=>{void(async()=>{
    const message=JSON.parse(String(bytes)) as UiDriveRequest;if(message.type!=='ui-request')return
    const action=message.action
    if(action.kind==='shell'){assert.equal(action.op,'open-target');respond(message,{...common,screen:'agent',selection:target,selectedEntity:{kind:'agent',id:target}});return}
    if(action.kind!=='chat-window'||action.op!=='experiment-handoff')return respond(message,null)
    const input={id,fromRun:action.fromRun,project:action.project,task:action.task,...(action.worktree?{worktree:action.worktree}:{})}
    const prepared=await runCommand(handlers,'hobkin.prepareExperiment',input,hooks)
    if(!prepared.ok)return respond(message,null)
    const result=prepared.value as {cwd:string;revision:string;pin:string;worktree?:string};approved={...input,checkoutPin:result.pin}
    respond(message,{...common,screen:'chat',chat:{op:action.op,target,state:{hasText:false,writable:true,editor:false,slashVisible:false,images:[],quotes:[],kept:[],context:null,problemPresent:false},commands:null,handoff:'start-in-window',chosen:null,transcript:null,noEffect:true,experiment:{fromRun:run,project:action.project,cwd:result.cwd,revision:result.revision}}})
  })().catch(()=>socket.close())})
  assert.notEqual((await invoke('--worktree',join(home,'missing'))).code,0)
  assert.equal(effects.length,0)
  const prepared=await invoke('--worktree',linked)
  assert.equal(prepared.code,0,prepared.err);assert.equal(JSON.parse(prepared.out).view.chat.experiment.cwd,linked);assert.equal(JSON.parse(prepared.out).view.chat.noEffect,true)
  assert.equal(effects.length,0);assert.ok(approved)
  assert.equal((await runCommand(handlers,'hobkin.startExperiment',approved)).ok,false)
  // Only this independent fake-human event calls the existing native command.
  const started=await runCommand(handlers,'hobkin.startExperiment',approved,hooks)
  assert.deepEqual(started,{ok:true,value:{id,run:`hobkin:${id}:3`,cwd:linked}})
  assert.equal(effects.length,1)
  assert.notEqual((await invoke('--worktree',linked)).code,0)
  assert.equal((await runCommand(handlers,'hobkin.startExperiment',approved,hooks)).ok,false)
  assert.equal(effects.length,1)
})
