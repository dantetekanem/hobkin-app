import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { reviewSuggestions } from '../../packages/change-review/src/suggestions.ts'
import type { Graph } from '../../packages/change-review/src/types.ts'
import { assessmentFolder, Assessments } from '../src/review/assessment.ts'
import { temporaryDirectory } from './support.ts'

test('only the exact finished non-carried range projects validated suggestions; older reviews stay readable', t => {
  const root = temporaryDirectory(t)
  const target = { kind: 'pull' as const, owner: 'owner', repo: 'repo', number: 3 }
  const base = 'a'.repeat(40), head = 'b'.repeat(40), other = 'c'.repeat(40)
  const folder = assessmentFolder(root, target, head)
  mkdirSync(folder, { recursive: true })
  const assessments = new Assessments({ root, run: async () => Promise.reject(new Error('unused')), repoOf: () => null })
  const graph: Graph = { schema: 'review-graph/1', range: `${base}..${head}`, base, head, nodes: [], edges: [], test_evidence_version: 1, coverage: { truncated: false, notes: [] } }
  const path = 'app.js'
  const suggestions = reviewSuggestions(graph, [{ path, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+return all()'] }] }], JSON.stringify({ suggestions: [{ path, line: 1, side: 'added', quote: 'return all()', level: 'mid', origin: 'introduced', impact: 'The list exposes all tenant accounts to the current actor.', fix: 'Filter accounts by the current tenant.' }] }), [])
  assert.equal(suggestions.length, 1)
  const read = (changes: object, summary: object = {}) => {
    writeFileSync(join(folder, 'graph.json'), JSON.stringify({ ...graph, ...changes }))
    writeFileSync(join(folder, 'summary.json'), JSON.stringify({ at: '2026-11-12T21:12:54.383Z', range: { base, head }, ...summary }))
    writeFileSync(join(folder, 'story.md'), 'story')
    return assessments.read(target, head, base)
  }
  assert.deepEqual(read({ suggestions: [null, ...suggestions, ...suggestions, { ...suggestions[0], line: -1 }] })?.suggestions, suggestions)
  assert.equal(assessments.read(target, head, other), null)
  assert.equal(read({ suggestions }, { range: undefined })?.suggestions, undefined)
  assert.equal(read({ head: other, suggestions }, { carried: { from: other, why: 'carried', tests: 1 } })?.suggestions, undefined)
  assert.equal(read({ suggestions }, { carried: { from: head, why: 'base moved', tests: 1 } })?.suggestions, undefined)
  assert.equal(read({})?.story, 'story')
})
