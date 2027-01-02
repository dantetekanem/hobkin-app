// Real CLI invocation against a disposable registered checkout and inert tool wrapper only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { startProofAgain } from '../src/cli/proof/again-command.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const fixture = name => fileURLToPath(new URL(`./fixtures/tlc/${name}`, import.meta.url));
const oldId = '20260101-000000-workitem-ab12';

test('again rechecks the exact recorded model at the current registered checkout head; invalid target and busy are refusals', async t => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-proof-again-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const home = join(folder, 'data');
  const wrong = join(folder, 'wrong');
  const root = join(folder, 'repo');
  const javaHome = join(folder, 'stub');
  const log = join(folder, 'calls.jsonl');
  for (const directory of [join(home,'proofs',oldId), join(home,'tools','tla'), join(home,'work','demo'), wrong, root, join(javaHome,'bin')]) mkdirSync(directory, {recursive:true});
  const plan = join(folder, 'plan.json');
  writeFileSync(plan, JSON.stringify({ java:'21.0.2', log, sany:{stdout:'sany-ok.out'}, tlc:{stdout:'tlc-holds.out'}, graph:{stdout:'tlc-holds.out',dot:'states.dot'} }));
  writeFileSync(log, '');
  const wrapper = join(javaHome,'bin','java');
  const launch = `HOBKIN_STUB='${plan}' exec '${process.execPath}' '${fixture('stub-tool.mjs')}' "$@"\n`;
  writeFileSync(wrapper, `#!/bin/sh\n${launch}`, {mode:0o755});
  writeFileSync(join(home,'tools','tla','tla2tools.jar'), '');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding:'utf8' }).trim();
  git('init','-q');
  copyFileSync(fixture('WorkItem.tla'), join(root,'WorkItem.tla'));
  copyFileSync(fixture('WorkItem.cfg'), join(root,'Exact.cfg'));
  git('add','.');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-qm','original');
  const oldHead = git('rev-parse','HEAD');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-qm','current');
  const head = git('rev-parse','HEAD');
  const branch = git('symbolic-ref','--short','HEAD');
  writeFileSync(join(home,'work','projects.jsonl'), JSON.stringify({slug:'demo',path:root,state:'chosen'})+'\n');
  writeFileSync(join(home,'work','demo','items.jsonl'), JSON.stringify({id:'item1',branch,state:'branch'})+'\n');
  const source = join(home,'proofs',oldId,'result.json');
  const oldRecord = JSON.stringify({id:oldId,root,spec:'WorkItem.tla',cfg:'Exact.cfg',project:'demo',item:'item1',head:oldHead,outcome:'holds'});
  writeFileSync(source, oldRecord);
  // No real Java or TLAPS on PATH; only the explicit wrapper and base commands. Home is confined to the fixture.
  const environment = { ...process.env, HOME:folder, JAVA_HOME:javaHome, PATH:'/usr/bin:/bin' };
  const cli = (selected, ...args) => spawnSync(process.execPath,[entry,'proof',...args,'--home',selected],{cwd:folder,env:environment,encoding:'utf8'});
  const receipt = result => { assert.equal(result.error,undefined); return JSON.parse(result.stdout); };
  assert.equal(receipt(cli(wrong,'again',oldId)).status,'missing');
  assert.notEqual(cli(wrong,'stop',oldId).status,0);
  const lock = join(home,'proofs','tlc.lock');
  writeFileSync(lock,'fixture busy slot');
  assert.equal(receipt(cli(home,'again',oldId)).status,'busy');
  rmSync(lock);
  writeFileSync(join(root,'dirty'), 'changed');
  assert.equal(receipt(cli(home,'again',oldId)).status,'changed');
  rmSync(join(root,'dirty'));
  assert.equal(readFileSync(log,'utf8'),'');
  // Change the exact checkout during Java discovery (after the first pin, before admission).
  const model = join(root,'WorkItem.tla');
  const committed = readFileSync(model);
  writeFileSync(wrapper, `#!/bin/sh\nif [ "$1" = '-version' ]; then printf '\\n' >> '${model}'; fi\n${launch}`);
  assert.equal(receipt(cli(home,'again',oldId)).status,'changed');
  assert.doesNotMatch(readFileSync(log,'utf8'),/tla2sany\.SANY/);
  writeFileSync(model, committed);
  writeFileSync(wrapper, `#!/bin/sh\n${launch}`);
  const result = receipt(cli(home,'again',oldId));
  assert.equal(result.status,'admitted');
  assert.notEqual(result.id,oldId);
  assert.deepEqual([result.spec,result.cfg,result.project,result.item,result.head],['WorkItem.tla','Exact.cfg','demo','item1',head]);
  const saved = JSON.parse(readFileSync(join(home,'proofs',result.id,'result.json'),'utf8'));
  assert.equal(saved.id,result.id);
  assert.equal(saved.cfg,'Exact.cfg');
  assert.equal(readFileSync(source,'utf8'),oldRecord);
  const stopped = receipt(cli(home,'stop',oldId));
  assert.match(stopped.message,/already ended/);
  assert.equal(readFileSync(source,'utf8'),oldRecord);
  assert.match(readFileSync(log,'utf8'),/tla2sany\.SANY/);
  // An explicit second invocation is a separate admitted run; it never aliases the old or first repeated id.
  const repeated = receipt(cli(home,'again',oldId));
  assert.equal(repeated.status,'admitted');
  assert.notEqual(repeated.id,oldId);
  assert.notEqual(repeated.id,result.id);
  assert.equal(readFileSync(source,'utf8'),oldRecord);

  const stale = '20260102-000000-workitem-ab13';
  const staleFolder = join(home,'proofs',stale);
  mkdirSync(staleFolder);
  writeFileSync(join(staleFolder,'events.jsonl'), JSON.stringify({type:'start',spec:'WorkItem.tla'})+'\n');
  writeFileSync(join(staleFolder,'pid'), String(process.pid));
  const refusal = cli(home,'stop',stale);
  assert.equal(refusal.status,1);
  assert.equal(receipt(refusal).status,'refused');
  assert.equal(existsSync(join(staleFolder,'result.json')),false);

  // Native repeat is acknowledged by the new running checker itself, before completion.
  const slower = { java:'21.0.2', log, sany:{stdout:'sany-ok.out',holdMs:10000}, tlc:{stdout:'tlc-holds.out'} };
  writeFileSync(plan, JSON.stringify(slower));
  const admission = await startProofAgain({home,id:oldId,env:environment});
  assert.ok(admission.id && admission.id !== oldId, admission.message);
  assert.equal(existsSync(join(home,'proofs',admission.id,'events.jsonl')),true);
  assert.equal(existsSync(join(home,'proofs',admission.id,'result.json')),false);
  const concurrent = await startProofAgain({home,id:oldId,env:environment});
  assert.equal(concurrent.id,undefined);
  assert.match(concurrent.message,/already held/);
  const stop = cli(home,'stop',admission.id);
  assert.equal(stop.status,0,stop.stdout);
  assert.match(receipt(stop).message,/Stopped run/);
  assert.equal(JSON.parse(readFileSync(join(home,'proofs',admission.id,'result.json'),'utf8')).outcome,'stopped');

  // Stale dead-PID lockfile and aged 0-byte corrupt lockfile are both reclaimed cleanly by `proof again`.
  writeFileSync(plan, JSON.stringify({ java:'21.0.2', log, sany:{stdout:'sany-ok.out'}, tlc:{stdout:'tlc-holds.out'}, graph:{stdout:'tlc-holds.out',dot:'states.dot'} }));
  writeFileSync(lock, JSON.stringify({ pid: 2147483646, id: '20260101-000001-dead-beef' }));
  const afterDead = receipt(cli(home,'again',oldId));
  assert.equal(afterDead.status, 'admitted');
  assert.equal(existsSync(lock), false);

  writeFileSync(lock, '');
  const aged = new Date(Date.now() - 10_000);
  utimesSync(lock, aged, aged);
  const afterCorrupt = receipt(cli(home,'again',oldId));
  assert.equal(afterCorrupt.status, 'admitted');
  assert.equal(existsSync(lock), false);
});
