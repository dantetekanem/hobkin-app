import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeBundle, projectOf, resolveRevision, uncommittedIn } from '../src/cli/pool/source.mjs';

// The fixture's own git runs without the user's global settings or hooks; the code under test runs git as it would.
const FIXTURE_ENV = {
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: FIXTURE_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const scratch = t => {
  const folder = mkdtempSync(join(tmpdir(), 'hobkin-pool-source-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};

/** A checkout with an upstream: four commits, three of them pushed to a bare repository its main branch tracks, and work in progress. */
function fixture(t) {
  const base = scratch(t);
  const up = join(base, 'up.git');
  const work = join(base, 'work');
  git(base, 'init', '-q', '--bare', '-b', 'main', up);
  git(base, 'init', '-q', '-b', 'main', work);
  const commit = (file, text, message) => {
    writeFileSync(join(work, file), text);
    git(work, 'add', file);
    git(work, 'commit', '-q', '-m', message);
    return git(work, 'rev-parse', 'HEAD');
  };
  const one = commit('a.txt', 'one\n', 'one');
  const two = commit('b.txt', 'two\n', 'two');
  git(work, 'tag', '-a', 'v2', '-m', 'v2');
  const three = commit('a.txt', 'three\n', 'three');
  git(work, 'remote', 'add', 'origin', up);
  git(work, 'push', '-q', '-u', 'origin', 'main');
  const four = commit('a.txt', 'four\n', 'four, not pushed');
  mkdirSync(join(work, 'sub'));
  writeFileSync(join(work, 'a.txt'), 'changed\n');
  writeFileSync(join(work, 'my notes.txt'), 'untracked\n');
  writeFileSync(join(work, 'd.txt'), 'staged\n');
  git(work, 'add', 'd.txt');
  return { base, up, work, one, two, three, four };
}

/** Everything about the checkout and its upstream a bundle must leave as it was, read without taking git's optional locks. */
function snapshot({ work, up }) {
  const dotGit = join(work, '.git');
  return {
    status: git(work, '--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=all'),
    refs: git(work, 'for-each-ref', '--format=%(refname) %(objectname)'),
    head: readFileSync(join(dotGit, 'HEAD'), 'utf8'),
    config: readFileSync(join(dotGit, 'config'), 'utf8'),
    index: sha256(readFileSync(join(dotGit, 'index'))),
    entries: readdirSync(dotGit).sort(),
    files: ['a.txt', 'b.txt', 'd.txt', 'my notes.txt'].map(file => readFileSync(join(work, file), 'utf8')),
    upstreamRefs: git(up, 'for-each-ref', '--format=%(refname) %(objectname)'),
    upstreamConfig: readFileSync(join(up, 'config'), 'utf8'),
  };
}

test('a project is the real path of its checkout top folder, or of the folder itself outside git', t => {
  const { base, work } = fixture(t);
  const top = realpathSync(work);
  symlinkSync(work, join(base, 'linked'));
  const plain = join(base, 'plain');
  mkdirSync(plain);

  assert.deepEqual(projectOf(join(work, 'sub')), { key: top, top, git: true });
  assert.deepEqual(projectOf(join(base, 'linked', 'sub')), { key: top, top, git: true });
  assert.deepEqual(projectOf(plain), { key: realpathSync(plain), top: realpathSync(plain), git: false });
  assert.throws(() => projectOf(join(base, 'missing')), /missing/);
});

test('a revision resolves to its whole commit name, and what is not a commit is refused', t => {
  const { base, work, two, three } = fixture(t);

  assert.equal(resolveRevision(work, 'HEAD~1'), three);
  assert.equal(resolveRevision(work, two.slice(0, 9)), two);
  assert.equal(resolveRevision(work, 'v2'), two, 'a tag gives its commit');
  assert.throws(() => resolveRevision(work, 'no-such-branch'), /no-such-branch is not a commit/);
  assert.throws(() => resolveRevision(work, 'HEAD^{tree}'), /is not a commit/);
  assert.throws(() => resolveRevision(work, `--output=${join(base, 'written')}`), /is not a commit/);
  assert.equal(existsSync(join(base, 'written')), false, 'an option is never passed to git as one');
});

test('the uncommitted files are named: changed, staged and untracked, spaces and all', t => {
  const { work } = fixture(t);

  assert.deepEqual(uncommittedIn(work).sort(), ['a.txt', 'd.txt', 'my notes.txt']);
});

test('a bundle of a commit behind HEAD checks out in a fresh repository that marks it shallow, and the checkout and its upstream stay byte for byte', async t => {
  const fixtureRepo = fixture(t);
  const { work, two } = fixtureRepo;
  const tmp = scratch(t);
  const before = snapshot(fixtureRepo);

  const bundle = await makeBundle({ top: work, revision: two, tmp });

  assert.ok(bundle.file.startsWith(tmp), 'made under the folder it was given');
  const bytes = readFileSync(bundle.file);
  assert.equal(bundle.bytes, bytes.length);
  assert.equal(bundle.sha256, sha256(bytes));
  const fresh = join(scratch(t), 'fresh');
  git(tmp, 'init', '-q', fresh);
  writeFileSync(join(fresh, '.git', 'shallow'), `${two}\n`);
  git(fresh, 'fetch', '-q', bundle.file, 'refs/heads/job:refs/heads/job');
  git(fresh, 'checkout', '-q', '--detach', two);
  assert.equal(git(fresh, 'rev-parse', 'HEAD'), two);
  assert.equal(readFileSync(join(fresh, 'a.txt'), 'utf8'), 'one\n');
  assert.equal(readFileSync(join(fresh, 'b.txt'), 'utf8'), 'two\n');
  assert.equal(git(fresh, 'rev-list', '--count', 'HEAD'), '1', 'one commit travels, not its history');

  assert.deepEqual(snapshot(fixtureRepo), before);
  bundle.cleanup();
  assert.deepEqual(readdirSync(tmp), [], 'nothing is left behind');
});

test('a commit the checkout does not have makes no bundle and leaves nothing behind', async t => {
  const { work } = fixture(t);
  const tmp = scratch(t);

  await assert.rejects(makeBundle({ top: work, revision: 'f'.repeat(40), tmp }), /could not be fetched/);
  assert.deepEqual(readdirSync(tmp), []);
  assert.ok(statSync(work).isDirectory());
});
