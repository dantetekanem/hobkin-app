import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WebSocket } from 'ws'
import { UiDrive } from '../../host/src/ui-drive.ts'
import { uiDriveHttp } from '../../host/src/ui-drive-http.ts'
import { parseUiDrive, runUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'
import { isUiDriveAction, isUiDriveView } from '#shared/protocol/ui-drive.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { openSetupProjectQuestion } from '../src/app/setup-project-window.ts'
import { bindProjectFolderStage, bindProjectQuestionCancel } from '../src/features/onboarding/project-pick-offer.ts'

/** Inject the actual question's control shapes and handlers. No worker, save or OS picker is reachable from this window. */
function mounted() {
  let active:unknown=null, clock=0, clicks=0, cancels=0, stages=0
  let question='projects-folder', covered=false, hidden=false, children:ReturnType<typeof mark>[]=[]
  let pending: (()=>void)|undefined, replaceOnWait=false
  const prior={folder:'/prior',autoPick:false,enabled:false,projects:['/prior/kept'],workers:0}
  const mode=Object.freeze({...prior})
  function mark(attrs:Record<string,string>={}, click=()=>{}) {
    const node={attrs,isConnected:true,value:'',getAttribute:(a:string)=>attrs[a]??null,matches:()=>false,focus:()=>{active=node},click}
    return node
  }
  const input=mark()
  const suggestion=mark({'data-setup-project-suggestion':'~/Projects','aria-pressed':'false'},()=>{
    clicks++;input.value='~/Projects';suggestion.attrs['aria-pressed']='true'
  })
  const child=(path:string) => {
    const node=mark({'data-setup-project-path':path,'aria-pressed':'false'},()=>{
      clicks++;pending=()=>{node.attrs['aria-pressed']=node.attrs['aria-pressed']==='true'?'false':'true'}
    })
    return node
  }
  const rootMark=mark(), formMark=mark()
  const root={...rootMark,getAttribute:(a:string)=>a==='data-setup-project-question'?question:null,querySelectorAll:(s:string)=>s==='[data-setup-project-form]'?[form]:[]}
  const form={...formMark,getAttribute:(a:string)=>a==='data-setup-project-form'?question:null,querySelectorAll:(s:string)=>s==='input[data-setup-project-input]'?[input]:s==='button[data-setup-project-suggestion]'?[suggestion]:s==='button[data-setup-project-path]'?children:[]}
  const page={get activeElement(){return active},querySelectorAll:(s:string)=>s==='[data-ui-drive-overlay="setup"]'?[root]:[]} as unknown as Document
  bindProjectFolderStage(input as unknown as HTMLElement,path=>{stages++;input.value=path;suggestion.attrs['aria-pressed']=String(path==='~/Projects')})
  bindProjectQuestionCancel(root as unknown as HTMLElement,()=>{cancels++;question='prior-question';input.value='';children=[]})
  const observe=():UiDriveObservation=>({screen:'home',routeKey:'home',owner:null,visible:!hidden,focus:null,overlay:'setup',overlayStack:covered?['setup','dialog']:['setup'],selection:null,controls:[]})
  const drive=createUiDrive({observe,currentScreen:()=> 'home',navigate:()=>assert.fail('No navigation'),subscribeView:()=>()=>{},now:()=>clock,wait:async()=>{clock+=1000;if(replaceOnWait){children=[child('/replacement/same')];replaceOnWait=false}pending?.();pending=undefined},setupProject:(a,b,mayAct)=>openSetupProjectQuestion(a,b,page,()=>true,mayAct)})
  return {drive,mode,prior,input,stats:()=>({clicks,cancels,stages}),offer:(...paths:string[])=>{question='projects';children=paths.map(child)},folder:()=>{question='projects-folder';input.value='';suggestion.attrs['aria-pressed']='false'},pressed:()=>children.map(node=>node.attrs['aria-pressed']),cover:()=>{covered=true},hide:()=>{hidden=true},replace:()=>{replaceOnWait=true}}
}

test('public CLI/HTTP/admitted window setup routes focus, stage, choose exact children and cancel locally only', async t=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'setup-project-window-')))
  const f=mounted(), host=new UiDrive({root:home,captureEpoch:()=> 'fixture'})
  const token='fixture-local-token'
  let forge=false
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{
    const req=JSON.parse(text)
    void f.drive.run(req.action).then(result=>{
      const receipt={type:'ui-receipt',id:req.id,...result}
      if(forge&&result.ok)Object.assign(receipt,{view:{...result.view,setupProject:{kind:'setup-project-window',question:'projects-folder',op:'stage',path:'/forged'}}})
      host.receipt(socket,receipt,JSON.stringify(receipt))
    })
  }}) as unknown as WebSocket
  host.open(socket,'/?ui=1');host.pinHome()
  const handler=uiDriveHttp(token,host)
  const server=createServer((request,response)=>{if(!handler(request,response))response.writeHead(404).end()})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>{f.drive.dispose();host.close();server.close();rmSync(home,{recursive:true,force:true})})
  mkdirSync(join(home,'client'));writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as {port:number}).port,token}))
  const run=async(...args:string[])=>{
    const parsed=parseUiDrive('open',['setup',...args,'--json']);assert.ok('action' in parsed)
    assert.equal(isUiDriveAction(parsed.action),true)
    const result=JSON.parse(await runUiDrive(home,parsed));assert.equal(isUiDriveView(result.view),true)
    assert.deepEqual(result.view.setupProject,parsed.action);assert.deepEqual(f.mode,f.prior)
    return result
  }
  await run('--projects-folder');assert.deepEqual(f.stats(),{clicks:0,cancels:0,stages:0})
  forge=true;await assert.rejects(run('--projects-folder'),/invalid/i);forge=false
  forge=true;await assert.rejects(runUiDrive(home,{action:{kind:'state'},json:true}),/invalid/i);forge=false
  await run('--projects-folder','--suggest','~/Projects');assert.equal(f.input.value,'~/Projects')
  await run('--projects-folder','--stage','/exact/folder');assert.equal(f.input.value,'/exact/folder')
  await run('--projects-folder','--cancel');assert.equal(f.input.value,'')
  await assert.rejects(run('--projects-folder'),/available/i)
  f.offer('/old/same','/old/other')
  await run('--projects');await run('--projects','--pick','/old/other','on');assert.deepEqual(f.pressed(),['false','true'])
  await run('--projects','--pick','/old/other','off');assert.deepEqual(f.pressed(),['false','false'])
  await assert.rejects(run('--projects','--pick','/replacement/same','on'),/available/i)
  f.replace();await assert.rejects(run('--projects','--pick','/old/same','on'),/timeout/i)
  assert.deepEqual(f.pressed(),['false']);await run('--projects','--pick','/replacement/same','on');assert.deepEqual(f.pressed(),['true'])
  await run('--projects','--cancel');assert.deepEqual(f.pressed(),[])
  f.offer('/old/dup','/old/dup');await assert.rejects(run('--projects','--pick','/old/dup','on'),/available/i)
  f.cover();await assert.rejects(run('--projects'),/available/i)
  assert.deepEqual(f.mode,f.prior);assert.equal(f.stats().cancels,2)
})

test('setup grammar cannot submit, skip or invoke a picker, and receipts do not generalize',()=>{
  for(const args of [['setup'],['setup','--projects-folder','--submit'],['setup','--projects-folder','--pick','/x','on'],['setup','--projects','--stage','/x'],['setup','--projects','--pick','same','on'],['setup','--projects','--pick','/x','yes'],['setup','--projects','--cancel','--json','--json'],['setup','--projects-folder','--stage','/'+ '🌳'.repeat(1023)]])assert.throws(()=>parseUiDrive('open',args))
  const f=mounted();f.hide();const parsed=parseUiDrive('open',['setup','--projects-folder']);assert.ok('action' in parsed)
  return f.drive.run(parsed.action).then(result=>{assert.equal(result.ok,false);assert.deepEqual(f.stats(),{clicks:0,cancels:0,stages:0});f.drive.dispose()})
})
