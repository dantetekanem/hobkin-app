import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkBundledPi, PI_FAMILY } from '../../scripts/package/pi.ts'

const pins = Object.fromEntries(PI_FAMILY.map(name => [name, '1.12.0']))
const runtime = { dependencies: pins }
const latest = () => Promise.resolve(Response.json({ name: '@earendil-works/pi-coding-agent', version: '1.12.0' }))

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
