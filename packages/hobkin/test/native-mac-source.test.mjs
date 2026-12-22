import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { captureSource, collectChanges, prepareSource, safeSourceBytes, safeSourcePath } from '../src/cli/native-mac/source.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
function put(directory, path, data) {
  const file = join(directory, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}
function commit(directory, message) {
  git(directory, 'add', '-f', '.');
  git(directory, 'commit', '-qm', message);
  return git(directory, 'rev-parse', 'HEAD');
}
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'native-mac-source-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const directory = join(root, 'remote');
  mkdirSync(directory, { mode: 0o700 });
  git(root, 'init', '-q', '--template=', project);
  put(project, 'gone.txt', 'old history');
  const old = commit(project, 'old');
  rmSync(join(project, 'gone.txt'));
  put(project, '.gitignore', '*.tmp\n');
  put(project, 'src/main.js', 'hello\n');
  put(project, 'bin/run', '#!/bin/sh\n');
  chmodSync(join(project, 'bin/run'), 0o755);
  const revision = commit(project, 'original');
  return { root, project, revision, old, directory };
}

test('capture reads only allowed regular blobs of this HEAD, never checkout, history or commit metadata', async t => {
  const { project, old, revision } = fixture(t);
  put(project, '.env', 'private value');
  put(project, 'src/leak.txt', '-----BEGIN OPENSSH PRIVATE KEY-----');
  symlinkSync('../.env', join(project, 'src/link'));
  git(project, 'update-index', '--add', '--cacheinfo', '160000', revision, 'submodule');
  git(project, 'add', '-f', '.env', 'src');
  git(project, 'commit', '-qm', 'hidden commit message');
  const head = git(project, 'rev-parse', 'HEAD');
  put(project, 'src/main.js', 'staged');
  git(project, 'add', 'src');
  put(project, 'src/main.js', 'dirty');
  put(project, 'notes.txt', 'untracked');
  git(project, 'replace', head, old);
  const index = () => hash(readFileSync(join(project, '.git/index')));
  const before = index();
  const source = await captureSource(project, head);
  assert.equal(source.revision, head);
  assert.equal(source.omitted, 4);
  assert.deepEqual(source.files.map(f => [f.path, f.mode, Buffer.from(f.data, 'base64').toString()]), [
    ['.gitignore', '100644', '*.tmp\n'], ['bin/run', '100755', '#!/bin/sh\n'], ['src/main.js', '100644', 'hello\n'],
  ]);
  assert.doesNotMatch(JSON.stringify(source), /hidden commit|\.env|submodule|leak.txt|test@example|notes.txt/);
  assert.equal(index(), before);
  for (const ref of [old, 'HEAD', head.slice(0, 8), head + '\n']) await assert.rejects(captureSource(project, ref));
  await assert.rejects(captureSource(join(project, 'src'), head));
});

test('same path and byte policy on both sides of the transfer', () => {
  for (const path of ['.gitignore', 'a b/c.md', 'packages/tools/src/main.mjs', 'tests/[id]/index.ts']) assert.ok(safeSourcePath(path), path);
  for (const path of ['../x', '/x', './x', '.git/config', 'a/.GiT/config', 'a/.gitmodules', '.gitattributes', 'a//b', 'a\\b', 'a\nb',
    'a/.. /x', 'a:b', 'a/'.repeat(300), 'a/.ssh/id_ed25519', 'tmp/id_rsa', '.ENV.local', 'a/.env.example', 'env.production',
    'config/database.yml', 'configs/deploy/prod.toml', 'config/deploy.yml', 'ops/ship.sh', 'review-study/sample.json', 'review_study.md',
    'docs/personal-exports.csv', 'exports/accounts.json', 'private/notes.txt', 'secrets.json', 'my-credentials.yml', 'service-account.json',
    'auth.json', 'oauth-client.json', 'deploy-prod.sh', 'config/master.key', 'my.env', 'encrypted.enc', 'terraform.tfvars', 'server.key.old',
    'review-simulations/case.ts', 'review-simulations.html', 'docs/private-notes.md', 'review-lab/notes.md', 'storage/item.json',
    'data/customers.json', 'samples/payments.json', 'tmp/export.json', 'test/fixtures/files/import.txt', 'tests/fixtures/content/index.txt',
    'docs/wealthsimple/example.md', 'docs/pre-deploy/steps.md', 'bank.qfx', 'activity.csv', 'household.xlsx', 'bank.ofx',
    '.npmrc', 'key.p12', 'cert.pem', 'db.sqlite3', 'db.dump', 'archive.zip', 'node_modules/a/index.js', '.hobkin-scratch/a', '.hobkin-evidence/file']) {
    assert.equal(safeSourcePath(path), false, path);
  }
  for (const value of ['-----BEGIN RSA PRIVATE KEY-----', 'API_KEY=hidden-value', 'const password = "do-not-copy";',
    '{"access_token":"private"}', 'postgres://user:pass@db/app', 'Authorization: Bearer xxxyyyzzz', 'ghp_' + 'A'.repeat(36),
    'AKIA' + 'A'.repeat(16), 'sk-live-' + 'A'.repeat(35), '\0secret_token=private', 'password=abc', 'clientSecret: "hidden"',
    'accessToken = "hidden"', 'privateKey: "hidden"', 'postgres://user:pass@localhost/db']) assert.equal(safeSourceBytes(Buffer.from(value)), false);
  assert.equal(safeSourceBytes(Buffer.from('API_KEY=hidden-value', 'utf16le')), false);
  assert.ok(safeSourceBytes(Buffer.from('export const answer = 42;\n')));
  assert.ok(safeSourceBytes(Buffer.from('task-notification_done\nconst token = options.token;\nconst headers = { Authorization: `Bearer ${token}` };\n')));
  assert.ok(safeSourceBytes(Buffer.alloc(0)));
});

