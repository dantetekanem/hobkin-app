import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { treeAt } from '../src/cli/work/clean-tree.mjs';
import { paths } from '../src/cli/work/store.mjs';
import { branched, commit, git, repository } from './helpers/work-fixture.mjs';

/** A project in a repository of its own, and Hobkin's home beside it. */
function project(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-clean-tree-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  return { base, root, repo: repository(base, 'api'), tree: join(paths(root, 'api').trees, 'suite') };
}

const checkOut = ({ root, repo }, at = 'HEAD') => treeAt(root, 'api', repo, git(repo, 'rev-parse', at), { name: 'suite' });
const settingsOf = repo => readFileSync(join(repo, '.git', 'config'), 'utf8');
const refsOf = repo => git(repo, 'for-each-ref');

test('what a check does to its repository stays in it: the user\'s settings, branches and tags are as they were', async t => {
  const h = project(t);
  git(h.repo, 'tag', 'v1');
  git(h.repo, 'branch', 'other');
  git(h.repo, 'remote', 'add', 'origin', 'https://github.invalid/the-user/api.git');
  const before = [settingsOf(h.repo), refsOf(h.repo)];
  const tree = await checkOut(h);
  assert.equal(tree, h.tree);

  // As a release script does, one that ignores what is not there.
  const script = [
    'git config user.name "CI Bot"', 'git config user.email ci@example.invalid', 'git config --unset-all remote.origin.url',
    'git tag -d v1', 'git branch -D other', 'git tag v2', 'git commit -q --allow-empty -m "A release"', 'git gc -q --prune=now',
  ].map(line => `${line} || true`).join('\n');
  execFileSync('/bin/sh', ['-c', script], { cwd: tree, stdio: 'ignore' });

  assert.equal(git(tree, 'config', 'user.name'), 'CI Bot');
  assert.equal(git(tree, 'tag'), 'v2');
  assert.deepEqual([settingsOf(h.repo), refsOf(h.repo)], before);
  assert.equal(git(tree, 'remote'), '', 'it has nowhere to push to');
  assert.equal(git(h.repo, 'fsck', '--no-progress'), '');
  assert.equal(git(h.repo, 'worktree', 'list').split('\n').length, 1, 'the user\'s repository lists only their own folder');
});

test('no hook runs for it, neither one the commit brings nor the user\'s own', async t => {
  const h = project(t);
  const ran = join(h.base, 'ran.txt');
  const hook = (folder, word) => {
    mkdirSync(folder, { recursive: true });
    for (const name of ['post-checkout', 'post-commit', 'reference-transaction']) {
      writeFileSync(join(folder, name), `#!/bin/sh\necho ${word} >> '${ran}'\n`);
      chmodSync(join(folder, name), 0o755);
    }
  };
  // The repository runs the hooks in its own files, as many do, so a commit can bring one.
  hook(join(h.repo, '.githooks'), 'brought');
  git(h.repo, 'add', '--all');
  git(h.repo, 'commit', '-q', '-m', 'Bring a hook');
  git(h.repo, 'config', 'core.hooksPath', '.githooks');
  await checkOut(h);
  assert.equal(existsSync(ran), false);

  git(h.repo, 'config', '--unset', 'core.hooksPath');
  hook(join(h.repo, '.git', 'hooks'), 'theirs');
  const tree = await checkOut(h);
  assert.equal(existsSync(ran), false);
  assert.deepEqual(readdirSync(tree).sort(), ['.git', '.githooks', 'app.txt']);
});

