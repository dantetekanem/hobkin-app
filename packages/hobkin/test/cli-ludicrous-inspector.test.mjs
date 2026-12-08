import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runLudicrousInspect } from '../src/cli/ludicrous/inspector.mjs';
import { git, repository } from './helpers/work-fixture.mjs';
import { migrationFixture } from './helpers/migration.mjs';
import { runUpgrade } from '../src/cli/migration/cutover.mjs';
import { resolveDataRoot } from '../src/cli/migration/admission.mjs';

const MAIN = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'hobkin-ludicrous-inspect-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  mkdirSync(join(root, 'work'), { recursive: true });
  const folder = repository(base, 'harbor');
  const plain = join(base, 'plain');
  mkdirSync(plain);
  const nested = join(folder, 'nested');
  mkdirSync(nested);
  const records = ['harbor', 'plain', 'nested', 'goal', 'unselected'].map((slug, i) => ({ slug, path: [folder, plain, nested, folder, folder][i], state: slug === 'unselected' ? 'offered' : 'chosen', kind: slug === 'goal' ? 'goal' : 'code' }));
  writeFileSync(join(root, 'work', 'projects.jsonl'), records.map(record => JSON.stringify(record)).join('\n') + '\n');
  return { root, folder, base };
}
const inspect = async (root, ...args) => JSON.parse(await runLudicrousInspect(root, [...args, '--json']));
const cli = (root, ...args) => execFileSync(process.execPath, [MAIN, 'ludicrous', ...args, '--home', root], { encoding: 'utf8' });

test('saved status does not certify idle or live activity and omits private payloads', async t => {
  const { root } = setup(t);
  assert.equal((await inspect(root, 'status')).run, null);
  assert.match(await runLudicrousInspect(root, ['status']), /not verified/i);
  mkdirSync(join(root, 'ludicrous', 'r1'), { recursive: true });
  writeFileSync(join(root, 'ludicrous', 'current.json'), JSON.stringify({ run: 'r1' }));
  const savedPath = join(root, 'ludicrous', 'r1', 'run.json');
  const saved = { id: 'r1', phase: 'building', slug: 'harbor', tier: 30, idea: 'secret payload', lines: ['secret transcript'], workerGrant: { token: 'secret token' } };
  writeFileSync(savedPath, JSON.stringify(saved));
  const result = cli(root, 'status', '--json');
  assert.doesNotMatch(result, /secret/);
  assert.equal(JSON.parse(result).run.phase, 'building');
  assert.equal(JSON.parse(result).run.planned, null);
  assert.equal(JSON.parse(result).run.approved, null);
  assert.equal(JSON.parse(result).liveVerified, false);
  writeFileSync(savedPath, JSON.stringify({ ...saved, planned: false, approved: true }));
  const booleans = JSON.parse(cli(root, 'status', '--json')).run;
  assert.equal(booleans.planned, false);
  assert.equal(booleans.approved, true);
  assert.match(cli(root, 'status'), /not verified/i);
});

test('unreadable or out-of-home saved pointers are never reported as verified idle', async t => {
  const { root, base } = setup(t);
  const outside = join(base, 'r2');
  mkdirSync(outside);
  writeFileSync(join(outside, 'run.json'), JSON.stringify({ id: 'r2', phase: 'building' }));
  mkdirSync(join(root, 'ludicrous'));
  symlinkSync(outside, join(root, 'ludicrous', 'r2'));
  for (const pointer of ['not JSON', JSON.stringify({ run: 'r2' }), JSON.stringify({ run: '../../r2' }), JSON.stringify({ run: 'missing' })]) {
    writeFileSync(join(root, 'ludicrous', 'current.json'), pointer);
    const { run, liveVerified } = await inspect(root, 'status');
    assert.equal(run, null);
    assert.equal(liveVerified, false);
  }
});

test('tiers are the canonical local measurements without consulting MCP settings', async t => {
  const { root } = setup(t);
  const result = JSON.parse(cli(root, 'tiers', '--json'));
  assert.deepEqual(result.tiers.map(tier => tier.agents), [30, 50, 100]);
  assert.equal(result.measurements.stdioMcp, 0);
  assert.equal(typeof result.picked, 'number');
});

