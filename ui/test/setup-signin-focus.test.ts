import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WebSocket } from 'ws'
import { UiDrive } from '../../host/src/ui-drive.ts'
import { uiDriveHttp } from '../../host/src/ui-drive-http.ts'
import { main } from '../../packages/hobkin/src/cli/main.mjs'
import { createUiDrive } from '../src/app/ui-drive.ts'
import { observeSetupSignin } from '../src/app/setup-signin-focus.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import type { HostState } from '../src/lib/host/state.ts'
import type { SetupSigninAction } from 'hobkin/src/cli/setup-signin-contract.mjs'

function fixture(){
  const state:Pick<HostState,'home'|'epoch'|'model'|'link'|'signIn'|'models'>={home:'/fixture/home',epoch:5,model:'live',link:'open',signIn:{status:'signed-out'},models:{providers:[{id:'fake',name:'Unpublished name',connected:false,signIn:{subscription:true,label:'Unpublished method'},apiKey:{label:'Unpublished method',env:[]},cloud:{label:'Unpublished method'}}],models:[]}}
  const seat={open:false,run:1}
  const observation:UiDriveObservation={screen:'connect',visible:true,owner:null,focus:null,selection:null,overlay:null,overlayStack:[],controls:[]}
  let active:unknown=null,scrolled=0,clicked=0,mayAct=true,present=true
  const makeButton=(route='sign-in')=>{const node={dataset:{setupProvider:'fake',setupProviderRoute:route},disabled:false,isConnected:true,matches:()=>false,scrollIntoView:()=>{scrolled++},focus:()=>{active=node},click:()=>{clicked++}};return node}
  const node=makeButton();let nativeControls:ReturnType<typeof makeButton>[]=[];let buttons=[node],toggleOpen=false,disclosures=0,showToggle=false
  const apiKey=makeButton('api-key')
  const toggle={...makeButton(),getAttribute:()=>String(toggleOpen),click:()=>{disclosures++;toggleOpen=true;buttons.push(apiKey)}}
  const surface={dataset:{setupSigninSurface:'connect'},querySelectorAll:(selector:string)=>selector.includes('data-setup-signin-control')?nativeControls:selector==='button[data-setup-api-key-list-toggle]'?(showToggle?[toggle]:[]):buttons}
  const page={hasFocus:()=>true,get activeElement(){return active},querySelectorAll:()=>[surface]} as unknown as Document
  const focus=(action:SetupSigninAction, before=observation, admitted=()=>true)=>observeSetupSignin(action,before,page,()=>present,()=>mayAct&&admitted(),()=>state,()=>seat)
  const action={kind:'setup-signin-window',op:'connect',provider:'fake',route:'sign-in'} as const
  return {state,seat,observation,node,surface,action,focus,apiKey,offerControl:(control:string)=>{const button=makeButton();Object.assign(button.dataset,{setupSigninControl:control});nativeControls.push(button);return button},clearControls:()=>{nativeControls=[]},showToggle:()=>{showToggle=true},disclosures:()=>disclosures,stats:()=>({active,scrolled,clicked}),replace:()=>{buttons=[makeButton()]},duplicate:()=>{buttons.push(makeButton())},blocked:()=>{present=false},revoke:()=>{mayAct=false}}
}

test('connect lands on an exact mounted native button without clicking or launching sign-in',()=>{
  const f=fixture(),land=f.focus(f.action)
  assert.ok(land)
  assert.deepEqual(land(f.observation),{op:'connect',provider:'fake',route:'sign-in',outcome:'awaiting-human'})
  assert.deepEqual(f.stats(),{active:f.node,scrolled:1,clicked:0})
  assert.deepEqual(f.state.signIn,{status:'signed-out'})
})

