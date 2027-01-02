import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chooseProject, writeMode } from '../src/cli/work/store.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { parseArguments } from '../src/cli/main.mjs';
import { atomicJson } from '../src/cli/config.mjs';
import { clientNoticesToPost } from '../src/cli/client-notices.mjs';
import { ownSandbox } from './helpers/own-sandbox.mjs';
import { git, repository } from './helpers/work-fixture.mjs';
import { verificationCommand } from '../src/cli/work/verification/commands.mjs';
import { verifyIdle, offerVerification } from '../src/cli/work/verification/background.mjs';
import { readVerification } from '../src/cli/work/verification/evidence.mjs';

test('the top-level CLI forwards the catalogue filter and explicit browser consent only to verify', () => {
  for (const words of [['verify', 'catalog', 'demo', '--bound'], ['verify', 'approve', 'demo', 'ui', 'a'.repeat(64), '--browser']]) {
    const parsed = parseArguments(['work', ...words, '--home', '/example']);
    assert.deepEqual(parsed.args, words);
    assert.equal(parsed.root, '/example');
  }
  assert.throws(() => parseArguments(['work', 'status', '--browser']), /option/);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'verification-flow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = repository(root, 'demo');
  const run = (...args) => verificationCommand(root, args, { env: {} });
  const spec = join(repo, '_specs');
  mkdirSync(spec);
  writeFileSync(join(spec, 'properties.json'), JSON.stringify([
    { id: 'keep', rule: 'The result survives a restart.', files: ['app.txt'], engine: 'hegel', adapter: '_specs/test.mjs', actions: ['restart'] },
    { id: 'other', rule: 'Other file.', files: ['another.txt'], engine: 'hegel', adapter: '_specs/test.mjs' },
  ]));
  writeFileSync(join(spec, 'test.mjs'), 'export default () => true;');
  writeFileSync(join(repo, 'another.txt'), 'other');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'rules');
  const base = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'app.txt'), 'change');
  git(repo, 'commit', '-qam', 'change');
  const head = git(repo, 'rev-parse', 'HEAD');
  chooseProject(root, repo, 'important');
  writeMode(root, { enabled: true, autoPick: true });
  atomicJson(join(root, 'work', 'unmerged.json'), { projects: { demo: { open: [{ sha: head, diffBase: base }] } } });
  return { root, repo, head, run };
}

test('catalogue does not grant permission; user approves an exact rule, with an explicit browser choice', async t => {
  const { root, run, head } = fixture(t);
  const listed = await runWorkCommand(root, ['verify', 'catalog', 'demo']);
  assert.equal(listed.head, head);
  const { id, digest, approved } = listed.rules.find(r => r.id === 'keep');
  assert.deepEqual((await run('catalog', 'demo', '--bound')).rules, listed.rules.filter(r => r.engine));
  assert.equal(approved, false);
  await assert.rejects(run('approve', 'demo', id, 'a'.repeat(64)), /digest/i);
  await assert.rejects(verificationCommand(root, ['approve', 'demo', id, digest], { env: { HOBKIN_TURN: 'test' } }), /user/i);
  assert.equal((await run('approve', 'demo', id, digest)).ok, true);
  assert.equal((await run('catalog', 'demo')).rules.find(r => r.id === id).approved, true);
  await run('revoke', 'demo', id);
  assert.equal((await run('catalog', 'demo')).rules.find(r => r.id === id).approved, false);
  await assert.rejects(run('status', 'demo', '../../bad'), /commit/);
});

test('only an explicit browser approval passes scoped consent to discovery and replay', async t => {
  const { root, run, repo } = fixture(t);
  const rule = { id: 'ui', rule: 'The example stays visible.', files: ['app.txt'], engine: 'bombadil',
    adapter: '_specs/ui.ts', fixture: '_specs/page.html', traceFile: '_specs/scenario.bin' };
  for (const file of [rule.adapter, rule.fixture, rule.traceFile]) writeFileSync(join(repo, file), 'fixture');
  writeFileSync(join(repo, '_specs/properties.json'), JSON.stringify([rule]));
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'UI check');
  const { head, rules: [{ digest }] } = await run('catalog', 'demo');
  await assert.rejects(run('approve', 'demo', 'ui', digest), /--browser/);
  await run('approve', 'demo', 'ui', digest, '--browser');
  const calls = [];
  const check = async ({ browserConsent }) => {
    calls.push(browserConsent);
    return { state: 'violated', trace: ['trace-' + digest] };
  };
  await verificationCommand(root, ['run', 'demo', head], { env: {}, check });
  await verificationCommand(root, ['replay', 'demo', 'ui', head], { env: {}, check });
  assert.deepEqual(calls, Array(2).fill({ granted: true, ruleId: 'ui', digest }));
});

