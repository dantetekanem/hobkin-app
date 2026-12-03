import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { abandonLanding, landPacket } from '../src/cli/ludicrous/packet-land.mjs';
import { git, repository } from './helpers/work-fixture.mjs';
import { write } from './helpers/ludicrous.mjs';

const trail = '_specs/ludicrous/trails/api/api-1.md';
const attempt = 'job-0123456789ab';
const evidence = `# api-1 Add a route\n\nPacket-Attempt: ${attempt}\n\n## Did\nAdded a route.\n\n## Tests\nThe local leader should run the route test.\n`;

function fixture(t, make = f => write(f, 'app.txt', 'two\n')) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'packet-landing-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const folder = repository(base, 'project');
  const branch = 'ludicrous/harbor';
  git(folder, 'switch', '-qc', branch);
  const revision = git(folder, 'rev-parse', 'HEAD');
  // Produce an untrusted worker proposal using a private index. Nothing below runs an agent.
  write(folder, trail, evidence);
  make(folder);
  git(folder, 'add', '-A');
  const body = execFileSync('git', ['diff', '--cached', '--binary', '--no-renames'], { cwd: folder });
  const file = join(base, 'result.patch');
  writeFileSync(file, body);
  git(folder, 'reset', '--hard', revision);
  const spec = { folder, branch, revision, area: 'api', packet: 'api-1', paths: ['app.txt'], attempt };
  const patch = { base: revision, bytes: body.length, file, files: [{ path: 'app.txt' }] };
  let receipt = null;
  return { base, folder, branch, revision, spec, patch, land: (overrides = {}) => landPacket({ ...spec, patch, receipt,
    remember: value => { receipt = value; }, authorize: () => {}, ...overrides }), receipt: () => receipt };
}

test('a remote packet lands only its Git-verified changes and trail beside intervening work, once', async t => {
  const f = fixture(t);
  write(f.folder, 'leader.txt', 'landed later\n');
  git(f.folder, 'add', 'leader.txt'); git(f.folder, 'commit', '-qm', 'Leader update');
  const head = git(f.folder, 'rev-parse', 'HEAD');
  write(f.folder, 'other.txt', 'staged\n'); git(f.folder, 'add', 'other.txt'); write(f.folder, 'other.txt', 'working\n');
  const commit = await f.land();
  assert.equal(git(f.folder, 'rev-parse', `${commit}^`), head);
  assert.deepEqual(git(f.folder, 'diff', '--name-only', head, commit).split('\n'), [trail, 'app.txt']);
  assert.match(git(f.folder, 'show', '-s', '--format=%B', commit), /Packet: api-1\n/);
  assert.equal(readFileSync(join(f.folder, 'app.txt'), 'utf8'), 'two\n');
  assert.equal(readFileSync(join(f.folder, trail), 'utf8'), evidence);
  assert.equal(git(f.folder, 'status', '--porcelain'), 'AM other.txt');
  assert.equal(await f.land(), commit, 'restart after committing but before recording done');
  assert.equal(git(f.folder, 'rev-parse', 'HEAD'), commit);
});

test('competing disjoint packets retry on the new branch head without replaying either change', async t => {
  const f = fixture(t);
  const second = { ...f.spec, packet: 'api-2', attempt: 'job-fedcba987654', paths: ['other.ts'] };
  write(f.folder, 'other.ts', 'new file\n');
  write(f.folder, trail.replace('api-1', 'api-2'), evidence.replace('api-1', 'api-2').replace(attempt, second.attempt));
  git(f.folder, 'add', '-A');
  const file = join(f.base, 'second.patch');
  const body = execFileSync('git', ['diff', '--cached', '--binary'], { cwd: f.folder });
  writeFileSync(file, body); git(f.folder, 'reset', '--hard', f.revision);
  const commits = await Promise.all([f.land(), landPacket({ ...second, patch: { base: f.revision, bytes: body.length, file },
    authorize: () => {}, remember: () => {} })]);
  assert.equal(new Set(commits).size, 2);
  assert.equal(git(f.folder, 'rev-list', '--count', `${f.revision}..HEAD`), '2');
  assert.equal(git(f.folder, 'status', '--porcelain'), '');
  assert.equal(readFileSync(join(f.folder, 'other.ts'), 'utf8'), 'new file\n');
});

