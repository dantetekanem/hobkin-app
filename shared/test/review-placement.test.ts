import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Note } from '../review/notes.ts'
import { partLines, patchLines, placeComments, takes, toPlace, type Commentable } from '../review/placement.ts'
import type { Review } from '../review/types.ts'

const sample = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const note = (id: string, rest: Partial<Note> = {}): Note => ({ id, step: 's6', target: { kind: 'step' }, intent: 'comment', text: 'x', author: 'user', at: 1, ...rest })
const lines = (startLine: number, endLine: number, side: 'added' | 'deleted' = 'added') => ({ kind: 'lines' as const, fileId: 'src/cli/runtime.mjs', side, startLine, endLine, hash: 'h' })

// What GitHub shows of src/cli/runtime.mjs: one hunk of send's lines, with two lines added and one removed.
const patch = ['@@ -545,6 +545,7 @@ export function send', ' a', ' b', ' c', '+d', '+e', ' f', '-g', ' h'].join('\n')
const commentable: Commentable = new Map([['src/cli/runtime.mjs', patchLines(patch)]])
const at = (line: number, side: 'RIGHT' | 'LEFT' = 'RIGHT') => ({ path: 'src/cli/runtime.mjs', side, line })

test('a diff shows its context lines on both sides, its added lines on the right and its removed lines on the left', () => {
  const shown = patchLines(patch)
  assert.deepEqual([...shown.RIGHT], [545, 546, 547, 548, 549, 550, 551])
  assert.deepEqual([...shown.LEFT], [545, 546, 547, 548, 549, 550])
  assert.deepEqual([[...shown.added], [...shown.removed]], [[548, 549], [549]])
  assert.equal(takes(commentable, { ...at(548), start_line: 546 }), true)
  assert.equal(takes(commentable, { ...at(552), start_line: 550 }), false, 'a range that leaves the hunk is not taken')
})

test('a comment on lines the host shows stays on them; the rule never guesses a place for lines it does not show, or that changed since', () => {
  const notes = [note('n1', { target: lines(546, 548) }), note('n2', { target: lines(550, 553) }), note('n3', { target: lines(600, 601) }), note('n4', { target: lines(546, 546) })]
  const placed = placeComments({ review: sample, notes, commentable, detached: new Set(['n4']) })
  assert.deepEqual(placed.get('n1'), { place: { ...at(548), start_line: 546 } })
  // Lines that leave the hunk keep the last of them the host shows.
  assert.deepEqual(placed.get('n2'), { place: at(551), by: 'rule' })
  assert.equal(placed.has('n3'), false, 'lines the host does not show have no place by rule')
  assert.equal(placed.has('n4'), false, 'lines that no longer hold what it was written on have no place by rule')
  assert.deepEqual(toPlace(sample, notes, commentable, new Set(['n4'])).map((each) => each.id), ['n2', 'n3', 'n4'], 'the agent is asked about every one the rule moved or could not place')
})

test('a comment on a part, a wire or a step goes on the first changed line the host shows of what it is about', () => {
  const placed = placeComments({
    review: sample,
    notes: [
      note('n1', { target: { kind: 'node', node: 'u6' } }),
      // The step's first part, connectMain, has no line in the host's diff, so its second part, send, takes it.
      note('n2'),
      // The test that exercises send is in a file the host does not show: the comment goes on send.
      note('n3', { target: { kind: 'wire', wire: 'exercises:u16>u6' } }),
    ],
    commentable,
  })
  for (const id of ['n1', 'n2', 'n3']) assert.deepEqual(placed.get(id), { place: at(548), by: 'rule' }, id)
})

test('a comment about nothing the host shows has no place, and goes in the review\'s words', () => {
  const placed = placeComments({ review: sample, notes: [note('n1', { target: { kind: 'node', node: 'u16' } })], commentable })
  assert.equal(placed.has('n1'), false)
})

test("the agent's place is taken only where the host shows it, and a comment kept on its own lines is not handed to the agent", () => {
  const notes = [note('n1', { target: lines(546, 548) }), note('n2', { target: { kind: 'node', node: 'u6' } }), note('n3')]
  assert.deepEqual(toPlace(sample, notes, commentable).map((each) => each.id), ['n2', 'n3'])
  const agent = new Map([
    ['n2', { place: at(550), body: 'The new line drops the turn before it ends.' }],
    ['n3', { place: at(700), body: 'Not a line the host shows.' }],
  ])
  const placed = placeComments({ review: sample, notes, commentable, agent })
  assert.deepEqual(placed.get('n2'), { place: at(550), body: 'The new line drops the turn before it ends.', by: 'agent' })
  assert.deepEqual(placed.get('n3'), { place: at(548), by: 'rule' })
})

test("on a change with no code host, a comment may go on any line of the review's parts, on the side the part is on", () => {
  const lines = partLines(sample)
  const send = lines.get('src/cli/runtime.mjs')!
  assert.equal(send.RIGHT.has(540) && send.RIGHT.has(573), true, 'every line of send at head')
  assert.equal(send.RIGHT.has(574), false, 'and no line outside the parts')
  assert.equal(takes(lines, { path: 'src/cli/runtime.mjs', side: 'RIGHT', line: 560, start_line: 548 }), true)
})
