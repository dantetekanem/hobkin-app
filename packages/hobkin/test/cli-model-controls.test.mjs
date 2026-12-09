import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli/main.mjs';
import { parseModelControl, validModelControlRequest, catalogView } from '../src/cli/model-controls.mjs';

test('catalog read has no refresh flag and only searches supplied cached authenticated routes', () => {
  const r = parseModelControl('models', ['list','--search','alpha']).request;
  assert.deepEqual(r, {kind:'models.list',search:'alpha'});
  assert.equal(validModelControlRequest({...r,refresh:true}),false);
  assert.deepEqual(catalogView({providers:[{id:'p',connected:true},{id:'q',connected:false}],models:[{provider:'p',id:'alpha',name:'Alpha',thinking:['low']},{provider:'q',id:'alpha',name:'Alpha',thinking:['low']}]},r.search).models,[{id:'p/alpha',name:'Alpha',efforts:['low']}]);
});
test('setting or following names exactly one future tier', () => {
  assert.deepEqual(parseModelControl('tiers',['follow','fast','--version','a'.repeat(64)]).request,{kind:'tiers.follow',tier:'fast',version:'a'.repeat(64)});
  assert.throws(()=>parseModelControl('tiers',['set','lead','p/m','low','--version','a'.repeat(64)]));
  assert.throws(()=>parseModelControl('models',['select','p/m','ultra','--version','a'.repeat(64)]));
});

test('models help aliases show focused model and legacy report usage without a home', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'hobkin-model-help-'));
  const home = join(temp, 'missing-home');
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  assert.equal(existsSync(home), false);

  for (const args of [['help'], ['--help'], ['-h']]) {
    const printed = [];
    assert.equal(await main(['models', ...args, '--home', home], { write: chunk => printed.push(chunk) }), 0);
    const help = printed.join('');
    assert.match(help, /models list \[--search TEXT\] \| update \| select MODEL EFFORT --version HASH/);
    assert.match(help, /Usage: hobkin models report \[--days n\] \[--explain\]/);
    assert.doesNotMatch(help, /Usage: hobkin \[command\] \[options\]/);
    assert.equal(existsSync(home), false);
  }

  await assert.rejects(main(['models', 'unknown-action', '--home', home], { write() {} }), /Usage: hobkin models report/);
  await assert.rejects(main(['models', 'help', 'unknown-action', '--home', home], { write() {} }), /Usage: hobkin models/);
  assert.equal(existsSync(home), false);
});
