import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { pinnedPi } from '../src/pi/install.ts'
import { privatePiInstaller, privatePiProject } from '../src/pi/private.ts'
import { temporaryDirectory } from './support.ts'

const manifest = fileURLToPath(import.meta.resolve('hobkin/package.json'))
const agent = '@earendil-works/pi-coding-agent'
const copy = (project: string, version = pinnedPi()) => {
  const folder = join(project, 'node_modules', agent)
  mkdirSync(join(folder, 'dist/bundle'), { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: agent, version }))
  writeFileSync(join(folder, 'dist/bundle/cli.js'), '')
  writeFileSync(join(folder, 'dist/index.js'), '')
}

test('private Pi uses only the shipped lock and manifest, no global install; concurrent presses share a single atomic install', async t => {
  const root = temporaryDirectory(t)
  const target = privatePiProject(root)
  assert.equal(target, join(root, 'client/pi', pinnedPi()))
  let calls = 0
  const install = privatePiInstaller(root, async (file, args, cwd) => {
    calls++
    assert.equal(file, process.execPath)
    assert.equal(args[0], 'install')
    for (const flag of ['--production', '--ignore-scripts', '--frozen-lockfile']) assert.ok(args.includes(flag))
    assert.ok(!args.includes('-g') && !args.includes('--global'))
    assert.equal(dirname(cwd), dirname(target))
    assert.equal(existsSync(target), false)
    for (const part of ['package.json', 'bun.lock']) {
      assert.equal(readFileSync(join(cwd, part), 'utf8'), readFileSync(join(dirname(manifest), part), 'utf8'))
    }
    copy(cwd)
  })
  assert.equal(existsSync(dirname(target)), false)
  await Promise.all([install(), install()])
  assert.equal(calls, 1)
  assert.ok(existsSync(join(target, 'node_modules', agent, 'dist/bundle/cli.js')))
  assert.deepEqual(readdirSync(dirname(target)), [pinnedPi()])
  await install()
  assert.equal(calls, 1)
})

test('failed, partial and mismatched private installs are never published; explicit retry works and does not replace an existing folder', async t => {
  const root = temporaryDirectory(t)
  const target = privatePiProject(root)
  let count = 0
  const install = privatePiInstaller(root, async (_, __, cwd) => {
    if (++count === 1) throw Error('offline')
    if (count === 2) return
    copy(cwd, count === 3 ? '0.0.1' : pinnedPi())
  })
  for (let i = 0; i < 3; i++) {
    await assert.rejects(install())
    assert.deepEqual(readdirSync(dirname(target)), [])
  }
  await install()
  assert.equal(count, 4)
  const other = temporaryDirectory(t)
  const untouched = privatePiProject(other)
  mkdirSync(untouched, { recursive: true })
  writeFileSync(join(untouched, 'mine'), 'keep')
  await assert.rejects(privatePiInstaller(other, async () => assert.fail('must not install over existing files'))())
  assert.deepEqual(readdirSync(untouched), ['mine'])
})
