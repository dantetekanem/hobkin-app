import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderIssues } from '../window/page-order.ts'
import type { GitHubIssue } from '../protocol.ts'

const rows: GitHubIssue[] = [2, 1, 3].map(number => ({
  number, repo: 'example/app', title: `Issue ${number}`, labels: [],
  updatedAt: `2026-11-0${number}T00:00:00Z`, url: `https://github.com/example/app/issues/${number}`,
  assigned: true, authored: false,
}))

test('issue ordering follows the two modeled observations', () => {
  const expected = { newest: [3, 2, 1], oldest: [1, 2, 3] }
  for (const order of ['newest', 'oldest', 'newest'] as const) {
    assert.deepEqual(orderIssues(rows, order).map(row => row.number), expected[order])
  }
  assert.notDeepEqual([3, 2, 1], expected.oldest, 'keeping newest after choosing oldest is incompatible')
  assert.deepEqual(rows.map(row => row.number), [2, 1, 3])
})
