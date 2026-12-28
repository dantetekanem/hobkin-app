import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { buildArguments } from '../../scripts/package/build.ts'

const REPO = resolve(import.meta.dirname, '..', '..')
const named = ['--chip', 'aarch64', '--commit', 'abc123']

test('builds accept only active macOS targets', () => {
  assert.throws(() => buildArguments(['--chip', 'x86_64', '--commit', 'abc123']), /--chip is aarch64\./)
})

test('a build works in a folder Spotlight never indexes', () => {
  assert.deepEqual(buildArguments(named), { chip: 'aarch64', commit: 'abc123', work: join(REPO, 'dist', 'build.noindex') })
})

test('a build works in the folder --work names, as it is named', () => {
  assert.equal(buildArguments([...named, '--work', '/tmp/somewhere']).work, '/tmp/somewhere')
})
