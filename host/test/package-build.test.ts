import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { buildArguments, releaseCheckEnvironment } from '../../scripts/package/build.ts'
import { resolveHome } from '../src/home.ts'

const REPO = resolve(import.meta.dirname, '..', '..')
const named = ['--chip', 'aarch64', '--commit', 'abc123']

test('the release check runs as the desktop app of an isolated user, not a development home', () => {
  const trial = resolve('/sandbox', 'release-check')
  const env = releaseCheckEnvironment(trial)
  const { root, real } = resolveHome({ home: env.HOBKIN_CLIENT_HOME, userHome: env.HOME, env: {} })
  assert.equal(real, true, 'a signed-out desktop must be eligible for setup status')
  assert.equal(root, join(trial, 'user', '.hobkin'))
  assert.equal(env.CFFIXED_USER_HOME, env.HOME)
  assert.equal(env.PI_CODING_AGENT_DIR, join(trial, 'pi'))
  assert.equal(resolveHome({ home: root, userHome: '/another-user', env: {} }).real, false)
  assert.equal('HOBKIN_HOME' in env, false)
  assert.equal('TAURI_SIGNING_PRIVATE_KEY' in env, false)
})

test('builds accept only active macOS targets', () => {
  assert.throws(() => buildArguments(['--chip', 'x86_64', '--commit', 'abc123']), /--chip is aarch64\./)
})

test('a build works in a folder Spotlight never indexes', () => {
  assert.deepEqual(buildArguments(named), { chip: 'aarch64', commit: 'abc123', work: join(REPO, 'dist', 'build.noindex') })
})

test('a build works in the folder --work names, as it is named', () => {
  assert.equal(buildArguments([...named, '--work', '/tmp/somewhere']).work, '/tmp/somewhere')
})
