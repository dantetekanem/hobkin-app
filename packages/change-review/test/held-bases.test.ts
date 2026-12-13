import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { CiJob } from '../src/ci-receipts.ts'
import { heldBases } from '../src/held-bases.ts'
import type { HostedChecks } from '../src/types.ts'

test("a commit holds the base of a pull request's merge only where that base is in its own history", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'change-review-held-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim()
  const commit = (file: string) => {
    writeFileSync(join(dir, file), `${file}\n`)
    git('add', file)
    git('commit', '-qm', file)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  const base = commit('base.txt')
  const head = commit('head.txt')
  git('switch', '-q', '-c', 'later', base)
  const moved = commit('moved.txt')

  const job = (mergeBase?: string): CiJob => ({ name: 'test', url: 'https://example.com', conclusion: 'success', files: [], wholeSuites: [], merge: true, ...(mergeBase ? { mergeBase } : {}) })
  const checks: HostedChecks = { status: 'available', headSha: head, checks: [], truncated: false, ci: [job(base), job(moved), job('f'.repeat(40)), job()] }

  assert.deepEqual([...(await heldBases(dir, head, checks))], [base], 'a base the head was built on is held; a base that moved on since, and one git does not know, are not')
  assert.deepEqual([...(await heldBases(dir, head, undefined))], [])
})
