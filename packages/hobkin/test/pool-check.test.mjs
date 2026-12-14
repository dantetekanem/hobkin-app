// Spec 098 (check evidence), B11: `hobkin pool check` runs one named check of a project at one commit on a paired
// machine, in that machine's isolated runner, and keeps the answer in the ledger as `pool`. Everything here runs on this
// Mac. The worker is a real worker home reached over the local link, with its store, its settings, its checkout and its
// detached runner, and the isolated runner's own code builds every engine call; only Podman is a stand-in
// (`fixtures/pool-check-engine.mjs`). This is simulated evidence: it proves the wire, the worker's refusals and what is
// kept. It does not prove Podman, SSH or a second machine.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initialize } from '../src/cli/config.mjs';
import { createLink } from '../src/cli/pool/link.mjs';
import { coordinatorIdentity, pairMachine, readMachines, revokeMachine } from '../src/cli/pool/machines.mjs';
import { runPoolCommand } from '../src/cli/pool/pool-command.mjs';
import * as runner from '../src/cli/pool/project-runner.mjs';
import { checkRequest, newId, newJobId, newToken, parseReply } from '../src/cli/pool/protocol.mjs';
import { makeBundle } from '../src/cli/pool/source.mjs';
import { runWorkerCommand } from '../src/cli/pool/worker-command.mjs';
import { initWorker, readConfig, readJobs } from '../src/cli/pool/worker-home.mjs';
import { evidenceAt, evidencePath, known } from '../src/cli/work/evidence.mjs';
import { chooseProject } from '../src/cli/work/store.mjs';
import { commit, git, repository } from './helpers/work-fixture.mjs';

const ENGINE = fileURLToPath(new URL('./fixtures/pool-check-engine.mjs', import.meta.url));
const WORKER = fileURLToPath(new URL('./fixtures/pool-check-worker.mjs', import.meta.url));
const IMAGE = `sha256:${'a'.repeat(64)}`;
const NOW = Date.parse('2026-12-11T12:00:00Z');
const ENDED = ['finished', 'failed', 'cancelled', 'interrupted'];
const LONG = { timeout: 120000 };
const KIB = 1024;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const captured = () => {
  const chunks = [];
  return { write: chunk => { chunks.push(String(chunk)); return true; }, get text() { return chunks.join(''); } };
};

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

/** Waits for what a test left running in its worker home, and kills what does not end, before the folder goes. */
async function settle(home) {
  if (!existsSync(join(home, 'worker.sqlite'))) return;
  // A test that runs a job itself names its own process as the runner. That is no leftover, and its group is the test
  // runner's own: killing it ends every test in the file.
  const leftover = job => Boolean(job.runner?.pid) && job.runner.pid !== process.pid && alive(job.runner.pid);
  try {
    let jobs = [];
    for (const deadline = Date.now() + 10000; Date.now() < deadline; await sleep(50)) {
      jobs = Object.values(await readJobs(home));
      if (jobs.every(job => ENDED.includes(job.state) && !leftover(job))) return;
    }
    for (const job of jobs) {
      if (leftover(job)) process.kill(-job.runner.pid, 'SIGKILL');
    }
  } catch {
    // The folder goes anyway.
  }
}

/**
 * The link to the worker, with every call recorded. `lose(header, when)` loses a call when it says so: 'before' it reaches
 * the worker, or 'after' the worker answered, as a connection that dies mid-reply. `instead(header)` answers in the
 * worker's place, which then never hears the call. `change(header, answer)` gives the answer the Mac reads instead of
 * the worker's own.
 */
function spyLink(options) {
  const real = createLink(options);
  const spy = {
    calls: [], lose: null, instead: null, change: null,
    async call(machine, header, source = null) {
      spy.calls.push({ op: header.op, header, source: Boolean(source) });
      const lost = { ok: false, unreachable: true, message: 'The cable was pulled in this test.' };
      if (spy.lose?.(header, 'before')) return lost;
      const canned = spy.instead?.(header);
      if (canned) return canned;
      const answer = await real.call(machine, header, source);
      if (spy.lose?.(header, 'after')) return lost;
      return spy.change?.(header, answer) ?? answer;
    },
  };
  return spy;
}

