import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rehypeCodePaths, remarkFilePaths } from '../src/features/viewer/paths.ts'

function observations() {
  const result: boolean[] = []
  for (const value of ['/tmp/notes.md', 'See /tmp/notes.md']) {
    for (const type of ['inlineCode', 'code', 'existingLink']) {
      const code = { type: type === 'existingLink' ? 'inlineCode' : type, value }
      const tree = { type: 'root', children: [type === 'existingLink' ? { type: 'link', children: [code] } : code] }
      remarkFilePaths()(tree)
      const top = tree.children[0]!
      result.push(type === 'existingLink' ? 'children' in top && top.children?.[0]?.type === 'link' : top.type === 'link')
    }
    for (const existing of [false, true]) {
      const code = { type: 'element', tagName: 'code', children: [{ type: 'text', value }] }
      const tree = { type: 'root', children: [existing ? { type: 'element', tagName: 'a', children: [code] } : code] }
      rehypeCodePaths()(tree)
      result.push(code.children.some(child => 'tagName' in child && child.tagName === 'a'))
    }
  }
  return result
}

const expected = [true, false, false, true, false, false, false, false, true, false]
const compare = (actual: boolean[]) => assert.deepEqual(actual, expected)

test('code paths match chat and report context observations', () => compare(observations()))
test('code path comparison rejects linking chat blocks', () => {
  const incompatible = observations()
  incompatible[1] = true
  assert.throws(() => compare(incompatible), assert.AssertionError)
})
