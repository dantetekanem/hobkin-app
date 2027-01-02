import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WebSocket } from 'ws'
import { UiDrive } from '../../host/src/ui-drive.ts'
import { uiDriveHttp } from '../../host/src/ui-drive-http.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { bindSetupControls, cleanSetupInput, mountedWelcome, openSetupControls } from '../src/app/setup-controls-window.ts'
import { tellOn, startTale, type Facts, type Tale } from '../src/features/onboarding/story.ts'
import { isSetupControlsAction, parseSetupControlsArgs, matchesSetupControlsView, type SetupControlsReceipt } from 'hobkin/src/cli/setup-controls-contract.mjs'

test('setup grammar requests exact current step, never carries private text in receipts', () => {
  const parsed = parseSetupControlsArgs(['answer','name','A Synthetic Name','--json'])!
  assert.equal(isSetupControlsAction(parsed.action),true)
  const view = {screen:'setup',revision:1,visible:true,focus:null,overlay:'setup',selection:null,overlayStack:['setup'],setupControls:{op:'answer',step:'name-hi',line:0,effect:'saved'}}
  assert.equal(matchesSetupControlsView(parsed.action,view),true)
  assert.equal(matchesSetupControlsView(parsed.action,{...view,setupControls:{...view.setupControls,answer:'A Synthetic Name'}}),false)
  assert.equal(parseSetupControlsArgs(['needs']),undefined)
  assert.throws(() => parseSetupControlsArgs(['next','writing','--line','0']))
  assert.throws(() => parseSetupControlsArgs(['next','hello']))
  assert.throws(() => parseSetupControlsArgs(['answer','q1','Private follow-up']))
  assert.throws(() => parseSetupControlsArgs(['answer','q1','--question','projects-folder','/fixture']))
  assert.equal(parseSetupControlsArgs(['answer','q1','--question','business','Private follow-up'])?.action.kind,'setup-controls-window')
})

test('native input guard declines private dirty, disabled and duplicate fields',()=>{
  const field=(value:string,disabled=false)=>({value,disabled})
  const root=(...fields:ReturnType<typeof field>[])=>({querySelectorAll:()=>fields}) as unknown as HTMLElement
  assert.equal(cleanSetupInput(root(field('A Private Name')),'A Private Name'),true)
  assert.equal(cleanSetupInput(root(field('Different human draft')),'A Private Name'),false)
  assert.equal(cleanSetupInput(root(field('A Private Name',true)),'A Private Name'),false)
  assert.equal(cleanSetupInput(root(field('A Private Name'),field('')),'A Private Name'),false)
})

test('a hidden welcome must have one laid-out dialog and a live owner at the first line; it cannot drive setup', async () => {
  const root = { isConnected: true, getAttribute: (name: string) => name === 'data-setup-step' ? 'hello' : '0' } as unknown as HTMLElement
  const page = { querySelectorAll: () => [root] } as unknown as Document
  let step: 'hello' | 'connect' = 'hello', reads = 0
  const mounted = () => mountedWelcome(page, () => true, () => true)
  assert.equal(mounted(), false)
  const unbind = bindSetupControls(root, (action, current) => {
    assert.deepEqual(action, { kind: 'setup-controls-window', op: 'status' })
    reads++
    return () => current() ? { op: 'status', step, line: 0, effect: 'opening' } : undefined
  })
  assert.equal(mountedWelcome(page, () => false, () => true), false)
  assert.equal(mountedWelcome(page, () => true, () => false), false)
  assert.equal(mountedWelcome({ querySelectorAll: () => [root, root] } as unknown as Document, () => true, () => true), false)
  assert.equal(reads, 0)
  const drive = createUiDrive({
    observe: () => ({ screen: 'home', owner: null, visible: false, overlay: 'setup', focus: null, selection: null, controls: [] }),
    currentScreen: () => 'home', navigate: () => assert.fail('no navigation'), subscribeView: () => () => {}, wait: async () => {},
    setupControls: () => assert.fail('no control'), mountedWelcome: mounted,
  })
  const inspect = () => drive.run({ kind: 'setup-controls-window', op: 'status' }, undefined, () => true)
  const opening = await inspect()
  assert.ok(!opening.ok && opening.error.code === 'setup-mounted-hidden')
  const denied = await drive.run({ kind: 'setup-controls-window', op: 'open' }, undefined, () => true)
  assert.ok(!denied.ok && denied.error.code === 'unavailable')
  assert.equal(reads, 1)
  step = 'connect'
  const later = await inspect()
  assert.ok(!later.ok && later.error.code === 'unavailable')
  unbind()
  assert.equal(mounted(), false)
  drive.dispose()
})

