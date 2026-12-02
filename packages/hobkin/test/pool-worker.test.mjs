import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MACHINE_NAME, PAIRING_CODE, UUID, encodeRequest, newId, newJobId, newToken, parseReply, sha256 } from '../src/cli/pool/protocol.mjs';
import { runWorkerCommand } from '../src/cli/pool/worker-command.mjs';
import { readJobs } from '../src/cli/pool/worker-home.mjs';
import { HOBKIN_VERSION } from '../src/cli/version.mjs';

const WORKER = fileURLToPath(new URL('../src/cli/pool/worker-main.mjs', import.meta.url));
const AGENT = fileURLToPath(new URL('./fixtures/pool-agent.mjs', import.meta.url));
// Git here reads none of the user's own settings, so their hooks never run on these fixtures.
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const ENDED = ['finished', 'failed', 'cancelled', 'interrupted'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const groupAlive = pgid => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

/** Kills what a test left running in its worker home, as a failed test can, before its folder goes. */
async function stopRunners(home) {
  if (!existsSync(join(home, 'worker.sqlite'))) return;
  try {
    for (const job of Object.values(await readJobs(home))) {
      if (!ENDED.includes(job.state) && job.runner?.pid && groupAlive(job.runner.pid)) process.kill(-job.runner.pid, 'SIGKILL');
    }
  } catch {
    // The folder goes anyway.
  }
}

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-pool-'));
  t.after(async () => {
    await stopRunners(join(root, 'worker'));
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

/** `hobkin worker` as a process of its own, as SSH or the local link runs it. */
function worker(args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, ...args], { env: ENV, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function ask(home, bytes) {
  const { code, stdout, stderr } = await worker(['op', '--home', home], bytes);
  assert.equal(code, 0, stderr);
  const reply = parseReply(stdout);
  assert.ok(reply, `No reply in ${JSON.stringify(stdout)} ${stderr}`);
  return reply;
}

const op = (home, header, source) => ask(home, encodeRequest({ v: 1, ...header }, source));
// A request the protocol's own encoder refuses to build, as a stranger could still send it.
const raw = (home, header) => ask(home, `${JSON.stringify({ v: 1, ...header })}\n`);
const accept = (home, coordinator, job, source) => op(home, {
  op: 'accept', coordinator, job, ...(source ? { source: { bytes: source.length, sha256: sha256(source) } } : {}),
}, source);

async function init(home, ...flags) {
  const { code, stdout, stderr } = await worker(['init', '--home', home, ...flags]);
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout);
}

/** A worker paired with one coordinator, with the stub that stands in for Pi, or an agent script of the test's own. */
async function pairedWorker(t, { script, flags = [] } = {}) {
  const root = scratch(t);
  const home = join(root, 'worker');
  let agent = [process.execPath, AGENT];
  if (script) {
    writeFileSync(join(root, 'agent.mjs'), script);
    agent = [process.execPath, join(root, 'agent.mjs')];
  }
  const { pairingCode } = await init(home, '--agent', JSON.stringify(agent), '--tools', 'git,bun', ...flags);
  const coordinator = { id: newId(), token: newToken() };
  const paired = await op(home, { op: 'pair', coordinator, code: pairingCode });
  assert.equal(paired.ok, true, JSON.stringify(paired));
  return { root, home, coordinator };
}

const jobOf = (brief, more = {}) => ({ id: newJobId(), title: 'A pool test', brief, tools: [], ...more });

async function until(check, what, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw Error(`Timed out waiting for ${what}.`);
    await sleep(25);
  }
}

async function untilEnded(home, coordinator, jobId) {
  let job;
  await until(async () => {
    job = (await op(home, { op: 'status', coordinator, jobId })).job;
    return ENDED.includes(job?.state);
  }, `job ${jobId} to end`, 20000);
  return job;
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();

/** A project with two commits, so the one sent at depth 1 has a parent the worker never gets. */
function fixtureRepo(root) {
  const repo = join(root, 'project');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'pool@example.invalid');
  git(repo, 'config', 'user.name', 'Pool Test');
  writeFileSync(join(repo, 'a.txt'), 'first words\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'one');
  writeFileSync(join(repo, 'a.txt'), 'original words\n');
  writeFileSync(join(repo, 'b.txt'), 'kept\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'two');
  return { repo, sha: git(repo, 'rev-parse', 'HEAD') };
}

/** The source as notes.md says the coordinator makes it: that one commit, depth 1, bundled as `refs/heads/job`. */
function bundleOf(root, repo, sha) {
  const bare = join(root, 'scratch.git');
  git(root, 'init', '-q', '--bare', bare);
  git(bare, 'fetch', '-q', '--depth', '1', `file://${repo}`, sha);
  git(bare, 'update-ref', 'refs/heads/job', sha);
  const file = join(root, 'job.bundle');
  git(bare, 'bundle', 'create', '-q', file, 'refs/heads/job');
  return readFileSync(file);
}

const repoState = repo => ({
  head: git(repo, 'rev-parse', 'HEAD'),
  status: git(repo, 'status', '--porcelain', '--ignored'),
  refs: git(repo, 'for-each-ref'),
  a: readFileSync(join(repo, 'a.txt'), 'utf8'),
});

const sink = () => {
  const sink = { text: '', write: chunk => { sink.text += chunk; return true; } };
  return sink;
};

test('init makes a private worker home with an identity and a pairing code kept only as its hash', async t => {
  const home = join(scratch(t), 'worker');

  const first = await init(home, '--tools', 'git,bun');

  assert.match(first.workerId, UUID);
  assert.match(first.name, MACHINE_NAME);
  assert.equal(first.home, home);
  assert.match(first.pairingCode, PAIRING_CODE);
  assert.equal(first.slots, 1);
  assert.deepEqual(first.tools, ['git', 'bun']);
  assert.equal(statSync(home).mode & 0o777, 0o700);
  const files = readdirSync(home).filter(name => statSync(join(home, name)).isFile());
  assert.ok(files.includes('worker.json'));
  for (const file of files) {
    assert.equal(statSync(join(home, file)).mode & 0o777, 0o600, file);
    assert.equal(readFileSync(join(home, file), 'utf8').includes(first.pairingCode), false, `${file} keeps the code itself`);
  }
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'worker.json'), 'utf8')).agent, { command: ['pi', '--print', '--mode', 'text', '--no-approve'] });

  const again = await init(home, '--slots', '3', '--name', 'build-box', '--model', 'some/model');
  assert.equal(again.workerId, first.workerId, 'the identity stays');
  assert.equal(again.pairingCode, null, 'a code is shown once');
  assert.equal(again.slots, 3);
  assert.equal(again.name, 'build-box');
  assert.equal(JSON.parse(readFileSync(join(home, 'worker.json'), 'utf8')).agent.model, 'some/model');

  const fresh = await init(home, '--new-code');
  assert.match(fresh.pairingCode, PAIRING_CODE);
  assert.notEqual(fresh.pairingCode, first.pairingCode);
  const coordinator = { id: newId(), token: newToken() };
  assert.equal((await op(home, { op: 'pair', coordinator, code: first.pairingCode })).code, 'bad-code', 'a new code retires the old one');

  const detected = await init(home, '--tools', 'detect');
  assert.ok(detected.tools.includes('bun') && detected.tools.includes('git'), JSON.stringify(detected.tools));

  for (const flags of [['--slots', '0'], ['--slots', 'two'], ['--name', 'Not A Name'], ['--agent', 'pi'], ['--agent', '[]'], ['--tools', 'g it'], ['--bogus'], ['--name']]) {
    const { code, stderr } = await worker(['init', '--home', home, ...flags]);
    assert.equal(code, 1, flags.join(' '));
    assert.ok(stderr.trim(), `${flags.join(' ')} says why`);
  }
  assert.equal(JSON.parse(readFileSync(join(home, 'worker.json'), 'utf8')).slots, 3, 'a refused change changes nothing');
});

