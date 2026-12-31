import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { prepareRuby, rubyBinDir } from '../src/locked-ruby.ts'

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

test('rubyBinDir and prepareRuby resolve the project .ruby-version from mise ahead of /usr/bin and reject unsafe version strings', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-ruby-project-'))
  const scratch = mkdtempSync(join(tmpdir(), 'review-ruby-scratch-'))
  const fakeHome = mkdtempSync(join(tmpdir(), 'review-ruby-home-'))
  t.after(() => {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
    rmSync(fakeHome, { recursive: true, force: true })
  })

  const miseBin = join(fakeHome, '.local', 'share', 'mise', 'installs', 'ruby', '4.0.10', 'bin')
  mkdirSync(miseBin, { recursive: true })
  const calls = join(scratch, 'calls')
  writeFileSync(join(miseBin, 'ruby'), '#!/bin/sh\nexit 0\n')
  writeFileSync(join(miseBin, 'bundle'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$CALLS"\nexit 0\n`)
  chmodSync(join(miseBin, 'ruby'), 0o755)
  chmodSync(join(miseBin, 'bundle'), 0o755)

  writeFileSync(join(cwd, '.ruby-version'), 'ruby-4.0.10\n')
  writeFileSync(join(cwd, 'Gemfile'), "gem 'rack'\n")
  writeFileSync(join(cwd, 'Gemfile.lock'), 'GEM\n  specs:\n    rack (3.2.9)\n\nBUNDLED WITH\n   4.0.23\n')

  assert.equal(rubyBinDir(cwd, `/usr/bin${delimiter}/bin`, fakeHome), miseBin)
  const result = await prepareRuby(cwd, scratch, { PATH: `/usr/bin${delimiter}/bin`, CALLS: calls }, 5000, undefined, fakeHome)
  assert.equal(result.failure, undefined)
  assert.equal(result.env.PATH?.split(delimiter)[0], miseBin)
  assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), ['_4.0.23_ check'])

  // Path traversal or shell syntax in .ruby-version is ignored safely.
  writeFileSync(join(cwd, '.ruby-version'), '../../../tmp/evil\n')
  assert.equal(rubyBinDir(cwd, `/usr/bin${delimiter}/bin`, fakeHome), undefined)
})
