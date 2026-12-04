import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReviewEdge, ReviewNode } from '#shared/review/types.ts'
import { connectedLines } from '../src/features/review/code/links.ts'

const part = (id: string, title: string, anchors: ReviewNode['anchors']) => ({ id, title, anchors }) as ReviewNode
const wire = (kind: ReviewEdge['kind'], from: string, to: string): ReviewEdge => ({ id: `${kind}:${from}>${to}`, kind, from, to, certainty: 'host' })

const head = [
  'export function checkout(cart) {', // 1
  '  const sum = total(cart.items)', // 2
  '  return charge(sum)', // 3
  '}', // 4
  '', // 5
  'export function total(items) {', // 6
  '  return items.reduce((a, b) => a + b, 0)', // 7
  '}', // 8
  'charge(0)', // 9: outside every part shown
].join('\n')

const checkout = part('n1', 'checkout', [{ fileId: 'f1', side: 'added', startLine: 1, endLine: 4, hash: 'h' }])
const total = part('n2', 'total', [{ fileId: 'f1', side: 'added', startLine: 6, endLine: 8, hash: 'h' }])
const charge = part('v1', 'Payments.charge', [{ fileId: 'f2', side: 'added', startLine: 10, endLine: 20, hash: 'h' }])
const nodeOf = new Map([checkout, total, charge].map((node) => [node.id, node]))

test('a line of the part shown that calls a part it is wired to is marked, with the name of that part', () => {
  const edges = [wire('calls', 'n1', 'n2'), wire('calls', 'n1', 'v1')]
  assert.deepEqual(connectedLines(checkout, 'f1', head, edges, nodeOf), [
    { side: 'added', startLine: 2, endLine: 2, label: '→ total' },
    { side: 'added', startLine: 3, endLine: 3, label: '→ Payments.charge' },
  ])
})

test('a wire that says who calls a part marks the line in the caller, when the caller is shown', () => {
  const edges = [wire('called-by', 'n2', 'n1')]
  assert.deepEqual(connectedLines(checkout, 'f1', head, edges, nodeOf), [{ side: 'added', startLine: 2, endLine: 2, label: '→ total' }])
  assert.deepEqual(connectedLines(total, 'f1', head, edges, nodeOf), [], 'the part called holds no line that reaches its caller')
})

test('only the part\'s own lines at head are read, and a part with nothing at head marks nothing', () => {
  const edges = [wire('calls', 'n1', 'v1')]
  const gone = part('n3', 'checkout', [{ fileId: 'f1', side: 'deleted', startLine: 1, endLine: 4, hash: 'h' }])
  assert.deepEqual(connectedLines(checkout, 'f1', head, edges, nodeOf).map((line) => line.startLine), [3], 'line 9 calls charge too, outside the part')
  assert.deepEqual(connectedLines(gone, 'f1', head, edges, nodeOf), [])
  assert.deepEqual(connectedLines(checkout, 'f1', null, edges, nodeOf), [])
})