test('it holds the commit and nothing else, whatever the check before left in it', async t => {
  const h = project(t);
  commit(h.repo, '.gitignore', 'out/\n');
  branched(h.repo, 'next', 'next.txt', 'next\n');
  const tree = await checkOut(h);
  mkdirSync(join(tree, 'out'));
  writeFileSync(join(tree, 'out', 'kept.txt'), 'ignored\n');
  writeFileSync(join(tree, 'new.txt'), 'untracked\n');
  writeFileSync(join(tree, 'app.txt'), 'changed\n');
  // Git no longer looks at a file it was told to take as it is, so a reset would leave this one changed.
  git(tree, 'update-index', '--assume-unchanged', 'app.txt');
  writeFileSync(join(tree, '.git', 'index.lock'), '');

  assert.equal(await checkOut(h, 'next'), tree);
  assert.deepEqual(readdirSync(tree).sort(), ['.git', '.gitignore', 'app.txt', 'next.txt']);
  assert.equal(readFileSync(join(tree, 'app.txt'), 'utf8'), readFileSync(join(h.repo, 'app.txt'), 'utf8'));
  assert.deepEqual([git(tree, 'rev-parse', 'HEAD'), git(tree, 'status', '--porcelain'), git(tree, 'branch', '--show-current')], [git(h.repo, 'rev-parse', 'next'), '', '']);
  assert.equal(git(tree, 'rev-list', '--count', 'HEAD'), '3', 'the history is there to read');
});

test('one Hobkin made before as a worktree of the user\'s repository is made anew, and their own worktrees stay', async t => {
  const h = project(t);
  const theirs = join(h.base, 'theirs');
  git(h.repo, 'worktree', 'add', '-q', '-b', 'theirs', theirs);
  mkdirSync(paths(h.root, 'api').trees, { recursive: true });
  git(h.repo, 'worktree', 'add', '-q', '--detach', h.tree);
  writeFileSync(join(h.tree, 'app.txt'), 'changed\n');
  assert.equal(lstatSync(join(h.tree, '.git')).isFile(), true);
  // As one on a disk that is not plugged in now.
  const away = join(h.base, 'away');
  git(h.repo, 'worktree', 'add', '-q', '-b', 'away', away);
  renameSync(away, `${away}-now`);

  await checkOut(h);
  assert.equal(lstatSync(join(h.tree, '.git')).isDirectory(), true);
  const listed = git(h.repo, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree '));
  assert.deepEqual(listed.sort(), [h.repo, away, theirs].map(folder => `worktree ${folder}`).sort());
  assert.equal(git(theirs, 'status', '--porcelain'), '');
});

test('it is made of a shallow clone, of a worktree, of a clone that borrows its objects and of a repository that names its commits another way', async t => {
  const h = project(t);
  commit(h.repo, 'app.txt', 'two\n');
  const from = (name, ...args) => {
    git(h.base, ...args, join(h.base, name));
    return { ...h, root: join(h.base, `home-${name}`), repo: join(h.base, name) };
  };
  const long = join(h.base, 'long');
  git(h.base, 'init', '-q', '-b', 'main', '--object-format=sha256', long);
  git(long, 'config', 'user.name', 'Test');
  git(long, 'config', 'user.email', 'test@example.invalid');
  commit(long, 'app.txt', 'two\n');

  const kinds = {
    shallow: from('shallow', 'clone', '-q', '--depth', '1', `file://${h.repo}`),
    borrowing: from('borrowing', 'clone', '-q', '--shared', h.repo),
    worktree: { ...h, root: join(h.base, 'home-worktree'), repo: join(h.base, 'linked') },
    'another kind of name': { ...h, root: join(h.base, 'home-long'), repo: long },
  };
  git(h.repo, 'worktree', 'add', '-q', '--detach', kinds.worktree.repo);

  for (const [name, one] of Object.entries(kinds)) {
    const tree = await checkOut(one);
    assert.equal(readFileSync(join(tree, 'app.txt'), 'utf8'), 'two\n', name);
    assert.equal(git(tree, 'rev-parse', 'HEAD'), git(one.repo, 'rev-parse', 'HEAD'), name);
    assert.equal(git(tree, 'status', '--porcelain'), '', name);
    assert.equal(git(tree, 'log', '--format=%s').split('\n').length, git(one.repo, 'log', '--format=%s').split('\n').length, name);
  }
});
