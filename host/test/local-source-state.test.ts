import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localSourceObserver } from '../src/local-source-state.ts'

test('local source inspection reads actual tracked, staged and untracked state without changing bytes, index or HEAD', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'local-source-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c','commit.gpgsign=false', ...args], { cwd: dir, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).toString().trim()
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'test@example.invalid')
  git('remote', 'add', 'origin', 'http://127.0.0.1:1/no-network')
  const tracked = join(dir, 'tracked'), untracked = join(dir, 'new')
  writeFileSync(tracked, 'base'); git('add', 'tracked'); git('commit', '-qm', 'fixture')
  const observe = localSourceObserver(dir)
  const verify = async (expected: string) => {
    const paths = [tracked, join(dir, '.git/index'), join(dir, '.git/HEAD')]
    const before = paths.map(p => readFileSync(p))
    const head = git('rev-parse', 'HEAD')
    assert.equal((await observe()).localState, expected)
    assert.deepEqual(paths.map(p => readFileSync(p)), before)
    assert.equal(git('rev-parse', 'HEAD'), head)
  }
  await verify('clean')
  writeFileSync(tracked, 'change'); await verify('dirty')
  git('add', 'tracked'); await verify('dirty')
  git('reset', '--hard', 'HEAD')
  writeFileSync(untracked, 'untracked'); git('config', 'status.showUntrackedFiles', 'no'); await verify('dirty')
  assert.equal(readFileSync(untracked, 'utf8'), 'untracked')
  rmSync(untracked); await verify('clean')
  const missing = join(dir, 'not-a-root'); mkdirSync(missing)
  assert.equal((await localSourceObserver(missing)()).localState, 'unknown')
  rmSync(join(dir, '.git'), { recursive: true }); assert.equal((await observe()).localState, 'unknown')
})

test('the local endpoint never performs an ordinary lookup or starts an updater, while preserving previously observed version data', async t => {
  const { NewVersion, versionHandlers } = await import('../src/new-version.ts')
  const dir = mkdtempSync(join(tmpdir(), 'local-version-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: dir }).toString().trim()
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'test@example.invalid')
  writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}'); git('add', 'package.json'); git('commit', '-qm', 'fixture')
  const calls: string[][] = []; let workers = 0
  const versions = new NewVersion({ repo: dir, looks: true, run: async (_file, args) => {
    calls.push([...args]); if (args[0] === 'show') return '{"version":"1.1.0"}'
    if (args[0] === 'symbolic-ref') return args.includes('HEAD') ? 'main' : 'origin/main'
    if (args[0] === 'rev-list') return '0'
    return ''
  } })
  const handlers = versionHandlers({ versions, restarts: true, exists: async () => false,
    start: async () => { workers++; return { id: 'bad', run: null } } })
  const before = await handlers['version.localState']!({})
  assert.equal(before.localState, 'clean'); assert.equal(before.previousVersion, null); assert.equal(calls.length, 0)
  await handlers['version.read']!({})
  const previously = calls.length
  writeFileSync(join(dir, 'new'), 'not in cached lookup')
  const after = await handlers['version.localState']!({})
  assert.equal(after.localState, 'dirty'); assert.equal(after.previousVersion?.newest, '1.1.0')
  assert.equal(after.previousVersion?.inTheWay, null); assert.ok(after.previousObservedAt)
  assert.equal(calls.length, previously); assert.equal(workers, 0)
})
