import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beatOf, tellOn, type Facts, type Tale, type TaleEvent } from '../src/features/onboarding/story.ts'

const facts: Facts = { pi: null, connected: [], claude: false, smart: false, asked: null, host: true }
const answers = { replies: {} }

// The bounded StoryQuestion model stops at the next beat.
function allowed(line: number, last: number, event: TaleEvent): number {
  if (event === 'answered') return last + 1
  if (event === 'on') return Math.min(line + 1, last)
  return Math.max(line - 1, 0)
}

test('short and multi-bubble questions cannot be passed by going on', () => {
  for (const [at, next] of [['goals', 'goals-said'], ['usage', 'needs']] as const) {
    const last = beatOf(at, answers, facts).lines.length - 1
    for (let line = 0; line <= last; line++) {
      const before: Tale = { at, line, trail: [], ended: null }
      for (const event of ['on', 'back', 'answered'] as const) {
        const after = tellOn(before, event, { ...answers, goals: ['job'], usage: false }, facts)
        assert.equal(after.at, event === 'answered' ? next : at)
        assert.equal(after.at === next ? last + 1 : after.line, allowed(line, last, event))
      }
    }
  }
})