test('capture ignores the calling process Git directory, index and object store', t => {
  const { project, revision, directory } = fixture(t);
  const entry = new URL('../src/cli/native-mac/source.mjs', import.meta.url);
  const code = `import { captureSource } from '${entry.href}'; console.log((await captureSource(process.cwd(), '${revision}')).revision);`;
  const output = execFileSync(process.execPath, ['-e', code], { cwd: project, encoding: 'utf8',
    env: { ...env, GIT_DIR: directory, GIT_WORK_TREE: directory, GIT_INDEX_FILE: directory, GIT_OBJECT_DIRECTORY: directory } });
  assert.equal(output.trim(), revision);
  assert.deepEqual(readdirSync(directory), []);
});

test('materialization validates before writing, requires a fresh root and explicitly attributes a synthetic Git baseline', async t => {
  const { project, revision, directory } = fixture(t);
  const source = JSON.parse(JSON.stringify(await captureSource(project, revision)));
  for (const mutate of [s => { s.revision = '1'.repeat(40); }, s => { s.files[0].data += '='; }, s => { s.files[0].path = '../unsafe'; },
    s => { s.files[0].mode = '120000'; }, s => { s.files.push(s.files[0]); }, s => { s.files.pop(); }]) {
    const tampered = structuredClone(source);
    mutate(tampered);
    await assert.rejects(prepareSource(directory, tampered));
    assert.deepEqual(readdirSync(directory), []);
  }
  await prepareSource(directory, source);
  assert.equal(git(directory, 'status', '--porcelain'), '');
  assert.equal(git(directory, 'rev-list', '--count', 'HEAD'), '1');
  assert.notEqual(git(directory, 'rev-parse', 'HEAD'), revision);
  assert.ok(git(directory, 'log', '-1', '--format=%s').includes(revision));
  assert.equal(git(directory, 'remote'), '');
  assert.equal(statSync(join(directory, 'bin/run')).mode & 0o111, 0o111);
  await assert.rejects(prepareSource(directory, source));
  assert.deepEqual(await collectChanges(directory, source), []);
});

test('collect compares to the initial transfer across commits and turns, including mode-only, ignored and untracked files', async t => {
  const { project, revision, directory } = fixture(t);
  const source = await captureSource(project, revision);
  await prepareSource(directory, source);
  chmodSync(join(directory, 'bin/run'), 0o644);
  rmSync(join(directory, 'src/main.js'));
  put(directory, 'added.txt', 'one');
  commit(directory, 'agent committed');
  put(directory, 'ignored.tmp', 'ignored');
  put(directory, '.hobkin-evidence/file', 'ignored');
  put(directory, '.hobkin-scratch/file', 'ignored');
  put(directory, 'new file', 'untracked');
  const change = (path, kind, data) => ({ path, kind, mode: '100644', data: Buffer.from(data).toString('base64'), sha256: hash(data) });
  const expected = [change('added.txt', 'added', 'one'), change('bin/run', 'modified', '#!/bin/sh\n'),
    change('new file', 'added', 'untracked'), change('src/main.js', 'deleted', '')];
  assert.deepEqual(await collectChanges(directory, source), expected);
  put(directory, 'added.txt', 'two');
  expected[0] = change('added.txt', 'added', 'two');
  assert.deepEqual(await collectChanges(directory, source), expected);
});

test('source and result limits are applied before delivering oversized bytes', async t => {
  const { project, directory } = fixture(t);
  const block = Buffer.alloc(8 * 1024 * 1024 + 1, 'a');
  put(project, 'large', block);
  const revision = commit(project, 'too large');
  const source = await captureSource(project, revision);
  assert.equal(source.omitted, 1);
  await prepareSource(directory, source);
  put(directory, 'large', block);
  assert.deepEqual(await collectChanges(directory, source), []);
  for (const name of ['a', 'b', 'c']) put(directory, name, block.subarray(1));
  await assert.rejects(collectChanges(directory, source), /delivery limit/);
});

test('no unsafe additions, hard links or replaced ancestor escapes in results', async t => {
  const { root, project, revision, directory } = fixture(t);
  const source = await captureSource(project, revision);
  await prepareSource(directory, source);
  put(root, 'outside/main.js', 'outside');
  symlinkSync(join(root, 'outside/main.js'), join(directory, 'link'));
  linkSync(join(root, 'outside/main.js'), join(directory, 'hard'));
  put(directory, 'secrets.json', 'private');
  put(directory, 'notes.txt', 'API_KEY=hidden-value');
  assert.deepEqual(await collectChanges(directory, source), []);
  rmSync(join(directory, 'src'), { recursive: true });
  symlinkSync(join(root, 'outside'), join(directory, 'src'));
  assert.deepEqual(await collectChanges(directory, source), []);
});
