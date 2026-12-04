import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GitHubPull } from '../protocol.ts'
import { pullStacks } from '#shared/review/pull-stacks.ts'
import { arrangePulls } from '../window/page-order.ts'
import { pullSections } from '../window/pull-reviews.ts'

const ranks = [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]
const pull = (number: number, rank: number, baseBranch: string, headBranch: string): GitHubPull => ({
  repo: 'example/app', number, title: `Pull ${number}`, labels: [],
  updatedAt: `2026-11-0${rank}T00:00:00Z`, url: `https://github.com/example/app/pull/${number}`,
  draft: false, author: 'example', review: 'none', checks: 'none', baseBranch, headBranch,
})

test('stack ordering preserves bottom-first adjacency for every distinct timestamp ranking', () => {
  for (const [bottom, top, single] of ranks) {
    const rows = [pull(2, top!, 'base', 'top'), pull(3, single!, 'main', 'solo'), pull(1, bottom!, 'main', 'base')]
    const places = pullStacks(rows)
    const sections = pullSections({ reviews: [], pulls: rows }, [])
    for (const order of ['newest', 'oldest'] as const) {
      const singleFirst = order === 'newest' ? single === 3 : single === 1
      const expected = singleFirst ? [3, 1, 2] : [1, 2, 3]
      const observed = arrangePulls(sections, places, order).mine.flatMap(unit => unit.kind === 'stack' ? unit.layers.map(layer => layer.entry.number) : [unit.entry.number])
      assert.deepEqual(observed, expected)
      assert.notDeepEqual(singleFirst ? [3, 2, 1] : [1, 3, 2], expected, 'reversing or splitting layers is incompatible')
    }
  }
})
