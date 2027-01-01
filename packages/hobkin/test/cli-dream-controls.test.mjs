import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { initialize, atomicJson } from '../src/cli/config.mjs';
import { writeDreamState } from '../src/cli/dream/config.mjs';
import { dreamConfigHttp } from '../../../host/src/dream-config-http.ts';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
test('public Dream commands use saved settings, independent consent, exact native links and queued history', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dream-cli-fixture-')));
  initialize(root, { cwd: root });
  mkdirSync(join(root, 'client'), {recursive:true});
  const token = 'fixture-dream-token', prompts = [], actions = [];
  const report = 'dream:report-one', agent = 'durable:12345678';
  atomicJson(join(root, 'runtime', 'view.json'), {version:1,reports:[
    {id:'other',scheduleId:'other',at:'2026-04-02T00:00:00Z'},
    {id:report,scheduleId:'dream',at:'2026-04-01T00:00:00Z'},
  ]});
  writeDreamState(root, {openRecalibrationHobkinId:'12345678'});
  let decision = 'decline', epoch = 'one', wrongReport = false;
  const config = dreamConfigHttp(token, () => ({ home:root,dataRoot:root,epoch }), async prompt => {
    prompts.push(prompt);
    if (decision === 'stale') { epoch = 'two'; }
    if (decision === 'revision') { const file=join(root,'config.json'), saved=JSON.parse(readFileSync(file,'utf8')); atomicJson(file,{...saved,dream:{...saved.dream,dailyAt:'04:00'}}); }
    return decision !== 'decline';
  });
  const unavailable = dreamConfigHttp(token, () => ({ home:root,dataRoot:root,epoch }));
  const server = createServer((req,res) => {
    if ((decision === 'unavailable' ? unavailable : config)(req,res)) return;
    const chunks=[]; req.on('data', chunk=>chunks.push(chunk)); req.on('end',()=>{
      const {action}=JSON.parse(Buffer.concat(chunks).toString()); actions.push(action);
      const base={revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[]};
      const view=action.kind==='open-report'? {...base,screen:'reports',report:{id:wrongReport?'other':report,part:'full'}} : action.kind==='open-settings'? {revision:1,visible:true,focus:'screen',overlay:null,selection:null,screen:'settings',settings:{kind:'open-settings',status:'applied',section:'dream'}} : {...base,screen:'agent',selection:agent,selectedEntity:{kind:'agent',id:agent}};
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({ok:true,windowId:'fixture-window',home:root,view}));
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{ server.close(); rmSync(root,{recursive:true,force:true}); });
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port:server.address().port,token}));
  const run = (...args) => new Promise(resolve => { const child=spawn(process.execPath,[entry,...args,'--home',root],{cwd:root,env:{...process.env,HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']}); let stdout='',stderr=''; child.stdout.on('data',part=>stdout+=part); child.stderr.on('data',part=>stderr+=part); child.on('close',status=>resolve({status,stdout,stderr})); });
  const ok = async (...args) => { const r=await run(...args); assert.equal(r.status,0,r.stderr); return JSON.parse(r.stdout); };
  const deny = async (...args) => assert.notEqual((await run(...args)).status,0);
  assert.equal((await ok('dream','config')).sources.privateMemories,false);
  assert.equal((await ok('dream','config')).autoApply,true);
  assert.equal((await ok('dream','config','--auto-apply','off')).autoApply,false);
  assert.equal((await ok('dream','config','--auto-apply','on')).autoApply,true);
  assert.deepEqual((await ok('dream','config','--schedule','daily','--daily-at','02:15','--on-reports','off','--tier','high','--source','projects','off')).sources,{routines:true,telemetry:true,projects:false,privateMemories:false});
  await deny('dream','config','--source','privateMemories','on','--yes'); assert.equal(prompts.length,0);
  await deny('dream','config','--source','privateMemories','on');
  assert.equal((await ok('dream','config')).sources.privateMemories,false);
  decision='stale'; await deny('dream','config','--source','privateMemories','on');
  decision='revision'; await deny('dream','config','--source','privateMemories','on');
  assert.equal((await ok('dream','config')).sources.privateMemories,false);
  decision='unavailable'; const handoff=await run('dream','config','--source','privateMemories','on');
  assert.notEqual(handoff.status,0); assert.match(handoff.stderr,/Awaiting user/); assert.equal((await ok('dream','config')).sources.privateMemories,false);
  assert.deepEqual(actions.pop(),{kind:'open-settings',section:'dream'});
  decision='approve'; assert.equal((await ok('dream','config','--source','privateMemories','on')).sources.privateMemories,true);
  assert.equal(prompts.length,4); assert.ok(prompts.every(value=>value.includes('privateMemories')&&value.includes(root)));
  assert.equal((await ok('open','dream','report','--json')).view.report.id,report);
  assert.equal((await ok('open','dream','recalibration','--json')).view.selection,agent);
  assert.deepEqual(actions,[{kind:'open-report',id:report},{kind:'shell',op:'open-target',target:'agent',id:agent}]);
  wrongReport=true; await deny('open','dream','report','--json');
  writeDreamState(root,{openRecalibrationHobkinId:null}); await deny('open','dream','recalibration');
  decision='decline'; await deny('dream','config','--source','projects','on'); assert.equal((await ok('dream','config')).sources.projects,false);
  assert.ok(!existsSync(join(root,'runtime','dream-asked.json')));
  await deny('dream','now','--history','--days','0');
  const queued=await ok('dream','now','--history','--days','90'); assert.equal(queued.queued,true); assert.equal(queued.mode,'history');
  const asked=()=>JSON.parse(readFileSync(join(root,'runtime','dream-asked.json'),'utf8'));
  assert.equal(asked().days,90); await ok('dream','now','--history','--days','60'); assert.equal(asked().days,60);
  await ok('dream','now','--history','--days','30'); assert.equal(asked().days,30);
  await ok('dream','now','--history','--all'); assert.equal(asked().days,null);
  await ok('dream','now','--foundation'); assert.equal(asked().mode,'foundation');
});