/** What the stand-in engine does when it is next asked to run. */
const behave = (s, behaviour) => writeFileSync(join(s.log, 'behaviour.json'), JSON.stringify(behaviour));
const engineCalls = s => (existsSync(join(s.log, 'calls')) ? readFileSync(join(s.log, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []);
const engineRuns = s => engineCalls(s).filter(args => args.includes('run'));
const optionOf = (run, name) => run.find(option => option.startsWith(`${name}=`));

/**
 * A hobkin home with the project `api`, and a worker home named `box` paired with it over the local link. With `enabled`
 * the worker's isolated runner passed its self-test against the stand-in engine. With `fixture` the link runs the fixture
 * worker, whose engine is that stand-in; without, the real `hobkin worker`, which finds no engine on this Mac.
 */
async function scene(t, { enabled = true, fixture = true, env } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-pool-check-')));
  const s = { base, root: join(base, 'home'), home: join(base, 'worker'), log: join(base, 'engine') };
  t.after(async () => {
    await settle(s.home);
    rmSync(base, { recursive: true, force: true });
  });
  initialize(s.root, { cwd: base });
  s.checkout = repository(base, 'api');
  chooseProject(s.root, s.checkout, 'important', NOW);
  s.sha = git(s.checkout, 'rev-parse', 'HEAD');
  s.tree = git(s.checkout, 'rev-parse', 'HEAD^{tree}');
  mkdirSync(s.log);
  const { pairingCode } = await initWorker(s.home, { name: 'box', tools: ['git'] });
  if (enabled) {
    const engine = () => ({ file: process.execPath, prefix: [ENGINE, s.log, IMAGE], env: {} });
    behave(s, { proof: true });
    await initWorker(s.home, { testImage: IMAGE }, { verifyTestImage: image => runner.verifyProjectRunner(image, { engine }) });
    behave(s, {});
    rmSync(join(s.log, 'calls'));
    rmSync(join(s.log, 'received'));
  }
  s.link = spyLink(fixture ? { workerMain: WORKER, ...(env ? { env } : {}) } : {});
  await pairMachine(s.root, { name: 'box', link: { kind: 'local', home: s.home }, code: pairingCode }, { link: s.link, now: NOW });
  s.link.calls.length = 0;
  return s;
}

/** `hobkin worker <words>` on the scene's worker. */
async function workerCommand(s, ...words) {
  const output = captured();
  const errors = captured();
  const code = await runWorkerCommand([...words, '--home', s.home], { output, errors, env: process.env, uid: 1000 });
  return { code, errors: errors.text, printed: code === 0 ? JSON.parse(output.text) : null };
}

/** Adds a check to the worker's own list, as its user would on that machine. */
async function allow(s, name, command, ...more) {
  const added = await workerCommand(s, 'check', 'api', name, '--command', JSON.stringify(command), ...more);
  assert.equal(added.code, 0, added.errors);
  return added.printed;
}

/** `hobkin pool check` on the scene's Mac: its exit code and the one JSON object it printed. */
async function ask(s, { machine = 'box', project = 'api', check = 'test', revision = s.sha } = {}, options = {}) {
  const output = captured();
  const code = await runPoolCommand(s.root, ['check', machine, '--project', project, '--check', check, '--revision', revision],
    { output, link: s.link, now: () => NOW, pollMs: 20, ...options });
  return { code, answer: JSON.parse(output.text) };
}

const ledger = s => (existsSync(evidencePath(s.root, 'api')) ? readFileSync(evidencePath(s.root, 'api'), 'utf8') : '');
const jobFolders = s => (existsSync(join(s.home, 'jobs')) ? readdirSync(join(s.home, 'jobs')) : []);

/** One request to the worker with this hobkin's token, as the pool sends it. */
async function send(s, body, source = null) {
  const coordinator = { id: coordinatorIdentity(s.root).id, token: readMachines(s.root).box.token };
  const answer = await s.link.call(readMachines(s.root).box, { v: 1, coordinator, ...body }, source);
  assert.ok(answer.ok, answer.message);
  return answer.reply;
}

/** A commit of the checkout as the bundle a check carries. */
async function bundleOf(s, revision = s.sha) {
  const bundle = await makeBundle({ top: s.checkout, revision });
  try {
    return { bytes: readFileSync(bundle.file), source: { bytes: bundle.bytes, sha256: bundle.sha256 } };
  } finally {
    bundle.cleanup();
  }
}

/** A check request as the Mac builds it. */
const checkOp = ({ source }, job) => ({ op: 'check', slots: 1, job, source });

async function until(read, done, ms = 20000) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(25)) {
    const value = await read();
    if (done(value)) return value;
  }
  return assert.fail('What the test waited for did not happen in time.');
}

const ended = (s, id) => until(() => send(s, { op: 'status', jobId: id }), reply => ENDED.includes(reply.job?.state));

