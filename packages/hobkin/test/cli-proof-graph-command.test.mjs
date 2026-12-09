import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseGraphArgs, runGraphCommand } from '../src/cli/proof/graph-command.mjs';

const id = '20261120-103000-model-ab12';
const vars = value => [{ name: 'phase', value: { kind: 'string', text: value } }];
function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-proof-graph-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = join(home, 'proofs', id);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, 'result.json');
  const trace = [{ n: 1, action: 'Init', vars: vars('before') }, { n: 2, action: 'Move', code: 'sample.ts:3', vars: vars('after') }];
  const run = { id, spec: '/fixture/Model.tla', model: 'two states', outcome: 'broken', broken: 'Safety', traceLength: 2, trace, stats: { distinct: 100 }, graph: { total: 100, nodes: [{ id: 'a', initial: true, vars: vars('before') }, { id: 'b', initial: false, vars: vars('after') }], edges: [{ from: 'a', to: 'b', action: 'Move' }] } };
  writeFileSync(path, JSON.stringify(run));
  const call = async (command, args = []) => {
    let text = '';
    const code = await runGraphCommand(home, command, [id, ...args], { write: chunk => { text += chunk; } });
    return { code, text };
  };
  return { home, path, run, call };
}

test('trace addresses one exact one-based step, compares actual saved values, and rejects absent steps', async t => {
  const { call } = fixture(t);
  const result = await call('trace', ['--step', '2']);
  assert.equal(result.code, 0);
  assert.match(result.text, /Model\.tla · broken · two states/);
  assert.match(result.text, /Step 2 of 2: Move/);
  assert.match(result.text, /phase = "after" \(was "before"\)/);
  assert.match(result.text, /Source: sample\.ts:3/);
  assert.match(result.text, /Safety broke/);
  assert.equal((await call('trace', ['--step', '3'])).code, 1);
  for (const args of [[id, '--step', '0'], [id, '--step', '1.1'], [id, '--step', '2', '--step', '1']]) assert.throws(() => parseGraphArgs('trace', args), /proof trace/);
});

test('state search identifies partial saved graph and only returns qualified matching states', async t => {
  const { call, path, run } = fixture(t);
  const result = await call('states', ['--search', 'phase = after']);
  assert.match(result.text, /2 inspectable saved graph states; 100 distinct states reported/);
  assert.match(result.text, /Saved graph is partial/);
  assert.match(result.text, /1 matching saved states/);
  assert.match(result.text, new RegExp(`${id}/b: phase = "after"`));
  assert.doesNotMatch(result.text, new RegExp(`${id}/a:`));
  assert.match((await call('states', ['--search', 'phase = absent'])).text, /0 matching saved states/);
  delete run.graph;
  run.graphNote = 'Model over dump limit';
  writeFileSync(path, JSON.stringify(run));
  assert.match((await call('states')).text, /saved trace entries \(graph unavailable\).*\nModel over dump limit/s);
  writeFileSync(path, JSON.stringify({ ...run, trace: undefined, traceLength: 0, outcome: 'error', message: 'SANY could not parse the model.' }));
  const failed = await call('states');
  assert.match(failed.text, /Saved run error: SANY could not parse/);
  assert.match(failed.text, /No saved states to inspect/);
  writeFileSync(path, '{');
  assert.match((await call('states')).text, /No complete saved result/);
});

test('public hobkin proof trace/states commands inspect the saved fixture without modifying it', t => {
  const { home, path } = fixture(t);
  const before = readFileSync(path);
  const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [entry, 'proof', ...args, '--home', home], {
    cwd: home, env: { HOME: home, HOBKIN_HOME: home, PATH: '', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, encoding: 'utf8', timeout: 10000,
  });
  let result = invoke('trace', id, '--step', '2');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Step 2 of 2: Move/);
  result = invoke('trace', id, '--step', '3');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Step 3 is unavailable/);
  result = invoke('states', id, '--search', 'phase = after');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 matching saved states/);
  assert.deepEqual(readFileSync(path), before);
});

test('a step beyond the bounded list remains individually inspectable', async t => {
  const { call, path, run } = fixture(t);
  const trace = Array.from({ length: 110 }, (_, index) => ({ n: index + 1, action: `Move ${index + 1}`, vars: vars(String(index + 1)) }));
  writeFileSync(path, JSON.stringify({ ...run, trace, traceLength: trace.length }));
  const selected = await call('trace', ['--step', '110']);
  assert.equal(selected.code, 0);
  assert.match(selected.text, /Step 110 of 110: Move 110/);
  assert.match(selected.text, /phase = "110" \(was "109"\)/);
  assert.match((await call('trace')).text, /Saved trace details truncated/);
});
