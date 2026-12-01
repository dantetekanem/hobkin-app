import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tellOn, type Facts, type Tale, type TaleEvent } from '../src/features/onboarding/story.ts'

const facts: Facts = { pi: null, connected: [], claude: false, smart: false, asked: null }
const answers = { replies: {} }
const initial: Tale = { at: 'goals', line: 0, trail: [], ended: null }

// The bounded StoryQuestion model stops at the next beat.
function allowed(line: number, event: TaleEvent): number {
  if (event === 'answered') return 2
  if (event === 'on') return Math.min(line + 1, 1)
  return Math.max(line - 1, 0)
}

function compare(before: Tale, event: TaleEvent, after: Tale) {
  assert.equal(after.at === 'goals-said' ? 2 : after.line, allowed(before.line, event))
  assert.equal(after.at, event === 'answered' ? 'goals-said' : 'goals')
}

test('the goals question holds on its last bubble until answered', () => {
  const second = tellOn(initial, 'on', answers, facts)
  for (const before of [initial, second]) {
    for (const event of ['on', 'back', 'answered'] as const) {
      compare(before, event, tellOn(before, event, { ...answers, goals: ['job'] }, facts))
    }
  }
  assert.throws(() => compare(second, 'on', { ...second, at: 'goals-said' }))
})
