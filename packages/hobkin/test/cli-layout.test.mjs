import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUiDrive } from '../src/cli/ui-drive.mjs';

const first = '01234567-0000-4000-8000-012345678901';
const second = '01234567-0000-4000-8000-012345678902';
const show = {kind:'layout',op:'show'};
const pane = {agent:'job:one',left:0,top:0,width:900,height:600};
const layout = {action:show,ref:first,panes:[pane],focusedAgent:'job:one',conversationWidth:460,dividers:[]};
const view = {screen:'layout',revision:1,visible:true,focus:null,overlay:null,selection:null,layout};
const focus = {kind:'layout',op:'focus',agent:'job:one',ref:first};

test('layout parsers admit only their own finite operations and exact arguments', () => {
  for (const [command, words, fields] of [
    ['ui',['show'],{op:'show'}],
    ['ui',['resize','conversation','360'],{op:'resize',target:'conversation',width:360}],
    ['ui',['reset','conversation'],{op:'reset',target:'conversation'}],
    ['ui',['resize','grid','outer','1','less'],{op:'resize',target:'grid',line:null,after:1,direction:'less'}],
    ['ui',['reset','grid','2','0'],{op:'reset',target:'grid',line:2,after:0}],
    ...['join','move'].map(op=>['agents',[op,'job:one','durable:two','top'],{op,agent:'job:one',target:'durable:two',side:'top'}]),
    ['agents',['swap','durable:a','job:b'],{op:'swap',agent:'durable:a',target:'job:b'}],
    ...['separate','focus'].map(op=>['agents',[op,'durable:a'],{op,agent:'durable:a'}]),
  ]) {
    const ref = fields.op==='show' ? {} : {ref:first};
    const flags = fields.op==='show' ? [] : ['--ref',first];
    assert.deepEqual(parseUiDrive(command,['layout',...words,...flags,'--json']),{action:{kind:'layout',...fields,...ref},json:true});
  }
  for (const [command,words] of [
    ['ui',['show','--ref',first]], ['ui',['focus','job:a','--ref',first]], ['agents',['show']],
    ['ui',['resize','conversation','721']], ['ui',['reset','grid','outer','2','--ref',first]],
    ['ui',['reset','conversation','--ref',first,'--ref',first]], ['ui',['reset','conversation']],
    ['agents',['focus','job:a\n','--ref',first]], ['agents',['focus','a','--ref',first]],
    ['agents',['swap','job:a','job:a','--ref',first]], ['agents',['end','job:a','--ref',first]],
    ['ui',['resize','conversation','4.6e2','--ref',first]], ['ui',['reset','conversation','--ref','oops']],
  ]) assert.throws(()=>parseUiDrive(command,['layout',...words]));
});

test('real CLI sends only authenticated v1 layout operations and refuses cross-family, empty and unacknowledged receipts', async t => {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'hobkin-layout-cli-')));
  const token='fixture-secret-token';
  const sent=[];
  let answer=view;
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
    sent.push([req.method,new URL(req.url).pathname,req.headers.get('authorization'),req.headers.get('x-hobkin-home'),await req.json()]);
    return Response.json({ok:true,home,windowId:'fixture-window',view:answer});
  }});
  t.after(()=>{server.stop(true);rmSync(home,{recursive:true,force:true});});
  mkdirSync(join(home,'client')); writeFileSync(join(home,'client','host.json'),JSON.stringify({port:server.port,token}));
  const entry=fileURLToPath(new URL('../src/cli/main.mjs',import.meta.url));
  const run=async (...args)=>{
    const child=Bun.spawn([process.execPath,entry,...args,'--json','--home',home],{env:{...process.env,HOME:home,HOBKIN_HOME:home,HOBKIN_TURN:''},cwd:home,stdout:'pipe',stderr:'pipe'});
    const [status,out,err]=await Promise.all([child.exited,new Response(child.stdout).text(),new Response(child.stderr).text()]);
    return {status,out,err};
  };
  const read=await run('ui','layout','show'); assert.equal(read.status,0,read.err); assert.deepEqual(JSON.parse(read.out).view,view);
  answer={...view,layout:{...layout,ref:second,action:focus}};
  const selected=await run('agents','layout','focus','job:one','--ref',first); assert.equal(selected.status,0,selected.err);
  assert.deepEqual(sent,[show,focus].map(action=>['POST','/ui/run',`Bearer ${token}`,encodeURIComponent(home),{v:1,action}]));
  for (const invalid of [ {...view,controls:[]}, {...view,visible:false}, {...view,overlay:'dialog'}, {...view,layout:{...layout,title:'secret'}}, {...view,layout:{...layout,panes:[],focusedAgent:null,conversationWidth:null}}, {...view,screen:'work'}, {...view,layout:{...layout,panes:[{...pane,agent:`job:${token}`}],focusedAgent:`job:${token}`}}, {...view,layout:{...layout,action:focus,ref:second}} ]) {
    answer=invalid; const bad=await run('ui','layout','show'); assert.notEqual(bad.status,0); assert.equal(bad.out,''); assert.doesNotMatch(bad.err,/fixture-secret-token/);
  }
  answer=view;
  for (const args of [['ui','state'],['ui','read'],['open','work','--tab','reviews'],['open','settings','--section','movement'],['open','ludicrous','--source','preflight']]) {
    const bad=await run(...args); assert.notEqual(bad.status,0); assert.equal(bad.out,'');
  }
  const count=sent.length; const bad=await run('agents','layout','stop','job:one','--ref',first); assert.notEqual(bad.status,0); assert.equal(sent.length,count);
});
