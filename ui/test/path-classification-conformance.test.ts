import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localPathOf } from '../src/features/viewer/paths.ts'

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

test('explicit destinations match the bounded path classification', () => compareDestinations(localPathOf))
test('the comparison rejects treating network addresses as local files', () => {
  assert.throws(() => compareDestinations(value => value ?? null), assert.AssertionError)
})