test('idle Work selects only affected, approved rules, reuses exact evidence, and reports findings without filing fixes', async t => {
  const { root, head, run } = fixture(t);
  const seen = [];
  const check = async ({ rule }) => { seen.push(rule.id); return { state: 'violated', trace: ['restart'] }; };
  await verifyIdle({ root, check });
  assert.deepEqual(seen, []);
  for (const { id, digest } of (await run('catalog', 'demo')).rules) await run('approve', 'demo', id, digest);
  await verifyIdle({ root, check, idle: () => false });
  assert.deepEqual(seen, []);
  await verifyIdle({ root, check });
  await verifyIdle({ root, check });
  assert.deepEqual(seen, ['keep']);
  const result = await run('status', 'demo', head);
  assert.equal(result.rows[0].state, 'violated');
  assert.deepEqual(result.rows[0].trace, ['restart']);
  assert.equal(result.performance.count, 1);
  assert.equal(readVerification(root, 'demo', head)[0].state, 'violated');
  assert.deepEqual(readVerification(root, 'demo', 'a'.repeat(40)), []);
  assert.equal(clientNoticesToPost(root).filter(row => row.line.includes('keep')).length, 1);
  await run('revoke', 'demo', 'keep');
  assert.deepEqual(readVerification(root, 'demo', head), []);
});

test('the default branch uses its actual changes and never checks the same head twice', async t => {
  const { root, head, run } = fixture(t);
  for (const { id, digest } of (await run('catalog', 'demo')).rules) await run('approve', 'demo', id, digest);
  atomicJson(join(root, 'work', 'unmerged.json'), { projects: { demo: { open: [], readAt: { tip: head } } } });
  const seen = [];
  const check = async ({ rule }) => { seen.push(rule.id); return { state: 'passed', cases: 1 }; };
  await verifyIdle({ root, check });
  await verifyIdle({ root, check });
  assert.deepEqual(seen, ['keep']);
});

test('the shipped Reports rule runs against real code, then saves and replays a regression without touching the checkout', ownSandbox, async t => {
  const { root, repo, run } = fixture(t);
  const source = 'ui/src/features/reports/paging.ts';
  const adapter = '_specs/properties/reports-paging.mjs';
  for (const path of [source, adapter, '_specs/properties.json']) {
    const target = join(repo, path);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, readFileSync(new URL('../../../' + path, import.meta.url)));
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'real paging and opt-in adapter');
  const { head, rules } = await run('catalog', 'demo');
  const { id, digest } = rules.find(rule => rule.id === 'reports-paging');
  await run('approve', 'demo', id, digest);
  const good = await run('run', 'demo', head);
  assert.equal(good.rows[0].state, 'passed', JSON.stringify(good.rows));
  assert.ok(good.rows[0].cases > 0);
  writeFileSync(join(repo, source), 'export const PAGE = 40, showing = (_, limit) => limit, drawnCount = Math.min;');
  git(repo, 'commit', '-qam', 'broken: do not extend the list');
  const broken = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, source), 'uncommitted edits');
  atomicJson(join(root, 'work', 'unmerged.json'), { projects: { demo: { open: [{ sha: broken, diffBase: head }] } } });
  const bad = await verifyIdle({ root });
  assert.equal(bad.rows[0].state, 'violated', JSON.stringify(bad.rows));
  assert.equal(bad.rows[0].trace.length, 1);
  assert.equal((await run('replay', 'demo', id, broken)).reproduced, true);
  assert.equal(readVerification(root, 'demo', head)[0].state, 'passed');
  assert.equal(readVerification(root, 'demo', broken)[0].state, 'violated');
  assert.equal(readFileSync(join(repo, source), 'utf8'), 'uncommitted edits');
});

test('background admission is single-flight and gives the next turn to foreground work', async t => {
  const { root } = fixture(t);
  const d = { root, runtime: {}, active: new Map(), runner: { jobs: new Map() }, now: () => 1000 };
  const plan = { mode: { autoPick: true, enabled: true }, hours: { open: true } };
  const calls = [];
  const start = async ({ idle }) => { calls.push(idle); };
  for (const hold of [{ pause: {} }, { next: {} }, { hours: { open: false } }, { mode: { autoPick: false } }]) offerVerification(d, { ...plan, ...hold }, start);
  assert.equal(calls.length, 0);
  offerVerification(d, plan, start);
  offerVerification(d, plan, start);
  await d.verifying;
  assert.equal(calls.length, 1);
  d.active.set('foreground', {});
  assert.equal(calls[0](), false);
});

test('closing the director aborts in-flight background property verification via AbortSignal', async t => {
  const { root } = fixture(t);
  const closed = new AbortController();
  const d = { root, closed, runtime: {}, active: new Map(), runner: { jobs: new Map() }, now: () => 1000 };
  const plan = { mode: { autoPick: true, enabled: true }, hours: { open: true } };
  let capturedSignal = null;
  const started = Promise.withResolvers();
  const start = ({ signal }) => new Promise(resolve => {
    capturedSignal = signal;
    started.resolve();
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
  offerVerification(d, plan, start);
  await started.promise;
  assert.equal(capturedSignal.aborted, false);
  closed.abort();
  await d.verifying;
  assert.equal(capturedSignal.aborted, true);
  assert.equal(d.verifying, null);
});