test('a named check returns its exit code, output and tree, and is kept as pool evidence', LONG, async t => {
  const s = await scene(t);
  await allow(s, 'test', ['bun', 'test']);
  behave(s, { stdout: '12 pass\n0 fail\n' });

  const { code, answer } = await ask(s);
  assert.equal(code, 0);
  assert.deepEqual([answer.state, answer.machine, answer.project, answer.check, answer.commit, answer.tree], ['finished', 'box', 'api', 'test', s.sha, s.tree]);
  assert.deepEqual([answer.outcome, answer.exitCode, answer.cut, answer.output], ['passed', 0, false, '12 pass\n0 fail\n']);
  assert.ok(Number.isSafeInteger(answer.durationMs) && answer.durationMs >= 0, String(answer.durationMs));
  // What was kept is the ledger's own record: the suite by its name, on the commit's tree, from the pool, by that machine.
  assert.deepEqual(answer.kept, { at: new Date(NOW).toISOString(), check: 'suite:test', tree: s.tree, outcome: 'passed', source: 'pool', scope: 'full',
    head: s.sha, by: 'box', durationMs: answer.durationMs });
  assert.deepEqual(evidenceAt(s.root, 'api', s.tree), [answer.kept]);
  assert.equal(known(s.root, 'api', { tree: s.tree, check: 'suite:test', clean: true }).outcome, 'passed');

  // The Mac asked who answers first, then sent the commit and the check's name. It never sent a command line.
  assert.deepEqual(s.link.calls.slice(0, 2).map(call => call.op), ['hello', 'check']);
  assert.equal(s.link.calls.at(-1).op, 'result');
  const sent = s.link.calls.find(call => call.op === 'check');
  assert.deepEqual(Object.keys(sent.header.job).sort(), ['check', 'id', 'project', 'revision']);
  assert.deepEqual([sent.header.job.project, sent.header.job.check, sent.header.job.revision, sent.source], ['api', 'test', s.sha, true]);
  assert.ok(!s.link.calls.some(call => JSON.stringify(call.header).includes('bun')));

  // The worker ran its own command for that name on the commit's files, once, in the isolated runner.
  assert.equal(engineRuns(s).length, 1);
  const [run] = engineRuns(s);
  assert.deepEqual(run.slice(-3), ['.', 'bun', 'test']);
  for (const fixed of ['--network=none', '--read-only', '--cap-drop=all', '--user=65532:65532', '--unsetenv-all', '--pull=never', '--rm']) assert.ok(run.includes(fixed), fixed);
  assert.ok(!run.some(option => /^(--volume|--mount|--device|--privileged|--env|--env-file)(=|$)/.test(option)));
  assert.ok(!run.some(option => option.includes(s.home)));
  assert.deepEqual(JSON.parse(readFileSync(join(s.log, 'received'), 'utf8')), { 'app.txt': 'one\n' });
  // Its checkout and the bundle are gone once it ended.
  const folder = join(s.home, 'jobs', answer.job);
  assert.ok(!existsSync(join(folder, 'workspace')) && !existsSync(join(folder, 'input.bundle')));

  // The same commit failing later is kept as a failure, with its exit code and the end of what it wrote.
  behave(s, { exit: 3, stderr: '1 fail\n' });
  const again = await ask(s);
  assert.equal(again.code, 1);
  assert.deepEqual([again.answer.state, again.answer.outcome, again.answer.exitCode, again.answer.output], ['finished', 'failed', 3, '1 fail\n']);
  assert.deepEqual([again.answer.kept.outcome, again.answer.kept.tree, again.answer.kept.source], ['failed', s.tree, 'pool']);
  assert.equal(known(s.root, 'api', { tree: s.tree, check: 'suite:test', clean: true }).outcome, 'failed');
});

