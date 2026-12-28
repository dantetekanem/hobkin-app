import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { StopControlTarget } from '#shared/protocol/snapshot.ts'

const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))

test('real CLI handoff observes only the exact mounted current-turn composer and leaves queue, draft and attachments untouched', {timeout:120000}, async t=>{
  const home=temporaryDirectory(t);let dispatches=0, clicks=0
  const host=await hostFor(t,{root:home,keychain:false,integrationFolder:[],scripted:{reply:()=>{dispatches++;return {text:'unexpected'}}}})
  const client=await Client.connect(host);afterTest(t,()=>client.close());await client.live()
  const page=mountedPage(), observer=Object.getOwnPropertyDescriptor(globalThis,'MutationObserver'), location=Object.getOwnPropertyDescriptor(globalThis,'location')
  if(!location)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {useView}=await import('../src/app/view-store.ts'),{useSetup}=await import('../src/features/onboarding/store.ts'),{useTour}=await import('../src/features/tour/store.ts'),{useVoice}=await import('../src/features/voice/store.ts')
  const {hostStore}=await import('../src/lib/host/client.ts'),{useChat}=await import('../src/features/chat/chat-store.ts'),{emptyDraft}=await import('../src/features/chat/draft.ts'),{closedSlash}=await import('../src/features/chat/slash.ts')
  const {useAgentPrompt}=await import('../src/features/chat/prompt-target.ts'),{changeAgentDraft,agentDraftOf}=await import('../src/features/work/use-agent-draft.ts'),{useAgentImages}=await import('../src/features/work/agent-images.ts')
  const targets=[{target:'main:main',run:'main-run',generation:'generation-main',kind:'main'},{target:'durable:abcdef01',run:'hobkin:abcdef01:2',generation:'generation-durable',kind:'run'},{target:'job:fixture-job',run:'fixture-job',generation:'generation-job',kind:'run'}] as const
  const old=[useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),hostStore.getState(),useChat.getState(),useAgentPrompt.getState(),useAgentImages.getState()] as const
  const attachment={id:'local:1',mimeType:'image/png',name:'private attachment',preview:'blob:fixture',handle:'fixture-handle'}
  useView.setState({screen:'home',veil:null,spotlight:false,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false});useAgentPrompt.setState({agent:null})
  useChat.setState({draft:{...emptyDraft,text:'private main draft',attachments:[attachment]},slash:closedSlash,problem:null})
  changeAgentDraft('hobkin:abcdef01','private durable draft');changeAgentDraft('fixture-job','private job draft')
  afterTest(t,()=>{useView.setState(old[0]);useSetup.setState(old[1]);useTour.setState(old[2]);useVoice.setState(old[3]);hostStore.setState(old[4],true);useChat.setState(old[5],true);useAgentPrompt.setState(old[6],true);useAgentImages.setState(old[7],true);changeAgentDraft('hobkin:abcdef01','');changeAgentDraft('fixture-job','');if(observer)Object.defineProperty(globalThis,'MutationObserver',observer);else Reflect.deleteProperty(globalThis,'MutationObserver');if(!location)Reflect.deleteProperty(globalThis,'location')})
  const mounted=targets.map((target,i)=>{
    const input=page.mark(`input-${i}`,'textbox',{'data-chat-draft-target':target.target,'data-chat-draft-writable':'true'})
    const form=page.element(), button=page.element({chatStopControl:'true',chatInterruptControl:'true'}), queue=page.mark(`queue-${i}`,'list',{'data-chat-queue-target':target.target})
    const entries=['entry-1','entry-2'].map(id=>Object.assign(page.element({chatQueuedEntry:id}),{textContent:'private same words'}))
    queue.querySelectorAll=selector=>selector==='[data-chat-queued-entry]'?entries:[]
    Object.assign(button,{click:()=>{clicks++}});form.selectors.set('[data-chat-stop-control="true"]',button);form.selectors.set('[data-chat-interrupt-control="true"]',button)
    input.closest=selector=>selector==='form'?form:null
    return {input,queue,entries,button}
  })
  let state=initialHostState,ready!:()=>void;const live=new Promise<void>(resolve=>{ready=resolve})
  const check=()=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')ready()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:m=>{state=applyHostMessage(state,m);check()},onLink:l=>{state=applyLink(state,l);check()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop());connection.start();await live
  const controlRows:StopControlTarget[]=targets.map(row=>({kind:row.kind,runId:row.run,generation:row.generation,parentId:null,rootId:row.run,label:'fixture',canStop:true,canForce:true}))
  const durable={id:'abcdef01',title:'Fixture',state:'working',run:targets[1].run,engine:{kind:'tier',tier:'fast'},createdAt:'2026-01-01T00:00:00.000Z',cwd:home} as unknown as HobkinSummary
  hostStore.setState({...state,snapshot:{...state.snapshot,hobkins:[durable],runs:[{id:'fixture-job',title:'Fixture job',kind:'background',state:'running',scheduleId:'session.fixture'}],stopControls:{home:state.home!,epoch:'fixture-controls',targets:controlRows}}},true)
  async function invoke(...args:string[]){const child=spawn(process.execPath,[cli,'chat',...args,'--json','--home',home],{cwd:home,env:{HOME:home,HOBKIN_HOME:home,HOBKIN_TURN:'',PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']});const out:Buffer[]=[],err:Buffer[]=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',b=>err.push(b));const [status]=await once(child,'close');return {status,out:Buffer.concat(out).toString(),err:Buffer.concat(err).toString()}}
  for (const row of targets) {
    for (const [op,handoff] of [['take-back','take-back-in-composer'],['interrupt-send','interrupt-in-composer'],['stop-handoff','stop-in-composer']]) {
      const result=await invoke(op!,'--to',row.target,'--run',row.run,'--generation',row.generation)
      assert.equal(result.status,0,result.err);assert.equal(JSON.parse(result.out).view.chat.handoff,handoff);assert.equal(JSON.parse(result.out).view.chat.noEffect,true);assert.doesNotMatch(result.out,/private (main|durable|job|same|attachment)/)
    }
    const stale=await invoke('take-back','--to',row.target,'--run',row.run,'--generation','old-generation');assert.notEqual(stale.status,0)
  }
  mounted[1]!.entries.forEach(entry=>{entry.isConnected=false});page.changed()
  assert.notEqual((await invoke('take-back','--to',targets[1].target,'--run',targets[1].run,'--generation',targets[1].generation)).status,0)
  mounted[2]!.button.attrs.set('data-chat-interrupt-control','false');mounted[2]!.button.disabled=true;page.changed()
  assert.notEqual((await invoke('interrupt-send','--to',targets[2].target,'--run',targets[2].run,'--generation',targets[2].generation)).status,0)
  assert.equal(clicks,0);assert.equal(dispatches,0);assert.equal(useChat.getState().draft.text,'private main draft');assert.deepEqual(useChat.getState().draft.attachments,[attachment]);assert.equal(agentDraftOf('hobkin:abcdef01'),'private durable draft');assert.equal(agentDraftOf('fixture-job'),'private job draft')
})