test('the worker refuses to run as root and never takes a hobkin home for its own', async t => {
  const root = scratch(t);
  const home = join(root, 'worker');
  const output = sink();
  const errors = sink();

  assert.equal(await runWorkerCommand(['init', '--home', home], { output, errors, env: ENV, uid: 0 }), 1);
  assert.match(errors.text, /root/);
  assert.equal(existsSync(home), false);
  assert.equal(await runWorkerCommand(['op', '--home', home], { input: [], output, errors, env: ENV, uid: 0 }), 0, 'an op always answers');
  assert.equal(parseReply(output.text).code, 'root');
  assert.equal(existsSync(home), false);

  const hobkin = join(root, 'hobkin');
  mkdirSync(hobkin);
  const inside = sink();
  assert.equal(await runWorkerCommand(['init', '--home', join(hobkin, 'worker')], { output, errors: inside, env: { ...ENV, HOBKIN_HOME: hobkin } }), 1);
  assert.match(inside.text, /hobkin home/);
  assert.equal(await runWorkerCommand(['init', '--home', hobkin], { output, errors: inside, env: { ...ENV, HOBKIN_HOME: hobkin } }), 1);
  assert.deepEqual(readdirSync(hobkin), []);

  const named = join(root, 'named');
  const printed = sink();
  assert.equal(await runWorkerCommand(['init', '--tools', 'git'], { output: printed, errors, env: { ...ENV, HOBKIN_WORKER_HOME: named } }), 0);
  assert.equal(JSON.parse(printed.text).home, named);
  assert.ok(existsSync(join(named, 'worker.json')));
});

