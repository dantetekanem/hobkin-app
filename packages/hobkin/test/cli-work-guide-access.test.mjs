import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chooseProject, dropProject, fileItem, paths, proposeProject, readMode, recordGuideLog, updateItem } from '../src/cli/work/store.mjs';
import { requestGuideCommand, tryItPreview } from '../src/cli/work/guide-access.mjs';

const main = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
function fixture(t, publicCLI = true) {
  const root = mkdtempSync(join(tmpdir(), 'wk11-guide-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (words, input = '') => {
    const child = spawnSync(process.execPath, [main, ...words.split(' '), '--home', root], { encoding: 'utf8', input, timeout: 7000 });
    assert.equal(child.error, undefined, child.stderr);
    return { status: child.status, value: JSON.parse(child.stdout) };
  };
  if (publicCLI) {
    const init = spawnSync(process.execPath, [main, 'init', '--home', root], { encoding: 'utf8', timeout: 7000 });
    assert.equal(init.status, 0, init.stderr || init.stdout);
  }
  for (const [name, kind] of [['api', 'code'], ['goal', 'goal'], ['proposed', 'code']]) {
    proposeProject(root, {name, path: join(root, name), level: 'important'});
    if (name !== 'proposed') chooseProject(root, name, undefined, Date.now(), {kind});
  }
  const item = fileItem(root, 'api', {key:'fix-it', kind:'fix', title:'Fix it', brief:'Fix it'});
  const goalItem = fileItem(root, 'goal', {key:'fix-it', kind:'fix', title:'Goal task', brief:'Goal task'});
  return { root, run, item, goalItem };
}

test('public explicit request files exactly one native guide request, not a worker; denied and dropped targets are inert', t => {
  const { root, run } = fixture(t);
  for (const project of ['goal','proposed','missing']) assert.equal(run(`work guide request ${project}`).status, 1);
  assert.deepEqual(readMode(root).queueNext, []);
  assert.equal(run('work guide request api', '{"worked":true}').status, 1);
  assert.equal(run('work guide request api').status, 0);
  assert.match(run('work guide request api').value.message, /already queued/i);
  assert.deepEqual(readMode(root).queueNext, ['guide:api']);
  dropProject(root, 'api');
  assert.equal(run('work guide request api').status, 1);
  assert.deepEqual(readMode(root).queueNext, ['guide:api']);
});

test('public guide and Try it read exact saved version and sources; no checkout or write; unsupported and not ready are distinct', t => {
  const { root, run, item, goalItem } = fixture(t);
  assert.equal(run(`work try api ${item.id}`).value.state, 'not-ready');
  assert.equal(run(`work try goal ${goalItem.id}`).value.state, 'unsupported');
  updateItem(root, 'api', item.id, {state:'branch',branch:'hobkin/fix-it'});
  assert.equal(run(`work try api ${item.id}`).value.reason, 'No run guide yet.');
  const files = paths(root,'api');
  mkdirSync(files.directory, {recursive:true});
  writeFileSync(files.runGuide,'# Install\nOnly setup directions.\n');
  recordGuideLog(root,'api',{type:'written',at:'2026-01-01T00:00:00.000Z',commit:'a'.repeat(40),sources:['README.md']});
  recordGuideLog(root,'api',{type:'ran',at:'2026-01-02T00:00:00.000Z',by:'item',item:item.id,worked:true});
  const before = readFileSync(files.runGuideLog,'utf8');
  const guide = run('work guide api').value;
  const got = run(`work try api ${item.id}`).value;
  assert.deepEqual(got.guide, guide);
  assert.deepEqual(got.guide.sources,['README.md']);
  assert.equal(got.guide.lastRun.item,item.id);
  assert.equal(got.key,`api:${item.id}`);
  assert.deepEqual(got.commands,['git fetch','git switch hobkin/fix-it']);
  assert.equal(readFileSync(files.runGuideLog,'utf8'),before);
  assert.deepEqual(readMode(root).queueNext,[]);
  const legacy = run('work guide api study', '{"worked":false,"reached":"Install"}');
  assert.equal(legacy.status,0);
  assert.equal(legacy.value.run.by,'study');
  assert.equal(run('work guide api').value.lastRun.reached,'Install');
  updateItem(root,'api',item.id,{state:'merged'});
  assert.equal(tryItPreview(root,'api',item.id).state,'not-ready');
});

// This is the existing queue handler, in an owner-free disposable home; no Director or worker.
test('inert native handler: eligibility, pending and stale project are authoritative', async t => {
  const {root,item} = fixture(t,false);
  for (const project of ['goal','proposed','missing']) await assert.rejects(()=>requestGuideCommand(root,[project]));
  assert.deepEqual(readMode(root).queueNext,[]);
  await requestGuideCommand(root,['api']);
  assert.match((await requestGuideCommand(root,['api'])).message,/already queued/);
  assert.deepEqual(readMode(root).queueNext,['guide:api']);
  updateItem(root,'api',item.id,{state:'branch',branch:'hobkin/fix-it'});
  assert.equal(tryItPreview(root,'api',item.id).guide.pending,'queued');
  dropProject(root,'api');
  await assert.rejects(()=>requestGuideCommand(root,['api']), /dropped/);
  assert.equal(tryItPreview(root,'api',item.id).commands.length,0);
  assert.deepEqual(readMode(root).queueNext,['guide:api']);
});


test('guide help advertises the public commands; legacy request/study with stdin records the project named request, not a queue request', t=>{
  const {root,run} = fixture(t);
  for(const name of ['request','study']) {
    proposeProject(root,{name,path:join(root,name),level:'important'});
    chooseProject(root,name);
  }
  const help=spawnSync(process.execPath,[main,'work','help','--home',root],{encoding:'utf8',timeout:7000});
  assert.equal(help.status,0,help.stderr);
  assert.match(help.stdout,/guide request PROJECT/); assert.match(help.stdout,/try PROJECT ITEM/);
  assert.equal(run('work guide request study','{"worked":false,"reached":"Install"}').status,0);
  assert.equal(run('work guide request').value.lastRun.by,'study');
  assert.equal(run('work guide study').value.lastRun,null);
  assert.deepEqual(readMode(root).queueNext,[]);
  assert.equal(run('work guide request study').status,0);
  assert.deepEqual(readMode(root).queueNext,['guide:study']);
});