test('declines name mismatch, absent route, duplicate, overlay, signing-in and stale targets',()=>{
  const f=fixture()
  assert.equal(f.focus({...f.action,provider:'another'}),undefined)
  assert.equal(f.focus({...f.action,route:'cloud'}),undefined,'known provider, but its cloud button is not mounted')
  f.state.signIn={status:'signing-in',provider:'fake',lines:[]};assert.equal(f.focus(f.action),undefined)
  f.state.signIn={status:'signed-out'}
  const land=f.focus(f.action);assert.ok(land)
  f.replace();assert.equal(land(f.observation),'unavailable')
  f.duplicate();assert.equal(f.focus(f.action),undefined)
  const g=fixture();const next=g.focus(g.action);assert.ok(next);g.observation.overlayStack=['dialog'];assert.equal(next(g.observation),'unavailable')
  assert.equal(f.stats().clicked+g.stats().clicked,0)
})

test('cached status never reads active sign-in details; an expired host epoch fails closed',()=>{
  const f=fixture()
  f.state.signIn={status:'signing-in',provider:'fake',lines:['not for public display'],authUrl:'not for public display'}
  const land=f.focus({kind:'setup-signin-window',op:'status',provider:'fake'});assert.ok(land)
  assert.deepEqual(land(f.observation),{op:'status',source:'host-observed',provider:'fake',providers:[{id:'fake',connected:false,routes:['sign-in','api-key','cloud'],modelAvailable:false}]})
  f.state.epoch++
  assert.equal(land(f.observation),'unavailable')
  assert.equal(f.stats().clicked,0)
})

test('account panel focus binds to the sole current setup run',()=>{
  const f=fixture();f.seat.open=true;f.surface.dataset.setupSigninSurface='account';f.observation.overlay='setup';f.observation.overlayStack=['setup']
  const land=f.focus(f.action);assert.ok(land);assert.deepEqual(land(f.observation),{op:'connect',provider:'fake',route:'sign-in',outcome:'awaiting-human'})
  f.seat.run++;assert.equal(land(f.observation),'unavailable');assert.equal(f.stats().clicked,0)
})

test('account API key route reveals only the safe list before focus',()=>{
  const f=fixture();f.seat.open=true;f.surface.dataset.setupSigninSurface='account';f.observation.overlay='setup';f.observation.overlayStack=['setup'];f.showToggle()
  const land=f.focus({...f.action,route:'api-key'});assert.ok(land)
  assert.equal(land(f.observation),'pending');assert.equal(f.disclosures(),1)
  assert.deepEqual(land(f.observation),{op:'connect',provider:'fake',route:'api-key',outcome:'awaiting-human'})
  assert.equal(f.stats().active,f.apiKey);assert.equal(f.stats().clicked,0)
})