test('pairing takes its code once, binds one coordinator, and every later request needs its token', async t => {
  const root = scratch(t);
  const home = join(root, 'worker');
  const nobody = join(root, 'nobody');
  mkdirSync(nobody);
  assert.equal((await op(nobody, { op: 'hello' })).code, 'not-initialized');
  assert.equal((await op(join(root, 'missing'), { op: 'hello' })).code, 'not-initialized');
  assert.deepEqual(readdirSync(nobody), [], 'a request makes no worker');
  assert.equal(existsSync(join(root, 'missing')), false);

  const { pairingCode, workerId, name } = await init(home, '--tools', 'git');
  const mac = { id: newId(), token: newToken() };
  const other = { id: newId(), token: newToken() };

  const hello = await op(home, { op: 'hello' });
  assert.equal(hello.ok, true);
  assert.deepEqual(hello.worker, { id: workerId, name });
  assert.equal(hello.open, true);
  assert.equal(hello.paired, false);
  assert.equal(hello.hobkin, HOBKIN_VERSION);
  assert.equal(hello.uid, process.getuid());
  assert.equal(hello.platform, process.platform);
  assert.equal(hello.arch, process.arch);
  assert.equal(typeof hello.hostname, 'string');
  assert.equal(typeof hello.user, 'string');
  assert.deepEqual(hello.tools, ['git']);
  assert.equal(hello.slots, 1);
  assert.equal('jobs' in hello || 'job' in hello, false, 'hello never carries job data');

  const wrong = `${pairingCode[0] === 'A' ? 'B' : 'A'}${pairingCode.slice(1)}`;
  assert.equal((await op(home, { op: 'pair', coordinator: mac, code: wrong })).code, 'bad-code');
  const paired = await op(home, { op: 'pair', coordinator: mac, code: pairingCode });
  assert.equal(paired.ok, true);
  assert.equal(paired.paired, true);
  assert.equal(paired.open, false);
  assert.equal(paired.worker.id, workerId);
  assert.equal(readFileSync(join(home, 'pairing.json'), 'utf8').includes(mac.token), false, 'the token is kept only as its hash');
  assert.equal((await op(home, { op: 'pair', coordinator: other, code: pairingCode })).code, 'already-paired');
  assert.equal((await op(home, { op: 'pair', coordinator: mac, code: pairingCode })).code, 'already-paired', 'pairing again needs --reset');
  assert.equal((await op(home, { op: 'hello', coordinator: { id: mac.id } })).paired, true);
  const stranger = await op(home, { op: 'hello', coordinator: { id: other.id } });
  assert.equal(stranger.paired, false);
  assert.equal(stranger.open, false);

  assert.equal((await raw(home, { op: 'list', coordinator: { id: mac.id } })).code, 'bad-request', 'the token is required');
  assert.equal((await op(home, { op: 'list', coordinator: { id: mac.id, token: newToken() } })).code, 'unpaired');
  assert.equal((await op(home, { op: 'list', coordinator: other })).code, 'unpaired');
  assert.equal((await op(home, { op: 'status', coordinator: other, jobId: newJobId() })).code, 'unpaired');
  assert.deepEqual((await op(home, { op: 'list', coordinator: mac })).jobs, []);

  assert.equal((await op(home, { op: 'unpair', coordinator: other })).code, 'unpaired');
  assert.equal((await op(home, { op: 'unpair', coordinator: mac })).ok, true);
  assert.equal((await op(home, { op: 'list', coordinator: mac })).code, 'unpaired', 'an unpaired coordinator gets nothing');
  assert.equal((await op(home, { op: 'pair', coordinator: other, code: pairingCode })).code, 'bad-code', 'a used code pairs nobody');

  const { pairingCode: second } = await init(home, '--new-code');
  assert.equal((await op(home, { op: 'pair', coordinator: other, code: second })).ok, true);
  const refused = await worker(['init', '--home', home, '--new-code']);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--reset/);
  const { pairingCode: third, workerId: kept } = await init(home, '--reset');
  assert.equal(kept, workerId, 'a reset keeps the identity');
  assert.equal((await op(home, { op: 'list', coordinator: other })).code, 'unpaired', 'a reset forgets the coordinator');
  assert.equal((await op(home, { op: 'pair', coordinator: mac, code: third })).ok, true);
  assert.deepEqual((await op(home, { op: 'list', coordinator: mac })).jobs, []);
});

