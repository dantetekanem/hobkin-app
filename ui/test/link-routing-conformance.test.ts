import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decideLink } from '../src/features/viewer/catch.ts'

// LinkRouting.tla: Decision over the bounded target and environment domains.
function compareRoutes(decide: typeof decideLink) {
  const targets = [
    { file: '/tmp/notes.md', href: '#' },
    { file: '/tmp/report.pdf', href: '#' },
    { file: '/tmp/Demo Page.HTML', href: '#' },
    { file: null, href: 'https://example.org' },
    { file: null, href: '#section' },
  ]
  // Columns are the route for (mac, host, meta) in binary order.
  const expected = [
    ['file', 'file', 'file', 'app', 'file', 'file', 'file', 'app'],
    ['file', 'file', 'file', 'app', 'file', 'file', 'chrome', 'app'],
    ['browser-unavailable', 'browser-unavailable', 'browser', 'browser', 'browser-unavailable', 'browser-unavailable', 'browser', 'browser'],
    ['default', 'default', 'default', 'default', 'default', 'default', 'system', 'system'],
    Array(8).fill('default'),
  ]
  for (const [index, target] of targets.entries()) {
    for (let bits = 0; bits < 8; bits++) {
      const environment = { inMacWindow: Boolean(bits & 4), hasHost: Boolean(bits & 2) }
      assert.equal(decide({ ...target, meta: Boolean(bits & 1) }, environment), expected[index][bits])
    }
  }
}

test('link routing matches all 40 modeled observations', () => compareRoutes(decideLink))
test('routing comparison rejects a native dispatch without a host', () => {
  assert.throws(() => compareRoutes(() => 'system'), assert.AssertionError)
})