test('a worker with no isolated runner refuses, and nothing runs on the machine in its place', LONG, async t => {
  // A command that would leave a file on this machine if anything ever ran it outside the runner.
  const hostCommand = marker => [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`];

  await t.test('a worker that never enabled a runner', async t => {
    const s = await scene(t, { enabled: false, fixture: false });
    const marker = join(s.base, 'ran-on-the-host');
    await allow(s, 'test', hostCommand(marker));
    const { code, answer } = await ask(s);
    assert.equal(code, 1);
    assert.deepEqual([answer.state, answer.code, answer.outcome, answer.exitCode, answer.kept], ['refused', 'no-runner', 'unknown', null, null]);
    assert.match(answer.reason, /no isolated runner/i);
    assert.match(answer.reason, /nothing ran/i);
    assert.deepEqual([existsSync(marker), jobFolders(s), ledger(s)], [false, [], '']);
  });

  await t.test('a worker whose runner is not the one it verified', async t => {
    // Enabled against the stand-in engine, then asked as the real worker, which finds no such engine on this machine.
    const s = await scene(t, { fixture: false });
    const marker = join(s.base, 'ran-on-the-host');
    await allow(s, 'test', hostCommand(marker));
    const { code, answer } = await ask(s);
    assert.equal(code, 1);
    assert.deepEqual([answer.state, answer.code, answer.kept], ['refused', 'no-runner', null]);
    assert.match(answer.reason, /not ready/i);
    assert.deepEqual([existsSync(marker), jobFolders(s), engineRuns(s), ledger(s)], [false, [], [], '']);
  });

  await t.test('a runner that goes away after the check was taken', async t => {
    const s = await scene(t, { env: { ...process.env, POOL_CHECK_RUNNER: 'machine' } });
    const marker = join(s.base, 'ran-on-the-host');
    await allow(s, 'test', hostCommand(marker));
    const { code, answer } = await ask(s);
    assert.equal(code, 1);
    assert.deepEqual([answer.state, answer.outcome, answer.exitCode, answer.kept], ['failed', 'unknown', null, null]);
    assert.match(answer.reason, /isolated runner/i);
    assert.match(answer.reason, /nothing ran/i);
    assert.deepEqual([existsSync(marker), engineRuns(s), ledger(s)], [false, [], '']);
  });
});

test('a name the worker does not keep refuses', LONG, async t => {
  const s = await scene(t);
  await allow(s, 'test', ['bun', 'test']);
  await allow(s, 'types', ['bun', 'run', 'typecheck']);

  const other = await ask(s, { check: 'lint' });
  assert.equal(other.code, 1);
  assert.deepEqual([other.answer.state, other.answer.code, other.answer.outcome, other.answer.kept], ['refused', 'unknown-check', 'unknown', null]);
  // The worker says which names it does run for the project, and still no command.
  assert.match(other.answer.reason, /lint/);
  assert.match(other.answer.reason, /test, types/);
  assert.doesNotMatch(other.answer.reason, /typecheck|bun/);

  // A name taken off the worker's list is refused from then on.
  assert.equal((await workerCommand(s, 'check', 'api', 'test', '--off')).code, 0);
  assert.equal((await workerCommand(s, 'check', 'api', 'types', '--off')).code, 0);
  const removed = await ask(s);
  assert.deepEqual([removed.answer.state, removed.answer.code, removed.answer.kept], ['refused', 'unknown-check', null]);

  // Words that are no name, such as a command line, never leave the Mac.
  s.link.calls.length = 0;
  for (const check of ['bun test', 'rm -rf /', '../test', '']) {
    const { code, answer } = await ask(s, { check });
    assert.equal(code, 1, check);
    assert.deepEqual([answer.state, answer.code, answer.kept], ['refused', 'bad-check', null], check);
  }
  assert.deepEqual([s.link.calls, engineRuns(s), jobFolders(s), ledger(s)], [[], [], [], '']);
});

test('a revision that is not a full commit id refuses', LONG, async t => {
  const s = await scene(t);
  await allow(s, 'test', ['bun', 'test']);

  // On the Mac, before anything is sent.
  for (const revision of ['HEAD', 'main', s.sha.slice(0, 12), s.sha.toUpperCase(), `${s.sha}^`]) {
    const { code, answer } = await ask(s, { revision });
    assert.equal(code, 1, revision);
    assert.deepEqual([answer.state, answer.code, answer.kept], ['refused', 'bad-revision', null], revision);
  }
  const absent = await ask(s, { revision: 'f'.repeat(40) });
  assert.deepEqual([absent.answer.state, absent.answer.code, absent.answer.kept], ['refused', 'unknown-commit', null]);
  // A tree is a full id and no commit.
  const tree = await ask(s, { revision: s.tree });
  assert.deepEqual([tree.answer.state, tree.answer.code], ['refused', 'unknown-commit']);
  assert.deepEqual(s.link.calls, []);

  // On the wire, as both sides read a request: a full commit id, a bundle, the two names, and nothing else.
  const coordinator = { id: newId(), token: newToken() };
  const source = { bytes: 10, sha256: 'b'.repeat(64) };
  const job = { id: newJobId(), project: 'api', check: 'test', revision: s.sha };
  const header = { v: 1, op: 'check', coordinator, slots: 1, job, source };
  assert.equal(checkRequest(header), null);
  for (const revision of ['HEAD', s.sha.slice(0, 12), null, undefined]) assert.equal(checkRequest({ ...header, job: { ...job, revision } })?.code, 'bad-request', String(revision));
  assert.equal(checkRequest({ ...header, job: { ...job, command: ['bun', 'test'] } })?.code, 'bad-request');
  assert.equal(checkRequest({ ...header, job: { ...job, check: 'bun test' } })?.code, 'bad-request');
  assert.equal(checkRequest({ ...header, job: { ...job, project: '../api' } })?.code, 'bad-request');
  assert.equal(checkRequest({ ...header, source: undefined })?.code, 'bad-request');
  assert.equal(checkRequest({ ...header, coordinator: { id: coordinator.id } })?.code, 'bad-request');
  assert.equal(checkRequest({ ...header, line: { slots: 1, limit: 4 } })?.code, 'bad-request');

  // The worker itself refuses what the Mac's own encoder would never build, and takes nothing.
  const { bytes, source: real } = await bundleOf(s);
  const stranger = { v: 1, op: 'check', coordinator: { id: coordinatorIdentity(s.root).id, token: readMachines(s.root).box.token }, slots: 1,
    job: { ...job, revision: 'HEAD' }, source: real };
  const reply = parseReply(execFileSync(process.execPath, [WORKER, 'op', '--home', s.home], { input: Buffer.concat([Buffer.from(`${JSON.stringify(stranger)}\n`), bytes]), encoding: 'utf8' }));
  assert.deepEqual([reply.ok, reply.code], [false, 'bad-request']);
  assert.deepEqual([jobFolders(s), engineRuns(s)], [[], []]);

  // A bundle that does not hold the commit it was sent for ends with no run and no result.
  commit(s.checkout, 'app.txt', 'two\n');
  const later = git(s.checkout, 'rev-parse', 'HEAD');
  const first = await bundleOf(s);
  const taken = await send(s, checkOp(first, { ...job, revision: later }), first.bytes);
  assert.equal(taken.ok, true, taken.message);
  const end = await ended(s, job.id);
  assert.equal(end.job.state, 'failed');
  const result = await send(s, { op: 'result', jobId: job.id });
  assert.deepEqual([result.result.outcome, result.result.check], ['failed', null]);
  assert.match(result.result.error, /checked out/);
  assert.deepEqual([engineRuns(s), ledger(s)], [[], '']);
});

test('a result for another tree than the commit\'s is not kept', LONG, async t => {
  const s = await scene(t);
  await allow(s, 'test', ['bun', 'test']);
  const otherTree = 'c'.repeat(40);

  // The worker's answer says another tree than this Mac computes for the commit.
  s.link.change = (header, answer) => (header.op === 'result' ? { ...answer, reply: { ...answer.reply, result: { ...answer.reply.result, check: { ...answer.reply.result.check, tree: otherTree } } } } : null);
  const { code, answer } = await ask(s);
  assert.equal(code, 1);
  assert.deepEqual([answer.state, answer.outcome, answer.kept, answer.tree], ['mismatch', 'unknown', null, s.tree]);
  assert.ok(answer.reason.includes(otherTree) && answer.reason.includes(s.tree), answer.reason);
  assert.equal(ledger(s), '');

  // The same for an answer about another commit, another check or another job.
  for (const change of [{ commit: 'd'.repeat(40) }, { name: 'types' }, { project: 'web' }]) {
    s.link.change = (header, reply) => (header.op === 'result' ? { ...reply, reply: { ...reply.reply, result: { ...reply.reply.result, check: { ...reply.reply.result.check, ...change } } } } : null);
    const wrong = await ask(s);
    assert.deepEqual([wrong.code, wrong.answer.state, wrong.answer.kept], [1, 'mismatch', null], JSON.stringify(change));
  }
  // An exit code that is none is no result either.
  for (const exitCode of ['0', 256, null]) {
    s.link.change = (header, reply) => (header.op === 'result' ? { ...reply, reply: { ...reply.reply, result: { ...reply.reply.result, check: { ...reply.reply.result.check, exitCode } } } } : null);
    const wrong = await ask(s);
    assert.deepEqual([wrong.code, wrong.answer.outcome, wrong.answer.kept], [1, 'unknown', null], JSON.stringify(exitCode));
  }
  assert.equal(ledger(s), '');

  // Untouched, the same check is kept.
  s.link.change = null;
  const kept = await ask(s);
  assert.deepEqual([kept.code, kept.answer.state, kept.answer.kept.tree], [0, 'finished', s.tree]);
});

test('a check keeps to the time and the output its worker set for it', LONG, async t => {
  const s = await scene(t);

  // With no limit of its own a check has what a project command has always had: 120 seconds and 64 KiB.
  const plain = await allow(s, 'test', ['bun', 'test']);
  assert.deepEqual(plain.checks.api.test, { command: ['bun', 'test'], cwd: '.', timeoutMs: 120000, outputBytes: 64 * KIB });
  await ask(s);
  assert.equal(optionOf(engineRuns(s).at(-1), '--timeout'), '--timeout=125');

  // A whole suite is given longer and more, up to the ceiling and never past it.
  const suite = await allow(s, 'suite', ['bun', 'test'], '--cwd', 'packages/app', '--seconds', '900', '--output-kib', '128');
  assert.deepEqual(suite.checks.api.suite, { command: ['bun', 'test'], cwd: 'packages/app', timeoutMs: 900000, outputBytes: 128 * KIB });
  assert.equal((await allow(s, 'most', ['bun', 'test'], '--seconds', '1800', '--output-kib', '256')).checks.api.most.timeoutMs, 1800000);
  for (const over of [['--seconds', '1801'], ['--output-kib', '257'], ['--seconds', '0'], ['--seconds', '1.5'], ['--output-kib', '0']]) {
    const refused = await workerCommand(s, 'check', 'api', 'over', '--command', '["bun","test"]', ...over);
    assert.equal(refused.code, 1, over.join(' '));
    assert.match(refused.errors, /30 minutes|256 KiB/, over.join(' '));
  }
  assert.equal(Object.hasOwn(readConfig(s.home).checks.api, 'over'), false);
  // The runner holds the same ceiling whoever calls it.
  const request = { workspace: s.checkout, image: IMAGE, argv: ['bun', 'test'] };
  const engine = () => ({ file: process.execPath, prefix: [ENGINE, s.log, IMAGE], env: {} });
  const before = engineCalls(s).length;
  await assert.rejects(runner.runProjectCheck(request, { timeoutMs: 30 * 60000 + 1 }, { engine }), /30 minutes/);
  await assert.rejects(runner.runProjectCheck(request, { outputBytes: 256 * KIB + 1 }, { engine }), /256 KiB/);
  assert.equal(engineCalls(s).length, before);

  // The longer limit reaches the engine, and the folder the worker named is where the command starts.
  mkdirSync(join(s.checkout, 'packages', 'app'), { recursive: true });
  commit(s.checkout, 'packages/app/app.test.mjs', 'test\n');
  const sha = git(s.checkout, 'rev-parse', 'HEAD');
  behave(s, { fill: 300 * KIB, stdout: 'THE END\n', exit: 2 });
  const long = await ask(s, { check: 'suite', revision: sha });
  const run = engineRuns(s).at(-1);
  assert.equal(optionOf(run, '--timeout'), '--timeout=905');
  assert.deepEqual(run.slice(-3), ['packages/app', 'bun', 'test']);
  // More output than the bound does not stop the check: it ran to its exit code, and the end of its output came back.
  assert.deepEqual([long.code, long.answer.state, long.answer.outcome, long.answer.exitCode, long.answer.cut], [1, 'finished', 'failed', 2, true]);
  assert.equal(Buffer.byteLength(long.answer.output), 128 * KIB);
  assert.ok(long.answer.output.endsWith('xxxxTHE END\n'), long.answer.output.slice(-40));
  assert.equal(long.answer.kept.outcome, 'failed');

  // A check that runs out of its time has no exit code, so it is no result.
  await allow(s, 'slow', ['bun', 'test'], '--seconds', '1');
  behave(s, { sleepMs: 20000, stdout: 'never printed\n' });
  const written = ledger(s);
  const slow = await ask(s, { check: 'slow', revision: sha });
  assert.deepEqual([slow.code, slow.answer.state, slow.answer.outcome, slow.answer.exitCode, slow.answer.kept], [1, 'timed-out', 'unknown', null, null]);
  assert.match(slow.answer.reason, /1 second/);
  assert.equal(optionOf(engineRuns(s).at(-1), '--timeout'), '--timeout=6');
  assert.equal(ledger(s), written);
  // Its container was removed by name, as on every other path.
  const name = optionOf(engineRuns(s).at(-1), '--name').slice('--name='.length);
  assert.ok(engineCalls(s).some(args => args.includes('rm') && args.at(-1) === name));
});

test('a check that was lost, stopped or never sent keeps nothing', LONG, async t => {
  const s = await scene(t);
  await allow(s, 'test', ['bun', 'test']);
  const { runPoolCheck } = await import('../src/cli/pool/check.mjs');
  const request = { machine: 'box', project: 'api', check: 'test', revision: s.sha };
  const options = { link: s.link, now: () => NOW, pollMs: 20 };

  // A machine nobody paired, a project hobkin does not know, and a machine that answers as another worker.
  const nobody = await ask(s, { machine: 'elsewhere' });
  assert.deepEqual([nobody.code, nobody.answer.state, nobody.answer.code, nobody.answer.kept], [1, 'refused', 'unknown-machine', null]);
  const unknown = await ask(s, { project: 'web' });
  assert.deepEqual([unknown.code, unknown.answer.state, unknown.answer.code], [1, 'refused', 'unknown-project']);
  assert.deepEqual(s.link.calls, []);
  s.link.change = (header, answer) => (header.op === 'hello' ? { ...answer, reply: { ...answer.reply, worker: { id: newId(), name: 'box' } } } : null);
  const stranger = await ask(s);
  assert.deepEqual([stranger.answer.state, stranger.answer.code, stranger.answer.kept], ['refused', 'other-worker', null]);
  assert.deepEqual(s.link.calls.map(call => call.op), ['hello']);
  s.link.change = null;

  // A machine that cannot be reached is sent nothing.
  s.link.calls.length = 0;
  s.link.lose = () => true;
  const offline = await ask(s);
  assert.deepEqual([offline.code, offline.answer.state, offline.answer.kept], [1, 'unreachable', null]);
  assert.deepEqual(s.link.calls.map(call => call.op), ['hello']);

  // The check never reached the worker: the Mac asks under the same id, hears it is unknown there, and keeps nothing.
  s.link.calls.length = 0;
  s.link.lose = (header, when) => header.op === 'check' && when === 'before';
  const unsent = await ask(s);
  assert.deepEqual([unsent.answer.state, unsent.answer.kept], ['unreachable', null]);
  assert.deepEqual(s.link.calls.map(call => call.op), ['hello', 'check', 'status']);
  assert.deepEqual([jobFolders(s), engineRuns(s)], [[], []]);

  // The worker took the check but its receipt was lost: the Mac finds it under the same id and follows it. It ran once.
  s.link.lose = (header, when) => header.op === 'check' && when === 'after';
  const found = await ask(s);
  assert.deepEqual([found.code, found.answer.state, found.answer.kept?.outcome], [0, 'finished', 'passed']);
  assert.equal(engineRuns(s).length, 1);
  rmSync(evidencePath(s.root, 'api'));

  // Contact lost while it ran: whether it ended is unknown, so nothing is kept, and the job is named.
  behave(s, { sleepMs: 600 });
  s.link.lose = header => ['status', 'result', 'cancel'].includes(header.op);
  const lost = await runPoolCheck(s.root, request, { ...options, patienceMs: 100 });
  assert.deepEqual([lost.state, lost.outcome, lost.exitCode, lost.kept], ['lost', 'unknown', null, null]);
  assert.match(lost.job, /^job-[0-9a-f]{12}$/);
  assert.equal(ledger(s), '');
  s.link.lose = null;
  await ended(s, lost.job);

  // Stopped from the Mac while it ran: the worker is told, its container is removed, and nothing is kept.
  behave(s, { sleepMs: 30000 });
  rmSync(join(s.log, 'received'));
  const stop = new AbortController();
  // Only once the engine has the files: on macOS the watcher also hears the removal just above, after it started.
  const watcher = watch(s.log, (_event, name) => { if (name === 'received' && existsSync(join(s.log, 'received'))) stop.abort(); });
  let stopped;
  try {
    stopped = await runPoolCheck(s.root, request, { ...options, signal: stop.signal });
  } finally {
    watcher.close();
  }
  assert.deepEqual([stopped.state, stopped.outcome, stopped.exitCode, stopped.kept], ['cancelled', 'unknown', null, null]);
  assert.ok(s.link.calls.some(call => call.op === 'cancel' && call.header.jobId === stopped.job));
  const name = optionOf(engineRuns(s).at(-1), '--name').slice('--name='.length);
  assert.ok(engineCalls(s).some(args => args.includes('rm') && args.at(-1) === name));
  assert.equal(ledger(s), '');

  // A worker from before named checks does not know the op, so nothing runs there and the answer says to update it.
  const runsBefore = engineRuns(s).length;
  s.link.instead = header => (header.op === 'check'
    ? { ok: true, reply: { v: 1, ok: false, code: 'bad-request', message: 'Unknown op: check.', worker: { id: readMachines(s.root).box.workerId, name: 'box' } } } : null);
  const old = await ask(s);
  assert.deepEqual([old.code, old.answer.state, old.answer.code, old.answer.kept], [1, 'refused', 'old-worker', null]);
  assert.match(old.answer.reason, /hobkin pool update box/);
  assert.equal(engineRuns(s).length, runsBefore);
  s.link.instead = null;

  // A revoked machine is sent nothing at all.
  revokeMachine(s.root, 'box', NOW);
  s.link.calls.length = 0;
  const revoked = await ask(s);
  assert.deepEqual([revoked.code, revoked.answer.state, revoked.answer.code, revoked.answer.kept], [1, 'refused', 'revoked', null]);
  assert.deepEqual(s.link.calls, []);
  assert.equal(ledger(s), '');
});

test('a check takes a free slot, and the same job never runs twice', LONG, async t => {
  const s = await scene(t);
  await allow(s, 'test', ['bun', 'test']);
  const { bytes, source } = await bundleOf(s);
  const job = { id: newJobId(), project: 'api', check: 'test', revision: s.sha };

  behave(s, { sleepMs: 1500, stdout: 'done\n' });
  const first = await send(s, checkOp({ source }, job), bytes);
  assert.deepEqual([first.ok, first.duplicate, first.receipt.jobId, first.receipt.state], [true, false, job.id, 'accepted']);
  // The receipt says the limits the worker holds the check to, and still no command.
  assert.deepEqual(first.receipt.check, { project: 'api', name: 'test', timeoutMs: 120000, outputBytes: 64 * KIB });

  // The same request again, as after a lost answer, gets its receipt and starts nothing.
  const again = await send(s, checkOp({ source }, job), bytes);
  assert.deepEqual([again.ok, again.duplicate, again.receipt.jobId], [true, true, job.id]);
  // The id is taken: not by another commit's check, and not by an agent's job.
  const other = await send(s, checkOp({ source }, { ...job, check: 'other' }), bytes);
  assert.equal(other.ok, false);
  const agent = await send(s, { op: 'accept', job: { id: job.id, title: 'An agent job', brief: 'Do something.', tools: [], revision: null } });
  assert.deepEqual([agent.ok, agent.code], [false, 'bad-request']);

  // It holds the worker's one slot while it runs, so a second check is turned away and nothing waits.
  const second = await send(s, checkOp({ source }, { ...job, id: newJobId() }), bytes);
  assert.deepEqual([second.ok, second.code], [false, 'no-slot']);
  assert.equal((await send(s, { op: 'result', jobId: job.id })).code, 'not-ended');

  // What a coordinator reads of it names the check, and never its command.
  const status = await send(s, { op: 'status', jobId: job.id });
  assert.deepEqual(status.job.check, { project: 'api', name: 'test' });
  const listed = await send(s, { op: 'list' });
  assert.deepEqual(listed.jobs.map(entry => [entry.id, entry.check]), [[job.id, { project: 'api', name: 'test' }]]);
  assert.ok(!JSON.stringify([first, status, listed]).includes('bun'));

  const end = await ended(s, job.id);
  assert.deepEqual([end.job.state, end.job.executions], ['finished', 1]);
  const { result } = await send(s, { op: 'result', jobId: job.id });
  assert.deepEqual([result.outcome, result.check.project, result.check.name, result.check.commit, result.check.tree, result.check.exitCode, result.check.output],
    ['finished', 'api', 'test', s.sha, s.tree, 0, 'done\n']);
  assert.ok(!JSON.stringify(result).includes('bun'));
  // A duplicate after the end still starts nothing: one run, whatever was sent.
  const late = await send(s, checkOp({ source }, job), bytes);
  assert.deepEqual([late.ok, late.duplicate, late.receipt.state], [true, true, 'finished']);
  assert.equal(engineRuns(s).length, 1);
});

test('a check whose worker changed its settings after taking it does not run', LONG, async t => {
  const s = await scene(t);
  const { answerOp } = await import('../src/cli/pool/worker-ops.mjs');
  const { runJob } = await import('../src/cli/pool/worker-runner.mjs');
  const { bytes, source } = await bundleOf(s);
  const coordinator = { id: coordinatorIdentity(s.root).id, token: readMachines(s.root).box.token };
  let ran = 0;
  const runCheck = async () => {
    ran += 1;
    return { exitCode: 0, timedOut: false, cut: false, output: '', durationMs: 1 };
  };
  // The op takes the check and names this process as its runner, so the test decides when that runner begins.
  const take = async () => {
    const id = newJobId();
    const reply = await answerOp({ v: 1, op: 'check', coordinator, slots: 1, job: { id, project: 'api', check: 'test', revision: s.sha }, source }, bytes,
      { home: s.home, config: readConfig(s.home), uid: 1000, checkImage: async () => true, launchRunner: () => process.pid });
    assert.equal(reply.ok, true, reply.message);
    return id;
  };
  const jobOf = async id => (await readJobs(s.home))[id];

  for (const [what, change] of [
    ['taken off the list', () => workerCommand(s, 'check', 'api', 'test', '--off')],
    ['given another command', () => allow(s, 'test', ['bun', 'test', '--only'])],
    ['given another limit', () => allow(s, 'test', ['bun', 'test'], '--seconds', '60')],
    ['moved to another image', () => initWorker(s.home, { testImage: `sha256:${'b'.repeat(64)}` }, { verifyTestImage: async () => 'e'.repeat(64) })],
  ]) {
    await allow(s, 'test', ['bun', 'test']);
    const id = await take();
    await change();
    await runJob(s.home, id, { runCheck });
    const job = await jobOf(id);
    assert.deepEqual([job.state, ran], ['failed', 0], what);
    assert.match(job.error, /nothing ran/i, what);
  }

  // Unchanged, the same path runs it once and its answer says the commit and its tree.
  await allow(s, 'test', ['bun', 'test']);
  const id = await take();
  await runJob(s.home, id, { runCheck });
  assert.deepEqual([(await jobOf(id)).state, ran], ['finished', 1]);
  const answer = JSON.parse(readFileSync(join(s.home, 'jobs', id, 'check.json'), 'utf8'));
  assert.deepEqual([answer.commit, answer.tree, answer.exitCode], [s.sha, s.tree, 0]);
});

test('a worker keeps its checks in its own settings', LONG, async t => {
  const s = await scene(t, { enabled: false });

  const added = await allow(s, 'test', ['bun', 'test']);
  assert.deepEqual(added, { runner: 'off', checks: { api: { test: { command: ['bun', 'test'], cwd: '.', timeoutMs: 120000, outputBytes: 64 * KIB } } } });
  // They are in the worker's one settings file, beside its slots and its agent, and nowhere on the Mac.
  assert.deepEqual(JSON.parse(readFileSync(join(s.home, 'worker.json'), 'utf8')).checks, { api: { test: { command: ['bun', 'test'] } } });
  await allow(s, 'test', ['bun', 'test', '--bail'], '--cwd', 'packages/app', '--seconds', '600');
  await allow(s, 'types', ['bun', 'run', 'typecheck']);
  assert.deepEqual(readConfig(s.home).checks, { api: { test: { command: ['bun', 'test', '--bail'], cwd: 'packages/app', timeoutMs: 600000 }, types: { command: ['bun', 'run', 'typecheck'] } } });

  // Listing them changes nothing, and the worker's own description shows them too.
  const listed = await workerCommand(s, 'check');
  assert.deepEqual(Object.keys(listed.printed.checks.api), ['test', 'types']);
  assert.deepEqual((await workerCommand(s, 'show')).printed.checks, listed.printed.checks);
  // Any other change to the worker keeps them.
  assert.equal((await workerCommand(s, 'init', '--slots', '2')).code, 0);
  assert.deepEqual(Object.keys(readConfig(s.home).checks.api), ['test', 'types']);

  // What is no command, folder, project or name is refused, and the settings stay as they were.
  const kept = readFileSync(join(s.home, 'worker.json'), 'utf8');
  for (const words of [
    ['api', 'bad', '--command', 'bun test'],
    ['api', 'bad', '--command', '[]'],
    ['api', 'bad', '--command', '["-rf","/"]'],
    ['api', 'bad', '--command', '["bun",1]'],
    ['api', 'bad', '--command', '["bun","test"]', '--cwd', '../outside'],
    ['api', 'bad', '--command', '["bun","test"]', '--cwd', '/etc'],
    ['api', 'bad name', '--command', '["bun","test"]'],
    ['../api', 'bad', '--command', '["bun","test"]'],
    ['api', 'bad'],
    ['api'],
    ['api', 'bad', '--command', '["bun","test"]', '--off'],
  ]) {
    const refused = await workerCommand(s, 'check', ...words);
    assert.equal(refused.code, 1, words.join(' '));
    assert.ok(refused.errors.startsWith('hobkin worker check: '), refused.errors);
  }
  assert.equal(readFileSync(join(s.home, 'worker.json'), 'utf8'), kept);
  // A settings file edited by hand past the ceiling does not hold up, so the worker answers nothing with it.
  const config = JSON.parse(kept);
  writeFileSync(join(s.home, 'worker.json'), JSON.stringify({ ...config, checks: { api: { test: { command: ['bun', 'test'], timeoutMs: 30 * 60000 + 1 } } } }));
  assert.throws(() => readConfig(s.home), /checks\.api\.test/);
  writeFileSync(join(s.home, 'worker.json'), JSON.stringify({ ...config, checks: { api: { test: { command: ['bun', 'test'], shell: 'bun test | tee log' } } } }));
  assert.throws(() => readConfig(s.home), /checks\.api\.test/);
  writeFileSync(join(s.home, 'worker.json'), kept);

  // Who the worker is, as anyone may ask, says nothing of its checks.
  const hello = await send(s, { op: 'hello' });
  assert.ok(hello.ok && !JSON.stringify(hello).includes('typecheck') && !Object.hasOwn(hello, 'checks'));

  // Taking the last one off leaves no list behind.
  assert.deepEqual((await workerCommand(s, 'check', 'api', 'types', '--off')).printed.checks, { api: { test: { command: ['bun', 'test', '--bail'], cwd: 'packages/app', timeoutMs: 600000, outputBytes: 64 * KIB } } });
  assert.deepEqual((await workerCommand(s, 'check', 'api', 'test', '--off')).printed, { runner: 'off', checks: {} });
  assert.equal(Object.hasOwn(readConfig(s.home), 'checks'), false);
  assert.equal((await workerCommand(s, 'check', 'api', 'test', '--off')).code, 1);
});

test('pool check takes a machine and its three options, and no command line', async () => {
  const output = captured();
  const link = { call: () => assert.fail('Nothing is sent for a command line that does not hold up.') };
  const sha = 'a'.repeat(40);
  for (const words of [
    [],
    ['box'],
    ['box', '--project', 'api'],
    ['box', '--project', 'api', '--check', 'test'],
    ['box', 'other', '--project', 'api', '--check', 'test', '--revision', sha],
    ['--project', 'api', '--check', 'test', '--revision', sha],
    ['box', '--project', 'api', '--check', 'test', '--revision', sha, '--command', 'bun test'],
    ['box', '--project', 'api', '--check', 'test', '--revision', sha, '--', 'bun', 'test'],
  ]) {
    await assert.rejects(runPoolCommand('/unused-fixture-home', ['check', ...words], { output, link }), /hobkin pool check <machine>|Unknown or incomplete option/, words.join(' '));
  }
  assert.equal(output.text, '');
});