test('an accepted job runs once in a runner of its own, and its result reads the same every time', async t => {
  const { home, coordinator } = await pairedWorker(t);
  const job = jobOf('Say where you are.\nPOOL-TEST: report\n');

  const accepted = await accept(home, coordinator, job);

  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.duplicate, false);
  assert.equal(accepted.receipt.jobId, job.id);
  assert.equal(accepted.receipt.state, 'accepted');
  assert.ok(Date.parse(accepted.receipt.acceptedAt));
  const folder = join(home, 'jobs', job.id);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  assert.equal(statSync(join(folder, 'brief.md')).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(folder, 'brief.md'), 'utf8'), job.brief);

  const ended = await untilEnded(home, coordinator, job.id);
  assert.equal(ended.state, 'finished');
  assert.equal(ended.executions, 1);
  assert.ok(Date.parse(ended.startedAt) <= Date.parse(ended.endedAt));
  assert.equal(JSON.stringify(ended).includes('revision=none'), false, 'a status never carries the report');

  const first = await op(home, { op: 'result', coordinator, jobId: job.id });
  const second = await op(home, { op: 'result', coordinator, jobId: job.id });
  assert.deepEqual(second, first);
  assert.equal(first.result.outcome, 'finished');
  assert.match(first.result.text, new RegExp(`revision=none job=${job.id} cwd=\\S*/jobs/${job.id}/workspace$`));
  assert.equal(first.result.error, null);
  assert.equal(first.result.patch, null);
  assert.equal(first.job.state, 'finished');

  const listed = (await op(home, { op: 'list', coordinator })).jobs;
  assert.deepEqual(listed.map(({ id, state, executions }) => ({ id, state, executions })), [{ id: job.id, state: 'finished', executions: 1 }]);
  assert.equal((await op(home, { op: 'status', coordinator, jobId: newJobId() })).code, 'unknown-job');
  assert.equal((await op(home, { op: 'result', coordinator, jobId: newJobId() })).code, 'unknown-job');
});

test('the same job id again returns its receipt and never runs it a second time', async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const count = join(root, 'count');
  const release = join(root, 'release');
  const job = jobOf(`POOL-TEST: count ${count}\nPOOL-TEST: wait ${release}\n`);

  const first = await accept(home, coordinator, job);
  assert.equal(first.ok, true, JSON.stringify(first));
  await until(() => existsSync(count), 'the agent to start');
  const junk = Buffer.from('not a bundle');
  const again = await accept(home, coordinator, { ...job, brief: 'POOL-TEST: report\n', revision: 'a'.repeat(40) }, junk);

  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.duplicate, true);
  assert.equal(again.receipt.jobId, job.id);
  assert.equal(again.receipt.acceptedAt, first.receipt.acceptedAt);
  assert.equal(existsSync(join(home, 'jobs', job.id, 'input.bundle')), false, 'a duplicate brings nothing new');
  assert.equal(readFileSync(join(home, 'jobs', job.id, 'brief.md'), 'utf8'), job.brief);

  writeFileSync(release, '');
  const ended = await untilEnded(home, coordinator, job.id);
  assert.equal(ended.state, 'finished');
  const late = await accept(home, coordinator, job);
  assert.equal(late.duplicate, true);
  assert.equal(late.receipt.state, 'finished');
  await sleep(300);
  assert.deepEqual(readFileSync(count, 'utf8').trim().split('\n'), [job.id]);
  assert.equal((await op(home, { op: 'status', coordinator, jobId: job.id })).job.executions, 1);
});

