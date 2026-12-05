import assert from 'node:assert/strict'
import { test } from 'node:test'
import { creationTime, itemContext } from '../src/features/actions/context.ts'

test('the explicit project and PR take priority over the branch', () => {
  assert.deepEqual(itemContext({ project: 'shop', branch: 'feat/cart', pullRequest: { number: 42, title: 'Cart totals', url: 'https://github.com/acme/shop/pull/42' } }), {
    project: 'shop', change: { label: 'PR #42 · Cart totals', url: 'https://github.com/acme/shop/pull/42' },
  })
  assert.deepEqual(itemContext({ project: 'shop', branch: 'feat/cart' }), { project: 'shop', change: { label: 'Branch: feat/cart' } })
})

test('partial, legacy and malformed context does not invent a PR or project', () => {
  assert.equal(itemContext(undefined), null)
  assert.equal(itemContext({ project: ' ' }), null)
  assert.deepEqual(itemContext({ project: 'shop' }), { project: 'shop', change: null })
  assert.deepEqual(itemContext({ project: 'shop', pullRequest: { number: 42, url: 'javascript:alert(1)' } }), { project: 'shop', change: { label: 'PR #42' } })
  assert.deepEqual(itemContext({ project: 'shop', pullRequest: { number: '42' }, branch: 'feat/cart' }), { project: 'shop', change: { label: 'Branch: feat/cart' } })
})

test('older structured slugs and an exact PR link remain useful without guessing titles or branches', () => {
  const url = 'https://github.com/acme/shop/pull/42'
  assert.deepEqual(itemContext(undefined, 'shop', [{ url }]), { project: 'shop', change: { label: 'PR #42', url } })
  assert.deepEqual(itemContext(undefined, undefined, [{ url }]), { project: null, change: { label: 'PR #42', url } })
  assert.deepEqual(itemContext(undefined, 'shop', [{ url }, { url: 'https://github.com/acme/shop/pull/43' }]), { project: 'shop', change: null })
  assert.deepEqual(itemContext(undefined, 'shop', [{ url: 'https://example.com/foo/pull/42' }]), { project: 'shop', change: null })
})

test('creation time includes the actual local date/time and relative age, only when known', () => {
  const at = '2026-11-06T23:04:00Z'
  const now = Date.parse(at) + 3 * 60 * 60 * 1000
  assert.deepEqual(creationTime(at, now), {
    dateTime: new Date(at).toISOString(),
    local: new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at)),
    age: '3 hours',
  })
  assert.equal(creationTime(null, now), null)
  assert.equal(creationTime('not a date', now), null)
})