// The stock story reducer and the real public mounted adapter are joined by a narrow, inert
// owner fixture. There are no providers, launchers, Work commands or browser in this process.
const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
test('real CLI resumes and navigates the exact mounted setup question without sending or starting Work', {timeout:120000}, async t=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'setup-controls-window-')))
  let tale:Tale=startTale(), covered=false, duplicated=false, dirty=false, replaced=false, changes=0, clock=0
  const facts:Facts={pi:null,connected:[],claude:false,smart:false,asked:null}
  const initialAnswers={replies:{},name:'PRIVATE-FIXTURE-NAME'}
  const mark=()=>({isConnected:true,getAttribute:(name:string)=>name==='data-setup-step'?tale.at:name==='data-setup-line'?String(tale.line):null}) as unknown as HTMLElement
  let root=mark()
  const page={querySelectorAll:()=>duplicated?[root,mark()]:[root]} as unknown as Document
  const bind=()=>bindSetupControls(root,(action,current)=>{
    if(!current()||dirty)return
    const before=tale
    const report=(effect:SetupControlsReceipt['effect']):SetupControlsReceipt=>({op:action.op,step:tale.at,line:tale.line,effect})
    if(action.op==='status'||action.op==='open')return ()=>report('inspected')
    if(action.op==='next'||action.op==='back'){
      tale=tellOn(tale,action.op==='next'?'on':'back',initialAnswers,facts);changes++
      return ()=>{if(replaced){root=mark();replaced=false;bind();return undefined}return current()&&before!==tale?report('navigated'):undefined}
    }
    return undefined
  })
  bind()
  const observed=():UiDriveObservation=>({screen:'home',owner:null,visible:true,overlay:'setup',overlayStack:covered?['setup','dialog']:['setup'],focus:null,selection:null,controls:[]})
  const drive=createUiDrive({observe:observed,currentScreen:()=> 'home',navigate:()=>assert.fail('No work or navigation from setup'),subscribeView:()=>()=>{},now:()=>clock,wait:async()=>{clock+=1000},setupControls:(action,before,current)=>openSetupControls(action,before,page,()=>true,current)})
  const host=new UiDrive({root:home,captureEpoch:()=> 'fixture'})
  const token='setup-fixture-token'
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{
    const req=JSON.parse(text)
    void drive.run(req.action).then(result=>{const receipt={type:'ui-receipt',id:req.id,...result};host.receipt(socket,receipt,JSON.stringify(receipt))})
  }}) as unknown as WebSocket
  host.open(socket,'/?ui=1');host.pinHome()
  const handler=uiDriveHttp(token,host)
  const server=createServer((req,res)=>{if(!handler(req,res))res.writeHead(404).end()})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>{drive.dispose();host.close();server.close();rmSync(home,{recursive:true,force:true})})
  mkdirSync(join(home,'client'));writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as {port:number}).port,token}))
  const run=(...words:string[])=>new Promise<{code:number;text:string;error:string}>(resolve=>execFile(process.execPath,[cli,...words,'--home',home,'--json'],{cwd:home,timeout:5000,env:{HOME:home,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,text,err)=>resolve({code:error?1:0,text,error:err})))
  const get=async(...words:string[])=>{const result=await run(...words);assert.equal(result.code,0,result.error);assert.doesNotMatch(result.text,/PRIVATE-FIXTURE-NAME/);return JSON.parse(result.text).view.setupControls}
  assert.deepEqual(await get('open','setup'),{op:'open',step:'hello',line:0,effect:'inspected'})
  assert.deepEqual(await get('setup','next','hello','--line','0'),{op:'next',step:'sound',line:0,effect:'navigated'})
  assert.notEqual((await run('setup','next','hello','--line','0')).code,0)
  assert.deepEqual(await get('open','setup','--step','sound'),{op:'open',step:'sound',line:0,effect:'inspected'})
  assert.deepEqual(await get('setup','back','sound','--line','0'),{op:'back',step:'hello',line:0,effect:'navigated'})
  dirty=true;assert.notEqual((await run('setup','next','hello','--line','0')).code,0);dirty=false
  covered=true;assert.notEqual((await run('setup','next','hello','--line','0')).code,0);covered=false
  duplicated=true;assert.notEqual((await run('setup','next','hello','--line','0')).code,0);duplicated=false
  assert.equal(changes,2)
  replaced=true;assert.notEqual((await run('setup','next','hello','--line','0')).code,0)
  assert.equal(changes,3)
  assert.deepEqual(await get('setup','status'),{op:'status',step:'sound',line:0,effect:'inspected'})
})

test('inspection reopen uses the actual setup store without resetting a mounted story or enabling automatic tools',async()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  try {
    const {useSetup}=await import('../src/features/onboarding/store.ts')
    const state=useSetup.getState()
    useSetup.setState({open:false,run:40,automaticTools:true,inspecting:false})
    state.openForInspection()
    assert.equal(useSetup.getState().open,true)
    assert.equal(useSetup.getState().run,41)
    assert.equal(useSetup.getState().automaticTools,false)
    assert.equal(useSetup.getState().inspecting,true)
    assert.deepEqual(useSetup.getState().tale,startTale())
    useSetup.getState().tell('on',{pi:null,connected:[],claude:false,smart:false,asked:null})
    state.openForInspection()
    assert.equal(useSetup.getState().tale.at,'sound')
    assert.equal(useSetup.getState().tale.line,0)
    assert.equal(useSetup.getState().run,41)
    state.openSetup()
    assert.deepEqual(useSetup.getState().tale,startTale())
    assert.equal(useSetup.getState().automaticTools,false)
    assert.equal(useSetup.getState().inspecting,false)
    assert.equal(useSetup.getState().run,42)
    useSetup.setState(state)
  } finally { if(previous)Object.defineProperty(globalThis,'location',previous);else Reflect.deleteProperty(globalThis,'location') }
})