test('a full worker refuses with no-slot, a job needing a tool it lacks with missing-tools, and a revision without its source', async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const release = join(root, 'release');
  const count = join(root, 'count');
  const holder = jobOf(`POOL-TEST: wait ${release}\n`);
  assert.equal((await accept(home, coordinator, holder)).ok, true);

  const next = jobOf(`POOL-TEST: count ${count}\n`);
  assert.equal((await accept(home, coordinator, next)).code, 'no-slot');
  const lacking = await accept(home, coordinator, jobOf('Build it.', { tools: ['git', 'cargo-nightly'] }));
  assert.equal(lacking.code, 'missing-tools');
  assert.deepEqual(lacking.missing, ['cargo-nightly']);
  assert.match(lacking.message, /cargo-nightly/);
  assert.equal((await accept(home, coordinator, jobOf('Fix it.', { revision: 'a'.repeat(40) }))).code, 'bad-request');
  assert.equal((await op(home, { op: 'result', coordinator, jobId: holder.id })).code, 'not-ended');

  writeFileSync(release, '');
  await untilEnded(home, coordinator, holder.id);
  assert.equal((await accept(home, coordinator, next)).ok, true, 'the freed slot takes the job it refused');
  await untilEnded(home, coordinator, next.id);
  assert.equal(readFileSync(count, 'utf8').trim(), next.id);
  assert.deepEqual((await op(home, { op: 'list', coordinator })).jobs.map(job => job.id).sort(), [holder.id, next.id].sort());
});

test('the agent runs in the job workspace with its session, model and effort, and the brief after a preamble', async t => {
  const script = `process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), job: process.env.HOBKIN_POOL_JOB,
    revision: process.env.HOBKIN_POOL_REVISION, cwd: process.cwd() }));\n`;
  const { home, coordinator } = await pairedWorker(t, { script, flags: ['--model', 'worker/model'] });
  const job = jobOf('Count the files.', { model: 'mac/model', effort: 'high' });

  assert.equal((await accept(home, coordinator, job)).ok, true);
  assert.equal((await untilEnded(home, coordinator, job.id)).state, 'finished');

  const seen = JSON.parse((await op(home, { op: 'result', coordinator, jobId: job.id })).result.text);
  const workspace = join(home, 'jobs', job.id, 'workspace');
  assert.deepEqual(seen.argv.slice(0, -1), ['--session', join(home, 'jobs', job.id, 'agent-session.jsonl'), '--model', 'worker/model', '--thinking', 'high']);
  const prompt = seen.argv.at(-1);
  assert.ok(prompt.includes(`Work only in ${workspace}.`), prompt);
  assert.match(prompt, /hobkin pool worker/);
  assert.match(prompt, /Never push, publish or deploy/);
  assert.match(prompt, /last reply is your report/);
  assert.ok(prompt.endsWith('\n\n## Task\n\nCount the files.'), prompt);
  assert.equal(seen.job, job.id);
  assert.equal(seen.revision, '');
  assert.ok(seen.cwd.endsWith(`/jobs/${job.id}/workspace`), seen.cwd);

  await init(home, '--model', '');
  const plain = jobOf('Count again.', { model: 'mac/model' });
  assert.equal((await accept(home, coordinator, plain)).ok, true);
  await untilEnded(home, coordinator, plain.id);
  const argv = JSON.parse((await op(home, { op: 'result', coordinator, jobId: plain.id })).result.text).argv;
  assert.deepEqual(argv.slice(0, -1), ['--session', join(home, 'jobs', plain.id, 'agent-session.jsonl'), '--model', 'mac/model'],
    'without a model of its own the worker runs the one the job names');
});

