import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addLink, blankProject, boardMove, currentTake, decodeProjects, handoff, inFolder, itemPath, localCommits,
  makeItem, newTake, review, sourceStatus, fingerprint, decisionPacket, materialPaths, type Project,
} from '../src/features/projects/model.ts'

const frame = makeItem('one', 'Art', { title: 'The landing', path: 'stills/landing.jpg', body: 'Empty house' }, 10)
const note = makeItem('two', 'Note', { title: 'Camera', path: '', body: 'Stay low.' }, 12)
const story: Project = {
  ...blankProject('a', 'The opening', '/Film', 'Night 1'),
  items: [frame, note], board: ['one', 'two'], links: [{ from: 'one', to: 'two' }],
}

test('a scope can be a whole folder or a slice; relative sources and agent matching respect component boundaries', () => {
  assert.equal(itemPath(story, frame.path), '/Film/Night 1/stills/landing.jpg')
  assert.equal(itemPath({ ...story, scope: '' }, 'Read me.md'), '/Film/Read me.md')
  assert.equal(inFolder('/Film/Night 1/Scene', '/Film/Night 1'), true)
  assert.equal(inFolder('/Film/Night 10', '/Film/Night 1'), false)
  assert.equal(inFolder('/Film/Night 1', '/Film/Night 1'), true)
  for (const path of ['/Film/take.jpg', '../take', 'img/../take', '.', 'bad//take', '~/Secrets', '.git/config', '']) {
    assert.equal(itemPath(story, path), null)
  }
  assert.equal(itemPath({ ...story, scope: '../elsewhere' }, frame.path), null)
})

test('changing or restoring a take archives its decision and pins, never carrying them onto the new take', () => {
  const pinned = { ...frame, comments: [{ text: 'Too bright', pin: { x: 0.25, y: 0.5 } }] }
  const decided = review(pinned, 'revise')
  const edited = newTake(decided, { ...frame, title: 'Later' }, 30)
  assert.equal(edited.decision, 'open')
  assert.deepEqual(edited.comments, [])
  assert.deepEqual(edited.previous, [currentTake(decided)])
  assert.equal(edited.previous[0]?.comments[0]?.pin?.x, 0.25)
  assert.equal(review(decided, 'revise').decision, 'open')
  assert.equal(review(decided, 'keep').decision, 'keep')
  const restored = newTake(review(edited, 'keep'), edited.previous[0]!, 40)
  assert.deepEqual([restored.title, restored.decision, restored.comments.length], [frame.title, 'open', 0])
  assert.deepEqual(restored.previous.map(t => t.decision), ['revise', 'keep'])
  assert.equal('previous' in restored.previous[1]!, false)
  assert.equal(restored.id, frame.id)
})

test('a new file at the same path cannot inherit its predecessor’s decision or comments', async () => {
  const original = await fingerprint('data:image/jpeg;base64,YWJj', true)
  assert.equal(original, await fingerprint('abc', false))
  const replacement = await fingerprint('data:image/jpeg;base64,eHl6', true)
  const reviewed = review({ ...frame, stamp: original, comments: [{ text: 'Quiet here' }] }, 'keep')
  assert.equal(sourceStatus(reviewed, undefined), 'waiting')
  assert.equal(sourceStatus(reviewed, original), 'current')
  assert.equal(sourceStatus(reviewed, replacement), 'changed')
  const next = newTake(reviewed, reviewed, 80)
  assert.equal(next.stamp, undefined)
  assert.equal(next.previous[0]?.stamp, original)
  assert.equal(sourceStatus(next, replacement), 'current')
  assert.equal(next.decision, 'open')
  assert.deepEqual(next.comments, [])
  assert.equal(sourceStatus(note, undefined), 'current')
})

test('ordering and map links refer to stable items rather than frame numbers', () => {
  assert.deepEqual(boardMove(story.board, frame.id, 1), ['two', 'one'])
  assert.equal(boardMove(story.board, frame.id, -1), story.board)
  assert.equal(boardMove(story.board, 'other', 1), story.board)
  for (const [from, to] of [['one', 'two'], ['one', 'one'], ['two', 'one'], ['one', 'missing']] as const) {
    assert.equal(addLink(story, from, to), story)
  }
  assert.deepEqual(addLink({ ...story, links: [] }, 'two', 'one').links, [{ from: 'two', to: 'one' }])
})

test('a work brief carries the selected take, pins and direct references only', () => {
  const item = review({ ...frame, comments: [{ text: 'Dim the lamp', pin: { x: 0.33, y: 0.75 } }] }, 'revise')
  const text = handoff({ ...story, items: [item, note, { ...note, id: 'private', title: 'Other material' }] }, item)
  for (const fact of ['The opening', 'The landing', '/Film/Night 1/stills/landing.jpg', 'Camera', 'Dim the lamp', '33%', '75%']) assert.ok(text.includes(fact), fact)
  assert.ok(!text.includes('Other material'))
})

test('a batch of Finder paths adds only unique, new references inside the chosen subfolder', () => {
  const batch = materialPaths(story, '/Film/Night 1/stills/sky.JPG\n/Film/Night 1/stills/landing.jpg\nstills/sky.JPG\n Story/script.json \n/Film/Night 10/wrong.jpg\n../escape.txt\n\n')
  assert.deepEqual(batch, { paths: ['stills/sky.JPG', 'Story/script.json'], skipped: 4 })
  assert.deepEqual(materialPaths({ ...story, root: '~/Film' }, '/home/demo/Film/Night 1/out.jpg', '/home/demo/Film/Night 1').paths, ['out.jpg'])
})

test('the decision packet preserves stable ids and take identity, omitting unrelated notes and drafts', () => {
  const checked = review({ ...frame, stamp: 'a'.repeat(64), comments: [{ text: 'Move left' }] }, 'revise')
  const packet = decisionPacket({ ...story, items: [checked, note] })
  assert.equal(packet.project, story.id)
  assert.deepEqual(packet.decisions, [{ id: frame.id, title: frame.title, take: 1, path: frame.path, sha256: checked.stamp, decision: 'revise', comments: checked.comments }])
})

test('a malformed shelf is rejected rather than silently replacing the user’s projects', () => {
  const roundTrip = (value: unknown) => decodeProjects(JSON.stringify([value]))
  assert.deepEqual(roundTrip(story), [story])
  for (const broken of [null, { ...story, items: [frame, frame] }, { ...story, scope: '..' }, { ...story, board: ['no'] },
    { ...story, links: [{ from: 'one', to: 'no' }] }, { ...story, tables: [null] },
    { ...story, items: [note, { ...frame, previous: [{}] }] }]) assert.throws(() => roundTrip(broken))
  assert.throws(() => decodeProjects(JSON.stringify([story, story])))
})

test('local Git activity shows only commit entries, newest first, not identities or arbitrary reflog messages', () => {
  const log = (hash: string, line: string) => `${'a'.repeat(40)} ${hash.repeat(40)} User <private@example.invalid> 1800000000 -0500\t${line}`
  const rows = localCommits([log('b', 'commit (initial): First cut'), log('c', 'checkout: moving from main to else'),
    'not a record', log('d', 'commit (amend): Later cut')].join('\n'))
  assert.deepEqual(rows, [{ id: 'dddddddd', title: 'Later cut', at: 1800000000000 }, { id: 'bbbbbbbb', title: 'First cut', at: 1800000000000 }])
})
