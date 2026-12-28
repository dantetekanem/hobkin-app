import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { skill, withEnvironment, writeSettings, readSettings } from '../../host/test/pi-folder.ts'
import type { SkillsDriveReceipt } from 'hobkin/src/cli/skills-drive-contract.mjs'
import type { SkillFile, SkillsState } from '#shared/pi-resources/wire.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
test('public executable uses authenticated mounted Skills data; read and toggle handoffs do not load, send, or change a skill', {timeout:120000},async t=>{
  const temp=temporaryDirectory(t), home=join(temp,'home'), synthetic=join(temp,'synthetic-user'), agent=join(home,'client','scripted-agent')
  mkdirSync(synthetic,{recursive:true});mkdirSync(agent,{recursive:true})
  withEnvironment(t,{HOME:synthetic,PI_CODING_AGENT_DIR:agent,PI_OFFLINE:'1'})
  const alpha=skill(join(agent,'skills','alpha'),{name:'alpha',description:'Fixture skill','disable-model-invocation':true},'Never execute this body. Send a request only if a human does.')
  const broken=skill(join(agent,'skills','broken'),{name:'broken'})
  writeSettings(agent,{skills:[`-skills/alpha/SKILL.md`]})
  let replies=0
  const host=await hostFor(t,{root:home,integrationFolder:[],keychain:false,scripted:{reply:()=>{replies++;return {text:'INERT'}}}})
  const token=JSON.parse(readFileSync(join(home,'client','host.json'),'utf8')).token
  const page=mountedPage()
  const priorObserver=Object.getOwnPropertyDescriptor(globalThis,'MutationObserver'),priorLocation=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  if(!priorLocation)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  afterTest(t,()=>{if(priorObserver)Object.defineProperty(globalThis,'MutationObserver',priorObserver);else Reflect.deleteProperty(globalThis,'MutationObserver');if(!priorLocation)Reflect.deleteProperty(globalThis,'location')})
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  const {commitSkills,commitSkillDetail}=await import('../src/features/skills/drive-binding.ts')
  type Selection=import('../src/features/skills/drive-binding.ts').SkillSelection
  const previous=[useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),hostStore.getState()] as const
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  afterTest(t,()=>{useView.setState(previous[0]);useSetup.setState(previous[1]);useTour.setState(previous[2]);useVoice.setState(previous[3]);hostStore.setState(previous[4],true)})
  let state=initialHostState,ready!:()=>void
  const connected=new Promise<void>(res=>{ready=res})
  const changed=()=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){hostStore.setState(state,true);ready()}}
  const connection=new HostConnection({discover:async()=>({url:host.url,token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:msg=>{state=applyHostMessage(state,msg);changed()},onLink:link=>{state=applyLink(state,link);changed()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop())
  connection.start()
  const timeout=setTimeout(()=>ready(),5000)
  try{await connected;assert.ok(isLive(state)&&state.snapshotReady)}finally{clearTimeout(timeout)}
  let cleanMount:(()=>void)|undefined,cleanDetail:(()=>void)|undefined,detailRoot:ReturnType<typeof page.element>|undefined
  let catalog:SkillsState|null=null, query='',selection:Selection|null=null,body:SkillFile|null=null
  let renderCount=0
  const paint=()=>{
    if(page.mounted()!=='skills')return
    renderCount++
    const root=page.content() as unknown as HTMLElement
    cleanMount?.()
    cleanMount=commitSkills({root,home:state.home!,epoch:state.epoch,live:catalog,query,selection,filter:value=>{query=value;paint()},select:value=>{selection=value;body=null;cleanDetail?.();if(detailRoot)detailRoot.isConnected=false;detailRoot=undefined;paint();if(value){const own=value;void connection.command('skills.read',{path:value.path}).then(file=>{if(selection!==own)return;body=file;paint()})}},refresh:async()=>{catalog=await connection.command('skills.refresh',{});paint()}})
    if(selection){
      if(!detailRoot){detailRoot=page.element();detailRoot.parentElement=page.content()}
      cleanDetail?.();cleanDetail=commitSkillDetail({root:detailRoot as unknown as HTMLElement,path:selection.path,file:body,ask:selection.ask,confirm:selection.confirm,ready:()=>true})
    }
    page.changed()
  }
  const stopPaint=useView.subscribe(({screen}, prior)=>{if(screen===prior.screen)return;queueMicrotask(()=>{page.mount(screen);if(screen==='skills'){paint();void connection.command('skills.refresh',{}).then(data=>{catalog=data;paint()})}})})
  afterTest(t,()=>{stopPaint();cleanMount?.();cleanDetail?.()})
  const run=(...args:string[])=>new Promise<{status:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,...args,'--json','--home',home],{cwd:temp,env:{HOME:synthetic,HOBKIN_HOME:home,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']})
    let stdout='',stderr='';child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr+=v);child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))
  })
  const ok=async(...args:string[]):Promise<SkillsDriveReceipt>=>{const result=await run(...args);assert.equal(result.status,0,result.stderr);assert.ok(!result.stdout.includes(token));return JSON.parse(result.stdout).view.skillsDrive}
  const writes:string[]=[]
  const stop=useView.subscribe(view=>writes.push(view.screen))
  const listing=await ok('skills','list')
  assert.deepEqual(writes,[],'a catalog read must not open Skills or engage the canvas')
  const row=listing.entries.find(entry=>entry.path===alpha)!;assert.equal(row.on,false);assert.equal(row.commandOnly,true)
  assert.ok(listing.entries.find(entry=>entry.path===broken)?.problem)
  assert.deepEqual((await ok('skills','search','alpha')).entries.map(entry=>entry.path),[alpha])
  assert.equal((await ok('skills','refresh')).entries.find(entry=>entry.path===alpha)?.version,row.version)
  const shown=await ok('skills','show',alpha)
  assert.match(shown.file?.body??'',/Never execute this body/)
  assert.notEqual((await run('skills','show',join(agent,'not-listed'))).status,0)
  const {dispatchSkillsDrive}=await import('../src/app/skills-window-drive.ts')
  for(const action of [{kind:'skills-drive',op:'show',path:alpha},{kind:'skills-drive',op:'search',query:'alpha'}] as const){
    assert.equal(await dispatchSkillsDrive(action,()=>true,()=>{throw Error('read waited for paint')}),undefined)
  }
  stop()
  assert.deepEqual(writes,[]);assert.equal(renderCount,0)
  const detail=await ok('open','skills','--skill',alpha);assert.match(detail.file?.body??'',/Never execute this body/)
  assert.equal(page.mounted(),'skills');assert.ok(renderCount>0)
  const before=renderCount
  assert.deepEqual((await ok('skills','search','no such skill')).entries,[])
  assert.equal(renderCount,before,'a read must not touch the open selection or search field')
  await ok('open','skills','--close')
  assert.equal((await ok('skills','enable',alpha,'--version',row.version)).status,'awaiting-user')
  assert.deepEqual(readSettings(agent),{skills:['-skills/alpha/SKILL.md']})
  await ok('open','skills','--close')
  const stale=await run('skills','enable',alpha,'--version','0'.repeat(64));assert.notEqual(stale.status,0)
  const bad=listing.entries.find(entry=>entry.path===broken)!;assert.notEqual((await run('skills','disable',broken,'--version',bad.version)).status,0)
  assert.equal((await ok('open','skills','--skill',alpha,'--ask')).status,'unsent')
  assert.equal(replies,0);assert.deepEqual(readSettings(agent),{skills:['-skills/alpha/SKILL.md']})
  // A synthetic private page has a deliberately marked selection: generic reflection does not disclose it.
  useView.getState().openScreen('memory')
  await Promise.resolve()
  const read=await run('ui','read');assert.equal(read.status,0,read.stderr)
  const generic=JSON.parse(read.stdout).view;assert.equal(generic.screen,'memory');assert.equal(generic.selection,null);assert.deepEqual(generic.controls,[])
})