test('an agent that fails ends its job failed with the end of what it wrote to stderr', async t => {
  const { home, coordinator } = await pairedWorker(t);
  const job = jobOf('POOL-TEST: fail the disk is full\n');

  assert.equal((await accept(home, coordinator, job)).ok, true);

  const ended = await untilEnded(home, coordinator, job.id);
  assert.equal(ended.state, 'failed');
  assert.match(ended.error, /failed on purpose: the disk is full/);
  const { result } = await op(home, { op: 'result', coordinator, jobId: job.id });
  assert.equal(result.outcome, 'failed');
  assert.match(result.error, /code 3/);
  assert.match(result.error, /failed on purpose: the disk is full/);
});

test('a job at a revision runs on that commit and returns its edits as a patch, and its checkout stays as it was', async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const { repo, sha } = fixtureRepo(root);
  const before = repoState(repo);
  const bundle = bundleOf(root, repo, sha);
  const job = jobOf('POOL-TEST: report\nPOOL-TEST: edit a.txt changed words\n', { revision: sha, tools: ['git'] });

  const accepted = await accept(home, coordinator, job, bundle);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  const ended = await untilEnded(home, coordinator, job.id);
  assert.equal(ended.state, 'finished', JSON.stringify(ended));
  assert.equal(ended.revision, sha);

  const { result } = await op(home, { op: 'result', coordinator, jobId: job.id });
  assert.match(result.text, new RegExp(`revision=${sha} job=${job.id}`));
  assert.match(result.text, /edited a\.txt/);
  assert.equal(result.patch.base, sha);
  assert.deepEqual(result.patch.files, [{ status: 'M', path: 'a.txt' }]);
  assert.equal(result.patch.bytes, Buffer.byteLength(result.patch.text));
  assert.equal(result.patch.cut, undefined);

  const check = join(root, 'check');
  git(root, 'clone', '-q', repo, check);
  git(check, 'checkout', '-q', '--detach', sha);
  writeFileSync(join(root, 'result.patch'), result.patch.text);
  git(check, 'apply', '--index', join(root, 'result.patch'));
  assert.equal(readFileSync(join(check, 'a.txt'), 'utf8'), 'changed words\n');
  assert.equal(readFileSync(join(check, 'b.txt'), 'utf8'), 'kept\n');
  assert.equal(git(check, 'status', '--porcelain'), 'M  a.txt');
  assert.deepEqual(repoState(repo), before, 'the checkout the source came from is untouched');
});

test('a cancel stops a running job, and the stop is in its record once the agent has gone', async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const count = join(root, 'count');
  const never = join(root, 'never');
  const job = jobOf(`POOL-TEST: count ${count}\nPOOL-TEST: wait ${never}\n`);
  assert.equal((await accept(home, coordinator, job)).ok, true);
  await until(() => existsSync(count), 'the agent to start');
  const { runner } = (await readJobs(home))[job.id];

  const reply = await op(home, { op: 'cancel', coordinator, jobId: job.id });

  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.job.state, 'cancelled');
  assert.equal(reply.job.cancel.outcome, 'stopped');
  assert.ok(Date.parse(reply.job.cancel.requestedAt) <= Date.parse(reply.job.cancel.stoppedAt));
  assert.equal(reply.job.executions, 1);
  const { result } = await op(home, { op: 'result', coordinator, jobId: job.id });
  assert.equal(result.outcome, 'cancelled');
  assert.equal(result.patch, null);
  await until(() => !groupAlive(runner.pid), 'the runner to go');
  writeFileSync(never, '');
  await sleep(300);
  assert.deepEqual(readFileSync(count, 'utf8').trim().split('\n'), [job.id], 'nothing ran it again');
  assert.deepEqual((await op(home, { op: 'cancel', coordinator, jobId: job.id })).job.cancel, reply.job.cancel);
});

test('a cancel is confirmed only after an agent that takes its time to stop has exited', async t => {
  const script = `import { writeFileSync } from 'node:fs';
const [, ready, stopped] = /SLOW-STOP: (\\S+) (\\S+)/.exec(process.argv.at(-1));
process.on('SIGTERM', () => setTimeout(() => { writeFileSync(stopped, String(Date.now())); process.exit(0); }, 1000));
writeFileSync(ready, String(process.pid));
setInterval(() => {}, 1000);
`;
  const { root, home, coordinator } = await pairedWorker(t, { script });
  const ready = join(root, 'ready');
  const stopped = join(root, 'stopped');
  const job = jobOf(`SLOW-STOP: ${ready} ${stopped}\n`);
  assert.equal((await accept(home, coordinator, job)).ok, true);
  await until(() => existsSync(ready), 'the agent to start');

  const reply = await op(home, { op: 'cancel', coordinator, jobId: job.id });

  assert.equal(reply.job.state, 'cancelled', JSON.stringify(reply));
  assert.ok(existsSync(stopped), 'the agent had exited before the stop was confirmed');
  assert.ok(Date.parse(reply.job.cancel.stoppedAt) >= Number(readFileSync(stopped, 'utf8')));
  assert.equal((await op(home, { op: 'result', coordinator, jobId: job.id })).result.outcome, 'cancelled', 'its exit code does not make it finished');
});