test('check distinguishes clean, dirty, non-git, non-root, goals and unknown; clean check leaves index and branch alone', async t => {
  const { root, folder } = setup(t);
  const index = join(folder, '.git', 'index');
  const before = readFileSync(index);
  const mtime = statSync(index).mtimeMs;
  const branch = git(folder, 'branch', '--show-current');
  const checked = JSON.parse(cli(root, 'check', 'harbor', '--json'));
  assert.equal(checked.clean, true);
  assert.deepEqual(readFileSync(index), before);
  assert.equal(statSync(index).mtimeMs, mtime);
  assert.equal(git(folder, 'branch', '--show-current'), branch);
  writeFileSync(join(folder, 'draft.txt'), 'not committed\n');
  assert.equal((await inspect(root, 'check', 'harbor')).clean, false);
  for (const slug of ['plain', 'nested', 'goal', 'unselected', 'unknown', '../harbor']) {
    const rejected = await inspect(root, 'check', slug);
    assert.equal(rejected.clean, false, slug);
    assert.ok(rejected.reason, slug);
  }
});

test('repositories configuring an external clean filter are not declared clean', async t => {
  const { root, folder } = setup(t);
  git(folder, 'config', 'filter.demo.clean', 'cat');
  const checked = await inspect(root, 'check', 'harbor');
  assert.equal(checked.clean, false);
  assert.match(checked.reason, /filter/i);
});

test('status and project checks follow a verified migration through canonical home aliases without fence fallback', async t => {
  const h = await migrationFixture(t, { canonicalPaths: true });
  const upgraded = await runUpgrade(h.journal, h.options);
  assert.equal(upgraded.status, 'verified');
  const dataRoot = h.journal.dataRoot;
  const alias = join(dirname(h.root), 'home-alias');
  symlinkSync(h.root, alias);
  assert.equal(realpathSync(alias), realpathSync(h.root));
  assert.equal(resolveDataRoot(realpathSync(alias)), dataRoot);

  const activeProject = repository(dirname(h.root), 'active-project');
  const outerProject = repository(dirname(h.root), 'outer-project');
  mkdirSync(join(h.root, 'work'), { recursive: true });
  mkdirSync(join(dataRoot, 'work'), { recursive: true });
  writeFileSync(join(h.root, 'work', 'projects.jsonl'), `${JSON.stringify({ slug: 'outer-only', path: outerProject, state: 'chosen', kind: 'code' })}\n`);
  writeFileSync(join(dataRoot, 'work', 'projects.jsonl'), `${JSON.stringify({ slug: 'nested-only', path: activeProject, state: 'chosen', kind: 'code' })}\n`);
  const saveRun = (root, id, slug) => {
    mkdirSync(join(root, 'ludicrous', id), { recursive: true });
    writeFileSync(join(root, 'ludicrous', 'current.json'), JSON.stringify({ run: id }));
    writeFileSync(join(root, 'ludicrous', id, 'run.json'), JSON.stringify({ id, phase: 'building', slug, tier: 30 }));
  };
  saveRun(h.root, 'outer-stale', 'outer-only');
  saveRun(dataRoot, 'nested-active', 'nested-only');

  assert.equal(JSON.parse(await runLudicrousInspect(dataRoot, ['status', '--json'])).run.id, 'nested-active');
  assert.equal(JSON.parse(cli(alias, 'status', '--json')).run.id, 'nested-active');
  assert.equal(JSON.parse(cli(alias, 'check', 'nested-only', '--json')).clean, true);
  assert.equal(JSON.parse(cli(alias, 'check', 'outer-only', '--json')).clean, false);

  const fence = join(h.options.controlRoot, 'fence.json');
  const originalFence = readFileSync(fence, 'utf8');
  const wrongFence = JSON.parse(originalFence);
  wrongFence.fingerprint = 'wrong';
  writeFileSync(fence, JSON.stringify(wrongFence));
  assert.equal(JSON.parse(cli(alias, 'status', '--json')).run, null);
  assert.equal(JSON.parse(cli(alias, 'check', 'nested-only', '--json')).clean, false);
  assert.equal(JSON.parse(cli(alias, 'check', 'outer-only', '--json')).clean, false);

  writeFileSync(fence, originalFence);
  rmSync(fence);
  assert.equal(JSON.parse(cli(alias, 'status', '--json')).run, null);
  assert.equal(JSON.parse(cli(alias, 'check', 'nested-only', '--json')).clean, false);
  assert.equal(JSON.parse(cli(alias, 'check', 'outer-only', '--json')).clean, false);
});

