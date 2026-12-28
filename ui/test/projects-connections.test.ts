import { test } from 'node:test'
import assert from 'node:assert/strict'
import { preparedHead, projectReviews, stageHandoff } from '../src/features/projects/connections.ts'
import { agentDraftOf, changeAgentDraft } from '../src/features/work/use-agent-draft.ts'
import type { ReviewListItem } from '../../shared/review/status.ts'

const row: ReviewListItem = { id: 'r', kind: 'change', title: 'Porch', project: 'film', head: 'b'.repeat(40), state: 'ready', phase: null, error: null, updatedAt: '' }

test('only the connected Work project or its exact repo supplies reviews; only a unique current head can open', () => {
  const pull = { ...row, kind: 'pull' as const, id: 'p', project: 'studio/film' }
  const rows = [row, pull, { ...pull, project: 'elsewhere/film' }, { ...row, project: 'another' }]
  assert.deepEqual(projectReviews(rows, { slug: 'film', repo: 'studio/film' }), [row, pull])
  assert.deepEqual(projectReviews(rows, { slug: 'film' }), [row])
  assert.equal(preparedHead(row, [row, pull]), row.head)
  for (const stale of [{ ...row, outdated: { builtFor: 'old' } }, { ...row, state: 'preparing' as const }, { ...row, head: 'short' }]) {
    assert.equal(preparedHead(stale, [stale]), null)
  }
  assert.equal(preparedHead(row, rows), null)
  assert.equal(preparedHead(row, [pull]), null)
})

test('handoffs can fill only the intended empty composer and never send or overwrite', () => {
  const id = 'hobkin:test'
  try {
    assert.equal(stageHandoff(id, 'new', false), false)
    assert.equal(agentDraftOf(id), '')
    assert.equal(stageHandoff(id, 'new', true), true)
    assert.equal(stageHandoff(id, 'another', true), false)
    assert.equal(agentDraftOf(id), 'new')
  } finally { changeAgentDraft(id, '') }
})