test('an agent that ignores the stop is killed, and until it is gone the cancel stays unconfirmed', async t => {
  const script = `import { writeFileSync } from 'node:fs';
const [, ready] = /DEAF: (\\S+)/.exec(process.argv.at(-1));
process.on('SIGTERM', () => {});
writeFileSync(ready, String(process.pid));
setInterval(() => {}, 1000);
`;
  const { root, home, coordinator } = await pairedWorker(t, { script });
  const ready = join(root, 'ready');
  const job = jobOf(`DEAF: ${ready}\n`);
  assert.equal((await accept(home, coordinator, job)).ok, true);
  await until(() => existsSync(ready), 'the agent to start');
  const agent = Number(readFileSync(ready, 'utf8'));

  const reply = await op(home, { op: 'cancel', coordinator, jobId: job.id });

  assert.equal(reply.ok, true);
  assert.equal(reply.job.state, 'running', 'not confirmed while the agent runs');
  assert.ok(reply.job.cancel.requestedAt);
  assert.equal(reply.job.cancel.stoppedAt, null);
  const ended = await untilEnded(home, coordinator, job.id);
  assert.equal(ended.state, 'cancelled');
  assert.ok(ended.cancel.stoppedAt);
  assert.throws(() => process.kill(agent, 0), { code: 'ESRCH' });
});

test('a cancel after the job ended says so, and says it once', async t => {
  const { home, coordinator } = await pairedWorker(t);
  const job = jobOf('POOL-TEST: report\n');
  assert.equal((await accept(home, coordinator, job)).ok, true);
  await untilEnded(home, coordinator, job.id);

  const first = await op(home, { op: 'cancel', coordinator, jobId: job.id });
  const second = await op(home, { op: 'cancel', coordinator, jobId: job.id });

  assert.equal(first.job.state, 'finished');
  assert.equal(first.job.cancel.outcome, 'already-ended');
  assert.ok(first.job.cancel.requestedAt);
  assert.deepEqual(second.job.cancel, first.job.cancel);
  assert.equal((await op(home, { op: 'result', coordinator, jobId: job.id })).result.outcome, 'finished');
  assert.equal((await op(home, { op: 'cancel', coordinator, jobId: newJobId() })).code, 'unknown-job');
});

test('a runner killed outright leaves its job interrupted, and nothing runs it again', async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const count = join(root, 'count');
  const release = join(root, 'release');
  const job = jobOf(`POOL-TEST: count ${count}\nPOOL-TEST: wait ${release}\n`);
  assert.equal((await accept(home, coordinator, job)).ok, true);
  await until(() => existsSync(count), 'the agent to start');
  const { runner } = (await readJobs(home))[job.id];

  process.kill(-runner.pid, 'SIGKILL');
  await until(() => !groupAlive(runner.pid), 'the runner and its agent to go');

  const { job: status } = await op(home, { op: 'status', coordinator, jobId: job.id });
  assert.equal(status.state, 'interrupted');
  assert.equal(status.error, 'The worker stopped before the job ended. It was not run again.');
  assert.equal(status.executions, 1);
  assert.ok(status.endedAt);
  const { result } = await op(home, { op: 'result', coordinator, jobId: job.id });
  assert.equal(result.outcome, 'interrupted');
  assert.equal(result.text, '');
  writeFileSync(release, '');
  await sleep(300);
  assert.equal((await accept(home, coordinator, job)).receipt.state, 'interrupted');
  assert.deepEqual(readFileSync(count, 'utf8').trim().split('\n'), [job.id], 'nothing ran it again');
  assert.equal((await op(home, { op: 'status', coordinator, jobId: job.id })).job.executions, 1);
});