test('plan show reads only the exact authenticated host receipt and labels planner defaults', async t => {
  const { root, base } = setup(t);
  const alias = join(base, 'alias');
  symlinkSync(root, alias);
  const token = 'fixture-secret-token';
  mkdirSync(join(root, 'client'));
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: 12345, token }));
  const areas = [{ id: 'one', name: 'First area', summary: null, depends: [] }, { id: 'two', name: 'Second area', summary: 'Visible summary', depends: ['one'] }];
  const questions = [{ id: 'q1', question: 'Which choice?', options: [{ id: 'a', label: 'Choice A' }, { id: 'b', label: 'Choice B' }], pick: 'b', why: 'Planner rationale' }];
  const run = { id: 'r1', slug: 'harbor', name: 'Published title', phase: 'plan-ready', tier: 30, planned: true, plan: { areas, questions } };
  const receipt = { ok: true, home: realpathSync(root), run };
  const requests = [];
  let response = receipt;
  let status = 200;
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return Response.json(response, { status });
  };
  assert.deepEqual(await inspect(alias, 'plan', 'show', 'r1'), { source: 'live-published-plan', liveVerified: true, approvalVerified: false, run });
  assert.equal(requests.length, 1);
  const [{ url, options }] = requests;
  assert.equal(url, 'http://127.0.0.1:12345/ludicrous/plan/show');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'manual');
  assert.deepEqual(options.headers, { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(realpathSync(root)), 'content-type': 'application/json' });
  assert.deepEqual(JSON.parse(options.body), { run: 'r1' });
  const text = await runLudicrousInspect(alias, ['plan', 'show', 'r1']);
  assert.match(text, /Published title/);
  assert.match(text, /depends on: one/);
  assert.match(text, /Choice B \(planner recommendation\)/);
  assert.match(text, /approval not verified/);
  assert.ok(!text.includes(token) && !text.includes(root));
  response = { ...receipt, run: { ...run, phase: 'stopped' } };
  assert.equal((await inspect(root, 'plan', 'show', 'r1')).run.phase, 'stopped');
  const malformed = [
    { ...receipt, home: base },
    { ...receipt, run: { ...run, id: 'r2' } },
    { ...receipt, run: { ...run, phase: 'building' } },
    { ...receipt, run: { ...run, name: '\u001b[31mspoof' } },
    { ...receipt, run: { ...run, name: token } },
    { ...receipt, run: { ...run, command: 'private' } },
    { ...receipt, run: { ...run, plan: { areas, questions: [{ ...questions[0], pick: 'missing' }] } } },
  ];
  const unavailable = /Published plan unavailable from the selected live Hobkin host for that exact run/;
  for (const bad of malformed) {
    response = bad;
    await assert.rejects(inspect(root, 'plan', 'show', 'r1'), unavailable);
  }
  for (const refused of [302, 401, 404, 503]) {
    status = refused;
    response = { error: `${token} ${root} private shell error` };
    await assert.rejects(inspect(root, 'plan', 'show', 'r1'), unavailable);
  }
  const before = requests.length;
  rmSync(join(root, 'client', 'host.json'));
  mkdirSync(join(root, 'ludicrous', 'r1'), { recursive: true });
  writeFileSync(join(root, 'ludicrous', 'r1', 'run.json'), JSON.stringify(run));
  await assert.rejects(inspect(root, 'plan', 'show', 'r1'), unavailable);
  assert.equal(requests.length, before);
});

test('invalid operations and unexpected arguments are rejected', async t => {
  const { root } = setup(t);
  assert.match(cli(root, 'help'), /Ludicrous mode \(read only\)/);
  assert.match(cli(root, 'help'), /ludicrous plan show RUN \[--json\]/);
  for (const args of [['plan'], ['plan', 'show'], ['plan', 'approve', 'r1'], ['plan', 'show', '-'], ['plan', 'show', '../r1'], ['plan', 'show', 'r1\n'], ['plan', 'show', 'r1'.repeat(129)], ['plan', 'show', 'r1', 'r2'], ['plan', 'show', 'r1', '--json', '--json'], ['check'], ['status', 'other'], ['tiers', '--json', '--json']]) {
    await assert.rejects(runLudicrousInspect(root, args));
  }
});