test('public providers CLI returns an admitted passive observation or human focus receipt, never auth',async t=>{
  const f=fixture(),home=realpathSync(mkdtempSync(join(tmpdir(),'setup-signin-'))),token='fixture-local-token'
  let clock=0, forged=false
  const drive=createUiDrive({observe:()=>f.observation,currentScreen:()=> 'connect',navigate:()=>assert.fail('No navigation'),subscribeView:()=>()=>{},now:()=>clock,wait:async()=>{clock+=100},setupSignin:f.focus})
  const host=new UiDrive({root:home,captureEpoch:()=> 'fixture'})
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{
    const req=JSON.parse(text)
    void drive.run(req.action).then(result=>{
      if(forged&&result.ok)Object.assign(result.view,{setupSignin:{...result.view.setupSignin,authUrl:'not for public display'}})
      const receipt={type:'ui-receipt',id:req.id,...result};host.receipt(socket,receipt,JSON.stringify(receipt))
    })
  }}) as unknown as WebSocket
  host.open(socket,'/?ui=1');host.pinHome()
  const handler=uiDriveHttp(token,host)
  const server=createServer((request,response)=>{if(!handler(request,response))response.writeHead(404).end()})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>{drive.dispose();host.close();server.close();rmSync(home,{recursive:true,force:true})})
  mkdirSync(join(home,'client'));writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as {port:number}).port,token}))
  const run=async(...args:string[])=>{
    let output='';await main(['providers',...args,'--json','--home',home],{write:(chunk:string)=>{output+=chunk}},{env:{}})
    return JSON.parse(output).view.setupSignin
  }
  assert.deepEqual(await run('list'),{op:'list',source:'host-observed',providers:[{id:'fake',connected:false,routes:['sign-in','api-key','cloud'],modelAvailable:false}]})
  assert.deepEqual(await run('status','fake'),{op:'status',source:'host-observed',provider:'fake',providers:[{id:'fake',connected:false,routes:['sign-in','api-key','cloud'],modelAvailable:false}]})
  assert.deepEqual(await run('connect','fake','sign-in'),{op:'connect',provider:'fake',route:'sign-in',outcome:'awaiting-human'})
  assert.equal(f.stats().clicked,0)
  await assert.rejects(run('connect','missing','sign-in'),/available/i)
  f.state.signIn={status:'signing-in',provider:'fake',lines:['private-device-code'],authUrl:'private-url'}
  f.seat.open=true;f.surface.dataset.setupSigninSurface='account';f.observation.overlay='setup';f.observation.overlayStack=['setup']
  const cancel=f.offerControl('cancel')
  const direct=await drive.run({kind:'setup-signin-window',op:'controls'})
  assert.ok(direct.ok);assert.equal(direct.view.overlay,'setup');assert.deepEqual(direct.view.overlayStack,['setup'])
  const offer=await run('controls')
  assert.deepEqual(offer.controls,['cancel'])
  assert.deepEqual(await run('focus','cancel',offer.offer),{op:'focus',control:'cancel',offer:offer.offer,outcome:'awaiting-human'})
  assert.equal(f.stats().active,cancel)
  await assert.rejects(run('focus','cancel',offer.offer),/available/i)
  forged=true;await assert.rejects(run('status','fake'),/invalid/i)
  assert.equal(f.stats().clicked,0)
})


test('closed native controls offer focuses Cancel and first-model Go on without any activation',()=>{
  for (const control of ['cancel','first-model-go-on'] as const){
    const f=fixture()
    if(control==='cancel')f.state.signIn={status:'signing-in',provider:'fake',lines:['private-device-code'],authUrl:'private-url'}
    else f.surface.dataset.setupSigninSurface='first-model-note'
    const node=f.offerControl(control)
    const list=f.focus({kind:'setup-signin-window',op:'controls'});assert.ok(list)
    const offered=list(f.observation);assert.ok(offered&&typeof offered==='object'&&offered.op==='controls')
    assert.deepEqual(offered.controls,[control]);assert.doesNotMatch(JSON.stringify(offered),/private/)
    const action={kind:'setup-signin-window',op:'focus',control,offer:offered.offer} as const
    const land=f.focus(action);assert.ok(land)
    assert.deepEqual(land(f.observation),{op:'focus',control,offer:offered.offer,outcome:'awaiting-human'})
    assert.deepEqual(f.stats(),{active:node,scrolled:1,clicked:0})
    assert.equal(f.disclosures(),0)
    assert.equal(f.focus(action),undefined,'offer is one use only')
  }
})

test('offers fail closed when the control is absent or the mounted step, owner or form has changed',()=>{
  for (const invalidate of ['absent','step','owner','form','epoch','setup-run'] as const){
    const f=fixture();f.state.signIn={status:'signing-in',provider:'fake',lines:[]};f.offerControl('cancel')
    const offered=f.focus({kind:'setup-signin-window',op:'controls'})?.(f.observation)
    assert.ok(offered&&typeof offered==='object'&&offered.op==='controls')
    const action={kind:'setup-signin-window',op:'focus',control:'cancel',offer:offered.offer} as const
    assert.equal(f.focus({...action,control:'reopen-link'}),undefined)
    if(invalidate==='absent')f.clearControls()
    if(invalidate==='step')f.state.signIn={status:'signed-out'}
    if(invalidate==='owner')f.observation.owner={}
    if(invalidate==='form'){f.clearControls();f.offerControl('cancel')}
    if(invalidate==='epoch')f.state.epoch++
    if(invalidate==='setup-run')f.seat.run++
    assert.equal(f.focus(action),undefined,invalidate)
    assert.deepEqual(f.stats(),{active:null,scrolled:0,clicked:0})
  }
})
