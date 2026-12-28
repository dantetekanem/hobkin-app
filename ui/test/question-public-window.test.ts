import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountQuestionDrive } from '../src/features/questions/drive.ts'
import { fileDecision } from 'hobkin/src/cli/decisions.mjs'
import { mountedPage } from './mounted-page-fixture.ts'
import type { QuestionWindowReceipt } from 'hobkin/src/cli/question-window-contract.mjs'
import type { StepReply } from '#shared/protocol/question.ts'

const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))

test('public question operations route to the exact announced question and mounted peek; no terminal event manufactured', {timeout:120000}, async t=>{
  const directory=temporaryDirectory(t), root=join(directory,'home')
  // The question is still open at the end, so it waits longer than all the CLI runs below take on a busy Mac.
  const host=await hostFor(t,{root,keychain:false,integrationFolder:[],questionWaitMs:120000,scripted:{reply:()=>({text:'Fixture only'})}})
  const address=JSON.parse(readFileSync(join(root,'client','host.json'),'utf8'))
  const page=mountedPage()
  for (const [key,value] of Object.entries({location:{search:''}, MutationObserver:page.Observer})) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    afterTest(t,()=>{if(old)Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key)})
  }
  const { createMountedUiDrive }=await import('../src/app/ui-drive-window.ts')
  const { hostStore }=await import('../src/lib/host/client.ts')
  const { useView }=await import('../src/app/view-store.ts')
  const { useSetup }=await import('../src/features/onboarding/store.ts')
  const { useTour }=await import('../src/features/tour/store.ts')
  const { useVoice }=await import('../src/features/voice/store.ts')
  const oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=>{if(oldDocument)Object.defineProperty(globalThis,'document',oldDocument);else Reflect.deleteProperty(globalThis,'document')})
  const saved=[hostStore.getState(),useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState()] as const
  afterTest(t,()=>{hostStore.setState(saved[0],true);useView.setState(saved[1]);useSetup.setState(saved[2]);useTour.setState(saved[3]);useVoice.setState(saved[4])})
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  let state=initialHostState
  let socket:WebSocket
  let ready!:()=>void, asked!:()=>void
  const live=new Promise<void>(resolve=>ready=resolve), question=new Promise<void>(resolve=>asked=resolve)
  const apply=()=>{hostStore.setState(state,true);if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')ready();if(state.question)asked()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:address.token}),createSocket:url=>(socket=new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[])) as unknown as SocketLike,onMessage:message=>{state=applyHostMessage(state,message);apply()},onLink:link=>{state=applyLink(state,link);apply()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop())
  connection.start();await live
  socket!.send(JSON.stringify({type:'presence',focused:true,typing:false}))
  const card=fileDecision(root,{from:'Fixture',question:'Choose a fixture option',choices:[{value:'a',label:'A'},{value:'b',label:'B'}],answerTo:{kind:'outside'}})
  await question
  const pending=state.question!
  assert.ok(pending.revision)
  assert.equal(pending.id,card.id)
  const revision=pending.revision!
  const peek=page.mark('fixture-peek','button',{'data-ui-question-peek':revision})
  let applied=0
  let opened=false
  let handoffs=0
  // Only the render binding is scripted. Neither native gesture proof nor a terminal receipt is simulated.
  const steps=[{question:pending.question,choices:pending.choices,other:pending.other}]
  const given:(StepReply|null)[]=[null]
  const stop=mountQuestionDrive({revision,current:()=>state.question,apply:action=>{
    applied++
    let observed:QuestionWindowReceipt['state']=opened?'open':'waiting'
    if(action.op==='open'){
      peek.isConnected=false
      const [sheet]=page.overlayStack('question')
      page.manualState(sheet!,'role','dialog')
      page.manualState(sheet!,'data-ui-question-sheet',revision)
      opened=true; observed='open'
    } else if(action.op==='answer'&&opened) given[0]=action.answers[0]!
    else if(action.op==='submit'&&opened&&given[0]){handoffs++;observed='human-submit'}
    else if(action.op==='defer'&&opened){handoffs++;observed='human-later'}
    else if(action.op!=='current')return null
    return {op:action.op,id:pending.id,revision,from:pending.from,state:observed,at:0,steps,given:[...given]}
  }})
  afterTest(t,stop)
  const run=(...args:string[])=>new Promise<{code:number;out:string;err:string}>(resolve=>execFile(process.execPath,[cli,...args,'--home',root],{cwd:directory,timeout:8000,env:{HOME:directory,HOBKIN_HOME:root,HOBKIN_TURN:'',PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err})))
  const current=await run('questions','current','--json')
  assert.equal(current.code,0,current.err)
  assert.equal(JSON.parse(current.out).view.question.revision,revision)
  assert.equal(JSON.parse(current.out).view.question.state,'waiting')
  assert.equal(applied,1)
  assert.notEqual((await run('questions','defer',pending.id,'--revision','stale')).code,0)
  assert.equal(applied,1)
  assert.notEqual((await run('questions','receipt',pending.id,'--revision',revision)).code,0)
  assert.notEqual((await run('reminders','done',pending.id)).code,0)
  page.overlayStack('dialog')
  assert.notEqual((await run('questions','current')).code,0)
  assert.equal(applied,1)
  page.overlayStack()
  const openedResult=await run('questions','open',pending.id,'--json')
  assert.equal(openedResult.code,0,openedResult.err)
  assert.equal(JSON.parse(openedResult.out).view.question.state,'open')
  const answer=await run('questions','answer',pending.id,'--revision',revision,'--value','b','--json')
  assert.equal(answer.code,0,answer.err)
  assert.deepEqual(JSON.parse(answer.out).view.question.given,[{value:'b'}])
  for(const [op,status] of [['submit','human-submit'],['defer','human-later']] as const){
    const handoff=await run('questions',op,pending.id,'--revision',revision,'--json')
    assert.equal(handoff.code,0,handoff.err)
    assert.equal(JSON.parse(handoff.out).view.question.state,status)
  }
  assert.equal(handoffs,2)
  assert.equal(state.question?.revision,revision,'nothing was voted or deferred by CLI handoff')
  assert.notEqual((await run('questions','receipt',pending.id,'--revision',revision)).code,0)
})
