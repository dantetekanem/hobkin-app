import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { qaEnvironment } from '../../scripts/package/build.ts'
import { checkHostArguments } from '../../scripts/package/check.ts'
import { assertPiMode, bundlePi, checkBundledPi, PI_FAMILY, runtimeInstallManifest, unexpectedPiArtifact } from '../../scripts/package/pi.ts'

const pins = Object.fromEntries(PI_FAMILY.map(name => [name, '1.12.0']))
const runtime = { dependencies: pins }
const latest = () => Promise.resolve(Response.json({ name: '@earendil-works/pi-coding-agent', version: '1.12.0' }))

test('only an explicit build opt-in survives QA isolation; missing or mismatched stage evidence fails closed', () => {
  assert.equal(bundlePi({}), false)
  assert.equal(bundlePi({ HOBKIN_BUNDLE_PI: '0' }), false)
  assert.throws(() => bundlePi({ HOBKIN_BUNDLE_PI: 'yes' }), /HOBKIN_BUNDLE_PI/)
  for (const bundledPi of [false, true]) {
    const env = qaEnvironment('/build', { HOBKIN_BUNDLE_PI: bundledPi ? '1' : '0', PI_CODING_AGENT_DIR: '/live' })
    assert.equal(bundlePi(env), bundledPi)
    assert.equal(env.PI_CODING_AGENT_DIR, undefined)
    assertPiMode({ bundledPi }, bundledPi)
    for (const bad of [{}, { bundledPi: !bundledPi }, { bundledPi: String(bundledPi) }]) {
      assert.throws(() => assertPiMode(bad, bundledPi), /Pi/)
    }
  }
})

test('the isolated check probes an actual live first boot without Pi and retains the scripted SDK smoke test with it', () => {
  const start = ['--no-env-file', '--no-install', 'host/src/main.ts']
  const home = ['--home', '/throwaway', '--port', '0']
  assert.deepEqual(checkHostArguments('/throwaway', false), [...start, '--live', ...home])
  assert.deepEqual(checkHostArguments('/throwaway', true), [...start, ...home])
})

test('only the temporary runtime install loses the agent, not the private installer pins or support libraries', () => {
  const path = new URL('../../packages/hobkin/package.json', import.meta.url)
  const original = JSON.parse(readFileSync(path, 'utf8'))
  const agent = '@earendil-works/pi-coding-agent'
  const temporary = runtimeInstallManifest(original, false)
  assert.equal(temporary.peerDependencies?.[agent], undefined)
  assert.deepEqual({ ...temporary, peerDependencies: { ...temporary.peerDependencies, [agent]: original.peerDependencies[agent] } }, original)
  assert.deepEqual(runtimeInstallManifest(original, true), JSON.parse(readFileSync(path, 'utf8')))
  assert.match(original.peerDependencies[agent], /^\d+\.\d+\.\d+$/)
  for (const name of PI_FAMILY.filter(name => name !== agent)) {
    assert.equal(temporary.dependencies?.[name] ?? temporary.peerDependencies?.[name], original.peerDependencies[agent])
  }
})

test('the default stage rejects runnable Pi artifacts even in nested dependencies, not library code or installer metadata', () => {
  for (const path of ['@earendil-works/pi-coding-agent', '@earendil-works/pi-agent-core', '@earendil-works/pi-ai/dist/cli.js', '.bin/pi']) {
    assert.ok(unexpectedPiArtifact(`node_modules/${path}`))
    assert.ok(unexpectedPiArtifact(`node_modules/hobkin/node_modules/${path}`))
  }
  for (const path of ['hobkin/bun.lock', 'hobkin/package.json', '@earendil-works/pi-ai/dist/index.js', '@earendil-works/pi-tui']) {
    assert.equal(unexpectedPiArtifact(`node_modules/${path}`), false)
  }
})

test('one npm latest check covers the bundled Pi family and rejects stale or mismatched pins', async () => {
  let calls = 0
  assert.equal(await checkBundledPi(runtime, (url, options) => {
    calls++
    assert.equal(url, 'https://registry.npmjs.org/@earendil-works%2fpi-coding-agent/latest')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    return latest()
  }), '1.12.0')
  assert.equal(calls, 1)
  for (const name of PI_FAMILY) {
    const old = { ...pins, [name]: '1.10.0' }
    await assert.rejects(checkBundledPi({ peerDependencies: old }, latest), /1\.10\.0.*1\.12\.0/)
  }
  await assert.rejects(checkBundledPi({}, latest), /not pinned/)
})

test('offline, malformed, prerelease and unrelated replies never claim bundled Pi is current', async () => {
  for (const fetch of [
    () => Promise.reject(Error('offline')),
    async () => new Response('not json'),
    async () => new Response(null, { status: 503 }),
    async () => Response.json({ name: '@earendil-works/pi-coding-agent', version: '1.12.0-beta' }),
    async () => Response.json({ name: 'other', version: '1.12.0' }),
  ]) await assert.rejects(checkBundledPi(runtime, fetch), /Could not verify/)
})