test('the exact journal recovers a crash after checkout/index write, or safely unwinds on Stop', async t => {
  for (const stop of [false, true]) {
    const f = fixture(t);
    const commit = await f.land();
    const receipt = f.receipt();
    // A process died between applying to checkout/index and committing the prepared branch transaction.
    git(f.folder, 'update-ref', `refs/heads/${f.branch}`, receipt.parent, commit);
    if (stop) {
      assert.equal(await abandonLanding({ ...f.spec, receipt, patch: f.patch }), null);
      assert.equal(git(f.folder, 'rev-parse', 'HEAD'), f.revision);
      assert.equal(readFileSync(join(f.folder, 'app.txt'), 'utf8'), 'one\n');
    } else {
      assert.equal(await f.land(), commit);
      assert.equal(git(f.folder, 'rev-parse', 'HEAD'), commit);
      assert.equal(readFileSync(join(f.folder, 'app.txt'), 'utf8'), 'two\n');
    }
    assert.equal(git(f.folder, 'status', '--porcelain'), '');
  }
});

test('the branch stays locked through the checkout comparison, including an edit made after patch validation', async t => {
  const f = fixture(t);
  let checks = 0;
  await assert.rejects(f.land({ authorize() {
    if (++checks !== 2) return;
    write(f.folder, 'app.txt', 'local in flight\n');
  } }), /staged|uncommitted/);
  assert.equal(git(f.folder, 'rev-parse', 'HEAD'), f.revision);
  assert.equal(readFileSync(join(f.folder, 'app.txt'), 'utf8'), 'local in flight\n');
});

test('a forged file list cannot land outside the packet; a wrong attempt, unsafe mode, or truncated result cannot land', async t => {
  for (const [name, make, update] of [
    ['outside', f => write(f, 'another.ts', 'not mine'), {}],
    ['control', f => write(f, '_specs/api/spec.md', 'tamper'), {}],
    ['symlink', f => { rmSync(join(f, 'app.txt')); symlinkSync('other.txt', join(f, 'app.txt')); }, {}],
    ['wrong trail', f => write(f, trail, evidence.replace(attempt, 'old attempt')), {}],
    ['changed bytes', undefined, { sha256: 'f'.repeat(64) }], ['cut', undefined, { cut: true }], ['wrong base', undefined, { base: '0'.repeat(40) }], ['wrong bytes', undefined, { bytes: 1 }],
  ]) {
    const f = fixture(t, make);
    await assert.rejects(f.land({ patch: { ...f.patch, ...update } }), undefined, name);
    assert.equal(git(f.folder, 'rev-parse', 'HEAD'), f.revision, name);
    assert.equal(git(f.folder, 'status', '--porcelain'), '', name);
  }
});

test('an overlapping commit, staged edit, dirty file, or withdrawn grant leaves the checkout untouched', async t => {
  for (const scenario of ['committed', 'staged', 'dirty', 'withdrawn']) {
    const f = fixture(t);
    write(f.folder, 'app.txt', 'local\n');
    if (['staged', 'committed'].includes(scenario)) git(f.folder, 'add', 'app.txt');
    if (scenario === 'committed') git(f.folder, 'commit', '-qm', 'owned path moved');
    if (scenario === 'withdrawn') git(f.folder, 'restore', 'app.txt');
    const before = git(f.folder, 'status', '--porcelain');
    const head = git(f.folder, 'rev-parse', 'HEAD');
    await assert.rejects(f.land(scenario === 'withdrawn' ? { authorize: () => { throw Error('Stopped.'); } } : {}));
    assert.equal(git(f.folder, 'rev-parse', 'HEAD'), head);
    assert.equal(git(f.folder, 'status', '--porcelain'), before);
    assert.equal(existsSync(join(f.folder, trail)), false);
  }
});
