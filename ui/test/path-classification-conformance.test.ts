import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localPathOf, splitPaths } from '../src/features/viewer/paths.ts'

function compareDestinations(classify: typeof localPathOf) {
  const domains = [
    { linked: true, values: ['/tmp/note.md', '/some%20folder/a.md'] },
    { linked: true, values: ['~/notes.md', '~/a%20b.md'] },
    { linked: false, values: ['notes.md', './notes.md', '../notes.md'] },
    { linked: false, values: ['https://example.org/a.png', '//example.org/a.png'] },
    { linked: false, values: ['#section', '#top'] },
  ]
  for (const { linked, values } of domains) {
    for (const value of values) assert.equal(classify(value) !== null, linked, value)
  }
}

test('running text matches the narrower prose classification', () => {
  const domains = [
    ['/tmp/notes.md', '~/notes.md'],
    ['/api/users', 'notes.md', 'https://example.org/a.png', '#section', 'and/or'],
  ]
  for (const [index, values] of domains.entries()) {
    for (const value of values) {
      const pieces = splitPaths(`See ${value}.`)
      assert.deepEqual(pieces.filter(piece => 'path' in piece), index === 0 ? [{ path: value }] : [])
    }
  }
})

test('explicit destinations match the bounded path classification', () => compareDestinations(localPathOf))
test('the comparison rejects treating network addresses as local files', () => {
  assert.throws(() => compareDestinations(value => value ?? null), assert.AssertionError)
})
