import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {DEV_UI_ORIGIN} from '../../host/src/access.ts'
import {afterTest,hostFor,temporaryDirectory} from '../../host/test/support.ts'
import {HostConnection,type SocketLike} from '../src/lib/host/connection.ts'
import {applyHostMessage,applyLink,initialHostState,isLive} from '../src/lib/host/state.ts'
import {fileDecision} from 'hobkin/src/cli/decisions.mjs'
import {proposeProject} from 'hobkin/src/cli/work/store.mjs'
import {initialize} from 'hobkin/src/cli/config.mjs'
import {mountedPage} from './mounted-page-fixture.ts'

const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))

test('actual public Actions commands bind duplicate filed cards, attach native unsent context and read an eligible preview', {timeout:30000},async t=>{
  const directory=temporaryDirectory(t),root=join(directory,'home')
  initialize(root,{cwd:directory})
  const choices=[{value:'later',label:'Later'},{value:'yes',label:'Yes'}]
  const one=fileDecision(root,{from:'fixture',question:'Same fixture?',choices,answerTo:{kind:'deploy',slug:'rpsleague'}})
  const two=fileDecision(root,{from:'fixture',question:'Same fixture?',choices,answerTo:{kind:'routine',id:'fixture'}})
  proposeProject(root,{name:'Fixture Project',path:directory,level:'important',summary:'Inert fixture',first:[]})
  let modelCalls=0
  const host=await hostFor(t,{root,keychain:false,integrationFolder:[],scripted:{reply:()=>{modelCalls++;return {text:'Fixture only'}}}})
  const address=JSON.parse(readFileSync(join(root,'client','host.json'),'utf8'))
  const page=mountedPage()
  for(const [key,value] of Object.entries({location:{search:''},MutationObserver:page.Observer,CSS:{escape:(value:string)=>value}})){
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    afterTest(t,()=>{if(old)Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key)})
  }
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  const {useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  const {remembered}=await import('../src/app/location.ts')
  const {useActionItems}=await import('../src/features/actions/store.ts')
  const {useReportReply}=await import('../src/features/reports/reply.ts')
  const {discussItem}=await import('../src/features/actions/discuss.ts')
  const {bindActionScreen,bindActionCard,bindLocalTest}=await import('../src/features/actions/drive-binding.ts')
  const oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=>{if(oldDocument)Object.defineProperty(globalThis,'document',oldDocument);else Reflect.deleteProperty(globalThis,'document')})
  const saved=[hostStore.getState(),useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),remembered.getState(),useActionItems.getState(),useReportReply.getState()] as const
  afterTest(t,()=>{hostStore.setState(saved[0],true);useView.setState(saved[1],true);useSetup.setState(saved[2],true);useTour.setState(saved[3],true);useVoice.setState(saved[4],true);remembered.setState(saved[5],true);useActionItems.setState(saved[6],true);useReportReply.setState(saved[7],true)})
  useView.setState({screen:'actions',spotlight:false,veil:null,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  let state=initialHostState,ready!:()=>void
  const live=new Promise<void>(resolve=>ready=resolve)
  const apply=()=>{hostStore.setState(state,true);if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'&&useActionItems.getState().rows.some(r=>r.id===one.id))ready()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:address.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:message=>{state=applyHostMessage(state,message);apply()},onLink:link=>{state=applyLink(state,link);apply()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop()); connection.start();await live
  const rows=useActionItems.getState().rows
  assert.ok(rows.some(r=>r.id===two.id))
  const run=(...args:string[])=>new Promise<{code:number;out:string;err:string}>(resolve=>execFile(process.execPath,[cli,...args,'--home',root],{cwd:directory,timeout:8000,env:{HOME:directory,HOBKIN_HOME:root,HOBKIN_TURN:'',PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err})))
  const select=(id:string)=>{
    page.mount('actions',id);remembered.setState({action:id})
    const screen=page.element(),card=page.element();page.content().selectors.set('[data-action-drive-root]',screen)
    screen.selectors.set(`[data-action-drive-card="${id}"]`,card)
    bindActionScreen(screen as unknown as Element,rows)
    bindActionCard(card as unknown as Element,{row:rows.find(r=>r.id===id)!,discuss:()=>discussItem(rows.find(r=>r.id===id)!)})
    return card
  }
  const card=select(one.id)
  const list=await run('actions','list','--json');assert.equal(list.code,0,list.err)
  const named=JSON.parse(list.out).rows.filter((r:{id:string})=>[one.id,two.id].includes(r.id));assert.equal(named.length,2);assert.notEqual(named[0].ref,named[1].ref);assert.ok(JSON.parse(list.out).rows.some((r:{id:string;source:string})=>r.id==='waiting:asks:fixture-project:'&&r.source==='proposal'),list.out)
  const generated=await run('actions','show','waiting:asks:fixture-project:','--json');assert.equal(generated.code,0,generated.err)
  assert.notEqual((await run('actions','answer',one.id,'yes','--ref','0'.repeat(64))).code,0)
  const exact=named.find((r:{id:string})=>r.id===one.id)
  assert.notEqual((await run('actions','dismiss',one.id,'--ref',exact.ref)).code,0)
  const opened=await run('open','actions','--item',one.id,'--json');assert.equal(opened.code,0,opened.err)
  assert.equal(JSON.parse(opened.out).view.actionItems.rows[0].id,one.id)
  const detail=Object.assign(page.element(),{open:true}),summary=page.element()
  detail.selectors.set('summary',summary);card.selectors.set('[data-action-local-test]',detail)
  bindLocalTest(detail as unknown as Element,{generation:1,loading:false,info:{repo:directory,head:'a'.repeat(40),candidate:'b'.repeat(40),dirty:true,guides:[null,null]},labels:['Prepare, start and stop locally','Browser walkthrough'],refresh(){throw Error('Unexpected refresh')}})
  const preview=await run('actions','local-test',one.id,'--json');assert.equal(preview.code,0,preview.err)
  assert.equal(JSON.parse(preview.out).view.actionItems.preview.status,'ready')
  const discuss=await run('actions','discuss',one.id,'--json');assert.equal(discuss.code,0,discuss.err)
  assert.equal(useReportReply.getState().report?.id,one.id);assert.equal(useReportReply.getState().report?.kind,'item')
  assert.ok(useReportReply.getState().report?.body?.includes('Talking about it answers nothing'))
  assert.notEqual((await run('actions','local-test',two.id)).code,0)
  page.overlayStack('dialog');assert.notEqual((await run('actions','discuss',one.id)).code,0)
  assert.equal(modelCalls,0);assert.ok(useActionItems.getState().rows.some(r=>r.id===one.id))
})
