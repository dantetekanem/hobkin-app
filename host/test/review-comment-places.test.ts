import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Note } from '#shared/review/notes.ts'
import { patchLines, type Commentable } from '#shared/review/placement.ts'
import type { Review } from '#shared/review/types.ts'
import { agentPlaces } from '../src/review/comment-places.ts'

const sample = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const note = (id: string, rest: Partial<Note>): Note => ({ id, step: 's6', target: { kind: 'step' }, intent: 'comment', text: 'x', author: 'user', at: 1, ...rest })
const patch = ['@@ -545,3 +545,4 @@', ' a', '+d', ' f', '-g'].join('\n')
const commentable: Commentable = new Map([['src/cli/runtime.mjs', patchLines(patch)]])
const head = Array.from({ length: 600 }, (_, index) => `head line ${index + 1}`).join('\n')
const read = (fileId: string, side: 'added' | 'deleted') => (fileId === 'src/cli/runtime.mjs' && side === 'added' ? head : null)

test('the agent is asked once, with each comment, where it was written and only the lines the host shows of it, and its places and words are taken', async () => {
  const asked: { system: string; prompt: string }[] = []
  const ask = async ({ system, prompt }: { system: string; prompt: string }) => {
    asked.push({ system, prompt })
    return JSON.stringify({ comments: [{ id: 'n1', path: 'src/cli/runtime.mjs', side: 'RIGHT', line: 546, body: 'Name the field after what it holds.' }] })
  }
  const placed = await agentPlaces({ ask, review: sample, notes: [note('n1', { target: { kind: 'node', node: 'u6' }, text: 'name the field after what it hold' })], commentable, read })

  assert.equal(asked.length, 1)
  assert.match(asked[0]!.system, /exact lines they are about/)
  const data = JSON.parse(asked[0]!.prompt.split('\n').slice(1).join('\n')) as { comments: { id: string; text: string; written_on: string; files: { path: string; lines: string[] }[] }[] }
  assert.deepEqual(data.comments.map(({ id, text, files }) => ({ id, text, files })), [
    { id: 'n1', text: 'name the field after what it hold', files: [{ path: 'src/cli/runtime.mjs', lines: ['R545 head line 545', 'R546 head line 546', 'R547 head line 547'] }] },
  ])
  assert.match(data.comments[0]!.written_on, /About send/)
  assert.deepEqual([...placed], [['n1', { place: { path: 'src/cli/runtime.mjs', side: 'RIGHT', line: 546 }, body: 'Name the field after what it holds.' }]])
})

test('a line the host does not show, a comment it was not asked about, or an answer that cannot be read places nothing', async () => {
  const notes = [note('n1', { target: { kind: 'node', node: 'u6' } })]
  const answering = (answer: string | null) => async () => answer
  const wrong = JSON.stringify({ comments: [{ id: 'n1', path: 'src/cli/runtime.mjs', side: 'RIGHT', line: 560, body: 'Off the diff.' }, { id: 'n9', path: 'src/cli/runtime.mjs', side: 'RIGHT', line: 546, body: 'Never asked.' }] })
  for (const answer of [wrong, 'not json', null]) assert.equal((await agentPlaces({ ask: answering(answer), review: sample, notes, commentable, read })).size, 0, String(answer))
  const failing = async () => {
    throw new Error('the model is down')
  }
  assert.equal((await agentPlaces({ ask: failing, review: sample, notes, commentable, read })).size, 0)
  // A comment about nothing the host shows is not asked about at all.
  let calls = 0
  await agentPlaces({ ask: async () => (calls++, null), review: sample, notes: [note('n2', { target: { kind: 'node', node: 'u16' } })], commentable, read })
  assert.equal(calls, 0)
})
