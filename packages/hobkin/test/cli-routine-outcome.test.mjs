import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const entry=fileURLToPath(new URL('../src/cli/main.mjs',import.meta.url));
const token='fixture-routine-outcome-token', handoff='00000000-0000-4000-8000-000000000001', id='fixture', runId='once:'+'a'.repeat(64);
const view={screen:'routines',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[]};

test('authenticated CLI outcome reads are exact, request-only, and reject forged results',async t=>{
  const [{UiDrive},{uiDriveHttp},{listen},{APP_ORIGIN},{WebSocket},{once}]=await Promise.all([import('../../../host/src/ui-drive.ts'),import('../../../host/src/ui-drive-http.ts'),import('../../../host/src/server.ts'),import('../../../host/src/access.ts'),import('ws'),import('node:events')]);
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hobkin-routine-outcome-')));
  mkdirSync(join(root,'client'));
  const requests=[]; let alter=r=>r;
  const drive=new UiDrive({root,captureEpoch:()=> 'fixture-owner'});
  const server=await listen({port:0,token,origins:[APP_ORIGIN],dev:false,serve:uiDriveHttp(token,drive),onConnection(socket,request){drive.open(socket,request.url);socket.on('message',data=>drive.receipt(socket,JSON.parse(String(data)),data));}});
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port:server.port,token}));
  const window=new WebSocket(`ws://127.0.0.1:${server.port}/?ui=1&token=${token}`,{origin:APP_ORIGIN});
  t.after(async()=>{drive.close();window.terminate();await server.close();rmSync(root,{recursive:true,force:true});});
  await once(window,'open');
  window.on('message',data=>{
    const request=JSON.parse(String(data));requests.push(request.action);
    const op=request.action.op;
    const receipt=request.action.kind==='routine-window' ? {routineWindow:{id,op,status:'requires your click',enabled:op==='run',occurrences:[],handoff}} : {routineOutcome:{id,op,handoff,...(op==='run'?{status:'run-returned',runId}:{status:'switch-saved',enabled:true,definition:'b'.repeat(64)})}};
    window.send(JSON.stringify({type:'ui-receipt',id:request.id,ok:true,view:{...view,...alter(receipt)}}));
  });
  const run=(...args)=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,[entry,'routines',...args,'--json','--home',root],{cwd:root,env:{...process.env,HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}));});
  const issued=await run('run',id);assert.equal(issued.status,0,issued.stderr);assert.equal(JSON.parse(issued.stdout).view.routineWindow.handoff,handoff);
  const read=await run('outcome','run',id,handoff);assert.equal(read.status,0,read.stderr);assert.deepEqual(JSON.parse(read.stdout).view.routineOutcome,{id,op:'run',handoff,status:'run-returned',runId});
  assert.deepEqual(requests,[{kind:'routine-window',op:'run',id},{kind:'routine-outcome',op:'run',id,handoff}]);
  assert.notEqual((await run('outcome','run',id,handoff,'--execute')).status,0);assert.equal(requests.length,2);
  for(const mutate of [r=>({routineOutcome:{...r.routineOutcome,id:'other'}}),r=>({routineOutcome:{...r.routineOutcome,runId:'private/foo'}}),r=>({routineOutcome:{...r.routineOutcome,message:'unbounded'}}),r=>({...r,overlay:'dialog'})]) {
    alter=mutate;assert.notEqual((await run('outcome','run',id,handoff)).status,0);
  }
  alter=r=>r;
  const switchIssued=await run('enable',id);assert.equal(switchIssued.status,0,switchIssued.stderr);assert.equal(JSON.parse(switchIssued.stdout).view.routineWindow.handoff,handoff);
  const switchRead=await run('outcome','enable',id,handoff);assert.equal(switchRead.status,0,switchRead.stderr);assert.deepEqual(JSON.parse(switchRead.stdout).view.routineOutcome,{id,op:'enable',handoff,status:'switch-saved',enabled:true,definition:'b'.repeat(64)});
  assert.deepEqual(requests.slice(-2),[{kind:'routine-window',op:'enable',id},{kind:'routine-outcome',op:'enable',id,handoff}]);
  alter=r=>({routineOutcome:{...r.routineOutcome,enabled:false}});assert.notEqual((await run('outcome','enable',id,handoff)).status,0);
  alter=r=>({routineOutcome:{id,op:'enable',handoff,status:'unobserved'}});assert.equal((await run('outcome','enable',id,handoff)).status,0);
});
