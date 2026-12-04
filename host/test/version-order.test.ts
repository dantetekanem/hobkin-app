import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isNewer } from '../src/new-version.ts'

// In the same order as VersionOrder's ranks, with zero reserved for unknown.
const versions = [null, '0.2.9', '0.2.10', '0.3.0-beta.1', '0.3.0', '1.0.0']

test('version comparison agrees with the bounded VersionOrder model', () => {
  const check = (compare: typeof isNewer) => {
    for (const [local, current] of versions.entries()) {
      for (const [remote, candidate] of versions.entries()) {
        assert.equal(compare(candidate, current), local !== 0 && remote !== 0 && remote > local,
          `${candidate} compared with ${current}`)
      }
    }
  }
  check(isNewer)
  assert.throws(() => check((candidate, current) => candidate !== null && current !== null && candidate > current),
    { code: 'ERR_ASSERTION' }, 'lexical ordering violates the model')
})
