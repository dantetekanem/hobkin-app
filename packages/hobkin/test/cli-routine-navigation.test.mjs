import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const entry=fileURLToPath(new URL('../src/cli/main.mjs',import.meta.url));
const token='fixture-routine-token';
const readOps=['inspect','schedule','prompt','history','latest-report','scratch-memory','warm-memory','compiled-memory','row','timeline','sky'];
const allOps=[...readOps,'run','enable','disable'];
const statusFor=op=>readOps.includes(op)?'read-only':'requires your click';
const view={screen:'routines',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[]};
test('real CLI routine navigator authenticates exact action, refuses forged or covered handoff',async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hobkin-routine-window-'))), requests=[];
  mkdirSync(join(root,'client'));
  let change=()=>({});
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
    assert.equal(new URL(req.url).pathname,'/ui/run'); assert.equal(req.headers.get('authorization'),`Bearer ${token}`); assert.equal(req.headers.get('x-hobkin-home'),encodeURIComponent(root));
    const body=await req.json(); requests.push(body); assert.equal(body.v,1);
    const {id,op}=body.action;
    const receipt={op,id,status:statusFor(op),enabled:op==='disable',occurrences:['row','timeline','sky'].includes(op)?[]:['2026-07-01T12:00:00.000Z'],...(op==='latest-report'?{reportId:'fixture-report'}:{})};
    return Response.json({ok:true,home:root,windowId:'fixture-window',view:{...view,routineWindow:receipt,...change(receipt)}});
  }});
  t.after(()=>{server.stop(true);rmSync(root,{recursive:true,force:true});});
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port:server.port,token}));
  const run=(...args)=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,[entry,...args,'--home',root],{cwd:root,env:{...process.env,HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}));});
  for(const op of allOps) {const result=await run('routines',op,'fixture','--json');assert.equal(result.status,0,result.stderr);const receipt=JSON.parse(result.stdout).view.routineWindow;assert.equal(receipt.status,statusFor(op));if(op==='latest-report')assert.equal(receipt.reportId,'fixture-report');}
  assert.deepEqual(requests,[...allOps.map(op=>({v:1,action:{kind:'routine-window',op,id:'fixture'}}))]);
  for(const args of [['run','fixture','--execute'],['enable','Fixture'],['disable','fixture','--json','--json'],['inspect','fixture','extra']]) {assert.notEqual((await run('routines',...args)).status,0);}
  assert.equal(requests.length,allOps.length);
  change=r=>({routineWindow:{...r,reportId:'/private/not-a-report'}});assert.notEqual((await run('routines','latest-report','fixture')).status,0);
  for(const mutate of [r=>({routineWindow:{...r,status:'executed'}}),()=>({overlay:'dialog'}),r=>({routineWindow:{...r,id:'other'}}),r=>({routineWindow:{...r,enabled:true}}),()=>({extra:'invalid'})]) {change=mutate;assert.notEqual((await run('routines','enable','fixture')).status,0);}
});

test('public routine commands traverse actual authenticated UiDrive and a scripted window without runtime',async t=>{
  const [{UiDrive},{uiDriveHttp},{listen},{APP_ORIGIN},{WebSocket},{once}]=await Promise.all([import('../../../host/src/ui-drive.ts'),import('../../../host/src/ui-drive-http.ts'),import('../../../host/src/server.ts'),import('../../../host/src/access.ts'),import('ws'),import('node:events')]);
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hobkin-routine-host-')));
  mkdirSync(join(root,'client'));
  let epoch='home-owner'; const requests=[];
  const drive=new UiDrive({root,captureEpoch:()=>epoch});
  const server=await listen({port:0,token,origins:[APP_ORIGIN],dev:false,serve:uiDriveHttp(token,drive),onConnection(socket,request){drive.open(socket,request.url);socket.on('message',data=>drive.receipt(socket,JSON.parse(String(data)),data));}});
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port:server.port,token}));
  const window=new WebSocket(`ws://127.0.0.1:${server.port}/?ui=1&token=${token}`,{origin:APP_ORIGIN});
  t.after(async()=>{drive.close();window.terminate();await server.close();rmSync(root,{recursive:true,force:true});});
  await once(window,'open');
  let covered=false;
  window.on('message',data=>{
    const request=JSON.parse(String(data));requests.push(request.action);
    const {id,op}=request.action;
    window.send(JSON.stringify({type:'ui-receipt',id:request.id,ok:true,view:{...view,overlay:covered?'dialog':null,routineWindow:{id,op,status:statusFor(op),enabled:op==='disable',occurrences:[],...(op==='latest-report'?{reportId:'fixture-report'}:{})}}}));
  });
  const run=op=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,[entry,'routines',op,'fixture','--json','--home',root],{cwd:root,env:{...process.env,HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}));});
  for(const op of allOps) {const response=await run(op);assert.equal(response.status,0,response.stderr);assert.equal(JSON.parse(response.stdout).view.routineWindow.op,op);}
  covered=true;assert.notEqual((await run('enable')).status,0);
  epoch='new-owner';assert.notEqual((await run('run')).status,0);
  assert.deepEqual(requests,[...allOps,'enable'].map(op=>({kind:'routine-window',op,id:'fixture'})));
});

test('mounted region ops fail closed without a window rather than searching private files',async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hobkin-routine-headless-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const op of ['prompt','history','latest-report','scratch-memory','row']) {
    const result=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[entry,'routines',op,'fixture','--json','--home',root],{cwd:root,env:{...process.env,HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>err+=c);child.on('error',reject);child.on('close',status=>resolve({status,out,err}));});
    assert.notEqual(result.status,0);assert.equal(result.out,'');
  }
});
