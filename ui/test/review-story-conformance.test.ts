import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { backToStep, focusNode, goToStep, progressOf, startStory, type StoryState } from '../src/features/review/story/story.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const review = { ...sample, story: sample.story.slice(0, 3) }
const node = review.nodes[0]!.id

type Projection = { step: number; seen: number[]; away: boolean }
type Action = { kind: 'visit'; index: number } | { kind: 'detour' | 'return' | 'reopen' }

function project(state: StoryState): Projection {
  return {
    step: state.step,
    seen: state.seen.map(id => review.story.findIndex(step => step.id === id)).sort(),
    away: state.detour !== null,
  }
}

// The four action relations of ReviewStory.tla over this fixed three-step fixture.
function allowed(before: Projection, action: Action, after: Projection) {
  let step = before.step
  if (action.kind === 'visit') step = action.index
  if (action.kind === 'reopen') step = 0
  if (action.kind === 'return') assert.equal(before.away, true)
  const seen = [...new Set([...before.seen, step])].sort()
  assert.deepEqual(after, { step, seen, away: action.kind === 'detour' })
}

function execute(state: StoryState, action: Action): StoryState {
  switch (action.kind) {
    case 'visit': return goToStep(review, state, action.index).state
    case 'detour': return focusNode(review, state, node, { alone: true }).state
    case 'return': return backToStep(review, state).state
    case 'reopen': return startStory(review, progressOf(review, state))
  }
}

test('passive navigation transitions conform to the bounded story model', () => {
  const initial = startStory(review)
  assert.deepEqual(project(initial), { step: 0, seen: [0], away: false })
  const queue = [initial]
  const checked = new Set<string>()
  while (queue.length) {
    const state = queue.shift()!
    const before = project(state)
    const key = JSON.stringify(before)
    if (checked.has(key)) continue
    checked.add(key)
    const actions: Action[] = [0, 1, 2].map(index => ({ kind: 'visit', index }))
    actions.push({ kind: 'detour' }, { kind: 'reopen' })
    if (before.away) actions.push({ kind: 'return' })
    for (const action of actions) {
      const after = execute(state, action)
      allowed(before, action, project(after))
      queue.push(after)
    }
  }
  assert.equal(checked.size, 16)
})

test('the comparator rejects an incompatible visit that forgets seen marks', () => {
  const before = project(goToStep(review, startStory(review), 1).state)
  const after = project(goToStep(review, startStory(review), 2).state)
  assert.throws(() => allowed(before, { kind: 'visit', index: 2 }, after), assert.AssertionError)
})
