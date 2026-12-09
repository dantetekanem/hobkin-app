import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { UiDrive } from '../../host/src/ui-drive.ts'
import { uiDriveHttp } from '../../host/src/ui-drive-http.ts'
import { listen } from '../../host/src/server.ts'
import { APP_ORIGIN } from '../../host/src/access.ts'
import { mountedRoutineExact } from '../src/app/routine-exact-window.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { useRoutines, routinesHost } from '../src/features/routines/store.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import { hostStore } from '../src/lib/host/client.ts'

const entry=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
test('public exact routine refs cross real authenticated host and mounted driver; repeated marks and warm disclosure',async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hobkin-routine-exact-'))), token='fixture-exact-token'
  mkdirSync(join(root,'client'))
  const routine={id:'fixture',title:'Fixture',enabled:false,cadence:'daily',at:'12:00',timezone:'UTC',effort:'medium',harness:'pi',model:null,cwd:'/fixture',path:'/fixture/routines/daily/fixture.md',prompt:'Fixture only',context:[],expectedDefinition:'a'.repeat(64)}
  const prevRun=routinesHost.run, prevTemplates=routinesHost.templates
  routinesHost.run=(async()=>assert.fail('must not execute routine commands')) as never
  routinesHost.templates=(async()=>({templates:[]})) as never
  hostStore.setState({...initialHostState,home:root,link:'open',owner:{state:'live',limits:{images:4,imageBytes:1000000}},snapshotReady:true,snapshot:{connection:'connected',schedules:[routine]}},true)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[routine]}}))
  const state=useRoutines.getState();state.close();state.setView('week')
  let currentTime=1000, overlay:string|null=null, selection:string|null=null, taken=0, picks:string[]=[]
  const page={activeElement:null as unknown,hasFocus:()=>true}
  const mk=(key:string)=>({dataset:{routineDriveId:'fixture',routineExactSky:key},ownerDocument:page,matches:()=>false,click(){picks.push(key);useRoutines.getState().open('fixture',`entry-${key}`,key);selection='routines:fixture'}})
  const first=mk('fixture:2026-07-01:0'); let second=mk('fixture:2026-07-02:0')
  const details={tagName:'DETAILS',open:false}, other={open:true}
  const summary={dataset:{routineExactWarm:'true'},parentElement:details,ownerDocument:page,matches:()=>false,focus(){page.activeElement=this},click(){details.open=!details.open}}
  const detail={dataset:{routineDriveDetail:'fixture',routineDriveLoaded:'true'},querySelectorAll:()=>[summary]}
  const owner={ownerDocument:page,contains:(n:unknown)=>[first,second,summary,detail].includes(n as never),querySelectorAll:(selector:string)=>selector==='[data-routine-drive-detail]'?(selection?[detail]:[]):selection?[]:[first,second]}
  const observation=():UiDriveObservation=>({screen:'routines',routeKey:'routines',owner,visible:true,focus:null,overlay,selection,controls:[]})
  const exact=mountedRoutineExact((node):node is HTMLElement=>!!node,()=>true,()=>taken,()=>currentTime)
  const client=createUiDrive({observe:observation,currentScreen:()=> 'routines',currentRoute:()=> 'routines',navigate:()=>assert.fail('must not use generic navigation'),subscribeView:()=>()=>{},wait:async()=>{},takeover:()=>taken,routineExact:exact})
  const drive=new UiDrive({root,captureEpoch:()=> 'fixture-owner'})
  const server=await listen({port:0,token,origins:[APP_ORIGIN],dev:false,serve:uiDriveHttp(token,drive),onConnection(socket,request){drive.open(socket,request.url);socket.on('message',data=>drive.receipt(socket,JSON.parse(String(data)),data))}})
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port:server.port,token}))
  const window=new WebSocket(`ws://127.0.0.1:${server.port}/?ui=1&token=${token}`,{origin:APP_ORIGIN})
  t.after(async()=>{client.dispose();drive.close();window.terminate();await server.close();useRoutines.getState().close();useRoutines.getState().setView(state.view);hostStore.setState(initialHostState,true);routinesHost.run=prevRun;routinesHost.templates=prevTemplates;rmSync(root,{recursive:true,force:true})})
  await once(window,'open')
  window.on('message',async data=>{const request=JSON.parse(String(data));const result=await client.run(request.action);window.send(JSON.stringify({type:'ui-receipt',id:request.id,...result}))})
  const run=(op:string,...args:string[])=>new Promise<{status:number|null;stdout:string;stderr:string}>((resolve,reject)=>{const child=spawn(process.execPath,[entry,'routines',op,'fixture',...args,'--json','--home',root],{cwd:root,env:{...process.env,HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))})
  const receipt=async(op:string,...args:string[])=>{const result=await run(op,...args);assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout).view.routineExact}
  const marks=(await receipt('marks')).marks;assert.equal(marks.length,2);assert.notEqual(marks[0].ref,marks[1].ref)
  overlay='dialog';assert.notEqual((await run('pick-mark',marks[1].ref)).status,0);overlay=null
  assert.notEqual((await run('pick-mark',marks[1].ref)).status,0)
  const replaced=(await receipt('marks')).marks[1].ref;second=mk('fixture:2026-07-02:0');assert.notEqual((await run('pick-mark',replaced)).status,0)
  const ambiguous=(await receipt('marks')).marks[1].ref;second.dataset.routineExactSky=first.dataset.routineExactSky;assert.notEqual((await run('pick-mark',ambiguous)).status,0);second.dataset.routineExactSky='fixture:2026-07-02:0'
  const expired=(await receipt('marks')).marks[1].ref;currentTime+=31_000;assert.notEqual((await run('pick-mark',expired)).status,0)
  assert.deepEqual(picks,[])
  const fresh=(await receipt('marks')).marks;const selected=await receipt('pick-mark',fresh[1].ref);assert.equal(selected.key,'fixture:2026-07-02:0');assert.deepEqual(picks,[selected.key]);assert.equal(selection,'routines:fixture')
  const warm=await receipt('warm-disclosure');assert.equal(warm.open,false)
  for(const op of ['expand-warm','expand-warm','collapse-warm','collapse-warm']) {const observed=await receipt(op,warm.ref);assert.equal(observed.open,op==='expand-warm');assert.equal(other.open,true);assert.equal(page.activeElement,summary);assert.deepEqual(Object.keys(observed).sort(),['id','op','open','ref'])}
  taken++;assert.notEqual((await run('expand-warm',warm.ref)).status,0)
  assert.equal(details.open,false)
})
