import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLink } from '../src/cli/pool/link.mjs';
import { submitJob, tickPool } from '../src/cli/pool/coordinator.mjs';
import { allowProject, pairMachine } from '../src/cli/pool/machines.mjs';
import { JOB_FILES, initWorker, readJobs as workerJobs } from '../src/cli/pool/worker-home.mjs';
import { UUID, newId, newJobId } from '../src/cli/pool/protocol.mjs';
import { readJob } from '../src/cli/pool/jobs.mjs';

const workerMain = fileURLToPath(new URL('./fixtures/pool-profile-worker.mjs', import.meta.url));
async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-worker-process-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'worker'), root = join(base, 'mac'), cwd = join(base, 'source'), briefFile = join(base, 'brief');
  mkdirSync(join(cwd, 'sub'), { recursive: true }); writeFileSync(join(cwd, 'sub', 'committed.txt'), 'at R');
  const env = { HOME: base, TMPDIR: base, PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', PI_OFFLINE: '1' };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '--template='); git('add', '.'); git('-c', 'user.email=worker@test.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const worker = await initWorker(home, { name: 'box' });
  const transport = createLink({ workerMain, env }), sent = [];
  const link = { async call(machine, header, source) {
    if (header.job) sent.push({ op: header.op, source: Boolean(source), job: header.job });
    return transport.call(machine, header, source);
  } };
  const paired = await pairMachine(root, { name: 'box', link: { kind: 'local', home }, code: worker.pairingCode }, { link });
  allowProject(root, 'box', cwd);
  const spec = { pin: 'box', expectedWorkerId: paired.workerId, expectedPairedAt: paired.pairedAt, expectedPairingId: paired.pairingId,
    expectedProject: cwd, briefFile, cwd, revision, model: 'openai/gpt-4.1', effort: 'off' };
  async function execute(brief, profile, options) {
    writeFileSync(briefFile, brief);
    const { job } = submitJob(root, { ...spec, id: newJobId(), profile }, options);
    for (let i = 0; i < 2; i++) {
      const result = await tickPool({ root, link, pollMs: 0, onEnd: () => assert.fail('Unexpected generic report delivery') });
      assert.equal(result.faults, undefined, JSON.stringify(result));
    }
    return readJob(root, job.id);
  }
  return { execute, root, home, cwd, paired, sent, git };
}

test('the selected worker process keeps real Pi history and uncommitted edits across turns on the original checkout', async t => {
  const f = await fixture(t), profile = { kind: 'durable-chat-v1', thread: newId(), turn: 1, relativeCwd: 'sub' };
  const nonce = `n${newId().replaceAll('-', '')}`;
  const first = await f.execute(`Please remember ${nonce}`, profile);
  assert.equal(first.state, 'finished', JSON.stringify(first.result ?? first.reason));
  assert.match(first.result.text, new RegExp(`Saved ${nonce} on worker pid`));
  assert.match(first.profileReceipt.sessionId, UUID); assert.equal(first.patch, null);
  writeFileSync(join(f.cwd, 'mac-only'), 'not committed or sent');
  const next = await f.execute('Recall my first answer and check the saved file.', { ...profile, turn: 2 });
  assert.equal(next.state, 'finished', JSON.stringify(next.result ?? next.reason));
  assert.match(next.result.text, new RegExp(`recalled ${nonce} and read it`));
  assert.equal(first.profileReceipt.sessionId, next.profileReceipt.sessionId);
  assert.notEqual(first.result.text.match(/pid (\d+)/)[1], next.result.text.match(/pid (\d+)/)[1]);
  assert.equal(next.profileReceipt.workerId, f.paired.workerId); assert.equal(next.executions, 1);
  assert.deepEqual(f.sent.map(({ op, source }) => [op, source]), [['accept-profile', true], ['accept-profile', false]]);
  assert.doesNotMatch(f.sent[1].job.brief, new RegExp(nonce));
  assert.equal(f.git('status', '--porcelain'), '?? mac-only');
  const prior = (await workerJobs(f.home))[first.id];
  const thread = join(f.home, 'threads', prior.coordinator, prior.pairingId, profile.thread);
  assert.equal(existsSync(join(thread, 'workspace', 'mac-only')), false);
  assert.equal(readFileSync(join(thread, 'workspace', 'sub', 'kept.txt'), 'utf8'), nonce);
  rmSync(join(thread, JOB_FILES.session));
  const missing = await f.execute('Try one more turn.', { ...profile, turn: 3 });
  assert.equal(missing.state, 'failed'); assert.equal(existsSync(join(thread, JOB_FILES.session)), false);
  const stale = await f.execute('Never restart a missing session.', { ...profile, turn: 2 });
  assert.equal(stale.state, 'refused');
});

test('an authorized leaf gets a distinct worker Pi session with a signed parent result and no child-launch tool', async t => {
  const f = await fixture(t);
  const job = await f.execute('Complete the delegated task.', { kind: 'owned-subagent-v1' }, { authorizeDispatch: () => true });
  assert.equal(job.state, 'finished', JSON.stringify(job));
  assert.equal(job.profileReceipt.workerId, f.paired.workerId); assert.equal(job.profileReceipt.fingerprint, job.fingerprint);
  assert.match(job.profileReceipt.sessionId, UUID); assert.match(job.result.text, /Leaf runner \d+ completed/);
  const transcript = readFileSync(join(f.home, 'jobs', job.id, JOB_FILES.session), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(transcript.flatMap(line => line.message?.toolsAdded?.map(tool => tool.name) ?? []).sort(), ['workspace_list', 'workspace_read', 'workspace_write']);
});
