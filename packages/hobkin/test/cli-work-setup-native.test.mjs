import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { main } from '../src/cli/main.mjs';
import { readMode } from '../src/cli/work/store.mjs';
import { parseOpenWorkArgs } from '../src/cli/work/window-contract.mjs';

test('native folder and auto-pick routes merely open the existing controls', () => {
  assert.deepEqual(parseOpenWorkArgs(['--new-project']), {action:{kind:'open-work',section:'new-project'},json:false});
  assert.deepEqual(parseOpenWorkArgs(['--section','workload','--item','autoPick']), {action:{kind:'open-work',section:'workload',item:'autoPick'},json:false});
});

test('explicit auto-pick yes/no stores only the global choice, independently of initial Work start or root', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'setup-native-')));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  initialize(root, {cwd:root});
  const call = async (...args) => {
    let text = '';
    const code = await main(['work','auto',...args,'--home',root], {write: chunk => { text += chunk; }});
    return {code, body:JSON.parse(text)};
  };
  const before = readMode(root);
  assert.deepEqual((await call()).body, {autoPick:before.autoPick});
  assert.deepEqual(readMode(root),before);
  for (const [word,on] of [['off',false],['on',true]]) {
    assert.equal((await call(word)).code,0);
    assert.deepEqual(readMode(root), {...before,autoPick:on,autoPickChoice:on});
  }
  const optedIn = readMode(root);
  for (const wrong of [['yes'],['off','a-project'],['on','off']]) {
    assert.equal((await call(...wrong)).code,1);
    assert.deepEqual(readMode(root),optedIn);
  }
  assert.equal(optedIn.enabled,false);
  assert.equal(optedIn.folder,null);
});
