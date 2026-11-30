import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localErrorGroup } from '../src/local-error-group.ts'

test('equivalent local failures share a group within a release', () => {
  const first = localErrorGroup(new Error('disk unavailable'), '0.2.9')
  assert.deepEqual(first, localErrorGroup(new Error('disk unavailable'), '0.2.9'))
  assert.notEqual(first.group, localErrorGroup(new Error('permission denied'), '0.2.9').group)
  assert.notEqual(first.group, localErrorGroup(new TypeError('disk unavailable'), '0.2.9').group)
})

test('the local group separates releases and contains no raw error details', () => {
  const error = new Error('private path /Users/example/private.txt')
  const first = localErrorGroup(error, '0.2.9')
  const second = localErrorGroup(error, '0.3.0')
  assert.equal(first.release, '0.2.9')
  assert.equal(second.release, '0.3.0')
  assert.notEqual(first.group, second.group)
  assert.equal(localErrorGroup(error, null).release, 'unknown')
  assert.doesNotMatch(JSON.stringify(first), /private|example|stack/)
})
