import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { prepareRuby } from '../src/locked-ruby.ts'

test('offline Ruby preparation uses the locked Bundler and only its private install path', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-project-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const scratch = mkdtempSync(join(tmpdir(), 'review-install-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const calls = join(cwd, 'calls')
  const lock = 'GEM\n  specs:\n    rack (3.2.9)\n\nBUNDLED WITH\n   4.0.23\n'
  writeFileSync(join(cwd, 'Gemfile'), "gem 'rack'\n")
  writeFileSync(join(cwd, 'Gemfile.lock'), lock)
  writeFileSync(join(cwd, 'bundle'), `#!/bin/sh\nprintf '%s:%s:%s:%s\\n' "$*" "$BUNDLE_FROZEN" "$BUNDLE_PATH" "$BUNDLE_WITHOUT" >> "$CALLS"\n[ "$2" = check ] && [ -z "$BUNDLE_PATH" ] && exit 1\nexit 0\n`)
  chmodSync(join(cwd, 'bundle'), 0o755)
  const env = { PATH: cwd, CALLS: calls, BUNDLE_PATH: '/live/gems', BUNDLE_WITHOUT: 'test' }
  const result = await prepareRuby(cwd, scratch, env, 5000)
  assert.equal(result.failure, undefined)
  assert.equal(result.env.BUNDLE_PATH, join(scratch, 'gems'))
  assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [`_4.0.23_ check:1::`, `_4.0.23_ install --local:1:${join(scratch, 'gems')}:`, `_4.0.23_ check:1:${join(scratch, 'gems')}:`])
  assert.equal(readFileSync(join(cwd, 'Gemfile.lock'), 'utf8'), lock)
  assert.equal(existsSync(join(cwd, '.bundle')), false)
})
