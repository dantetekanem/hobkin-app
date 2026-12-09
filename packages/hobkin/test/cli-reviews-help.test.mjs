import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('review family and protected action help work before a home or window exists', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-review-help-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const home = join(dir, 'absent-home');
  const cli = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
  const help = (...args) => execFileSync(cli, ['reviews', ...args, '--help', '--home', home], { cwd:dir, env:{ HOME:dir, PATH:process.env.PATH, HOBKIN_HOME:home }, encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout:5000 });
  assert.match(help('graph'), /move-node/);
  assert.match(help('view'), /number/i);
  assert.match(help('prepare'), /--preview/);
  assert.match(help('code'), /--side added\|deleted/);
  assert.match(help('notes'), /local, not publication/);
  assert.match(help('proof'), /open review ID --proof/);
  assert.match(help('preview'), /independent native confirmation/);
  assert.match(help('layer-select'), /reviews layer-next\|layer-prev\|layer-select/);
  assert.match(help(), /story-start/);
  assert.doesNotMatch(help(), /open voice/);
  assert.throws(() => help('not-a-review-family'));
  assert.throws(()=>execFileSync(cli,['reviews','notes','list','change:fixture:one','--repo','fixture/repo','--head','a'.repeat(40),'--layer','one','--home',home],{cwd:dir,env:{HOME:dir,PATH:process.env.PATH,HOBKIN_HOME:home,HOBKIN_TURN:'a'.repeat(32)},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000}),/operator details are for the user/);
  assert.throws(()=>execFileSync(cli,['reviews','proof','repeat','change:fixture:one','20260101-121212-model-abcd','--repo','fixture/repo','--head','a'.repeat(40),'--layer','one','--home',home],{cwd:dir,env:{HOME:dir,PATH:process.env.PATH,HOBKIN_HOME:home},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000}),/No repeat was dispatched by this command.*hobkin proof again 20260101-121212-model-abcd/);
  assert.equal(existsSync(home), false);
});
