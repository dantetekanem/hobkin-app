import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cutParts, fitPath } from '../src/components/file-path.ts'

const path = 'aa/bb/c.dd'
// The bounded model uses unit-width characters and this fixed two-folder path.
function expected(width: number) {
  if (width === 0 || width >= 10) return path
  if (width >= 9) return '…/bb/c.dd'
  if (width >= 6) return '…/c.dd'
  if (width >= 4) return 'c.dd'
  return '…' + path.slice(path.length - width + 1)
}

test('passive path display agrees with every bounded resize observation', () => {
  for (let width = 0; width <= 10; width++) {
    const shown = fitPath(path, width, text => [...text].length)
    assert.equal(shown, expected(width))
    const { hidden, kept } = cutParts(path, shown)
    assert.equal(hidden + kept, path)
  }
  assert.notEqual(expected(6), '…/bb/c.dd', 'reject keeping an extra folder that does not fit')
})
