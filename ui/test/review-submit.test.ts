import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import type { Verdict } from '#shared/review/verdict.ts'
import { pressKey, type KeyEffects } from '../src/features/review/keys.ts'
import { submitKey, submitOf, type SubmitLine, type SubmitPress } from '../src/features/review/panel/foot.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { createVerdictChoices, type VerdictCommands } from '../src/features/review/verdict.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const CHANGE = 'change:hobkin:7d02c9'
const PULL = 'pr:acme/shop/482'
const THEIRS = { author: 'dev', mine: false }

/** Each line as the reader sees it: its words and its key. */
const shown = (lines: readonly SubmitLine[]) => lines.map((line) => [line.label, line.keys ?? null])
/** What each line does: the host's verdict it shows and then gives, or the discussion, or Remove. */
const sends = (lines: readonly SubmitLine[]) => lines.map((line) => (line.kind === 'verdict' ? line.verdict : line.kind))
const press = (key: string, more: Partial<SubmitPress> = {}): SubmitPress => ({ key, meta: false, ctrl: false, alt: false, shift: false, repeat: false, onButton: false, ...more })

test("Submit lists the review's own choices, each with its key, in one order: a finished change's, the user's own pull request's and someone else's", () => {
  const change = submitOf(CHANGE, undefined, 0)
  assert.deepEqual(shown(change.lines), [['Approve and merge', 'M'], ['Approve', 'A'], ['Request changes', 'R'], ['Remove', null]])
  // A finished change's Request changes is the host's verdict that takes the comments and questions back to its agent.
  assert.deepEqual(sends(change.lines), ['approve-merge', 'approve', 'request-changes', 'remove'])

  const own = submitOf(PULL, { author: 'me', mine: true }, 0)
  assert.deepEqual(shown(own.lines), [['Approve and merge', 'M'], ['Approve', 'A'], ['Request changes', 'R'], ['Publish comments', 'P'], ['Remove', null]])
  assert.deepEqual(sends(own.lines), ['approve-merge', 'approve', 'request-changes', 'comment', 'remove'])

  const theirs = submitOf(PULL, THEIRS, 0)
  assert.deepEqual(shown(theirs.lines), [['Approve', 'A'], ['Request changes', 'R'], ['Publish comments', 'P'], ['Remove the review', null]])
  assert.equal(theirs.why, 'This pull request is by dev: merging or closing it is left to them.')
  assert.deepEqual(shown(submitOf(PULL, undefined, 0).lines), shown(theirs.lines), 'a review from before its owner was recorded reads as someone else’s')
})

test('F opens the separate force-push confirmation only when offered; repeats and modifiers never send', () => {
  const { lines } = submitOf(CHANGE, undefined, 0)
  assert.deepEqual(submitKey(press('f'), lines, null), { do: 'none' })
  assert.deepEqual(submitKey(press('f'), lines, null, true), { do: 'show-push' })
  assert.deepEqual(submitKey(press('F', { shift: true }), lines, null, true), { do: 'none' })
  assert.deepEqual(submitKey(press('f', { repeat: true }), lines, null, true), { do: 'none' })
  assert.equal(submitKey(press('f', { meta: true }), lines, null, true), null)
})

test('while questions wait, discussing them with the agent comes first', () => {
  const [first, ...rest] = submitOf(CHANGE, undefined, 2).lines
  assert.deepEqual(first, { kind: 'discuss', label: 'Discuss with the agent', keys: 'D', questions: 2 })
  assert.deepEqual(rest, submitOf(CHANGE, undefined, 0).lines)
  assert.equal(submitOf(PULL, THEIRS, 1).lines[0]!.kind, 'discuss')
})

test('the keys: S opens Submit, A and M open it on their choice, X does nothing, \\ hides the panel or brings it back, and ⇧S still goes to Make it a stack', () => {
  for (const look of ['graph', 'code'] as const) {
    const session = createSession(sample, createReviewMemory(memoryStorage()), null, { look })
    const heard: string[] = []
    const effects: KeyEffects = {
      panelKey: () => false,
      proofKey: () => {},
      codeKey: () => false,
      submit: () => void heard.push('submit'),
      verdict: (kind) => void heard.push(kind),
      toggleSteps: () => void heard.push('panel'),
      focusStack: () => void heard.push('stack'),
    }
    const key = (name: string, shift = false) => pressKey(session.getState(), { key: name, shift, alt: false }, effects)
    assert.deepEqual(['s', 'A', 'm', '\\'].map((name) => key(name)), [true, true, true, true], look)
    assert.deepEqual([key('x'), key('X')], [false, false], `${look}: X is no key of the review`)
    assert.equal(key('S', true), true)
    assert.deepEqual(heard, ['submit', 'approve', 'approve-merge', 'panel', 'stack'], look)
  }
})

test('in Submit a key shows what its choice will do, and the same key or Enter does it; Escape closes it with nothing done', async () => {
  const calls: string[] = []
  const command = (async (name: string, args: { verdict: Verdict }) => {
    calls.push(`${name} ${args.verdict}`)
    return name === 'review.preview' ? { verdict: args.verdict, lines: [`What ${args.verdict} does.`], confirm: 'c'.repeat(64) } : { message: `Done: ${args.verdict}` }
  }) as unknown as VerdictCommands
  const choices = createVerdictChoices({ id: CHANGE, head: 'a'.repeat(40), command, saveNotes: async () => {}, current: () => true })
  const { lines } = submitOf(CHANGE, undefined, 0)
  /** Submit hearing a key, and doing what it says with the review's verdict. */
  const hear = async (key: string, more: Partial<SubmitPress> = {}) => {
    const action = submitKey(press(key, more), lines, choices.armed())
    if (action?.do === 'press') await choices.press(action.verdict)
    if (action?.do === 'close') choices.cancel()
    return action
  }
  const done = () => calls.filter((call) => call.startsWith('review.verdict'))

  assert.deepEqual(await hear('a'), { do: 'press', verdict: 'approve' })
  assert.deepEqual(calls, ['review.preview approve'], 'the first press shows what it will do, and does nothing')
  assert.deepEqual(await hear('a', { repeat: true }), { do: 'none' }, 'a key held down never gives the second press')
  await hear('A')
  assert.deepEqual(done(), ['review.verdict approve'], 'the same key again does it')

  await hear('m')
  assert.deepEqual(await hear('Enter'), { do: 'press', verdict: 'approve-merge' }, 'Enter does the choice shown')
  assert.deepEqual(done(), ['review.verdict approve', 'review.verdict approve-merge'])
  assert.equal(await hear('Enter', { onButton: true }), null, 'on a choice, Enter and Space are its own click')
  assert.deepEqual(await hear('Enter'), { do: 'none' }, 'with nothing shown, Enter does nothing')

  await hear('r')
  assert.equal(choices.armed(), 'request-changes')
  assert.deepEqual(await hear('Escape'), { do: 'close' })
  assert.equal(choices.armed(), null)
  assert.equal(done().length, 2, 'Escape closed it with nothing done')
})

test("Submit keeps every other key from the review underneath: ⌘D opens the review's agent, and Up and Down walk its lines", () => {
  const { lines } = submitOf(PULL, THEIRS, 1)
  assert.deepEqual(submitKey(press('d'), lines, null), { do: 'discuss' })
  assert.deepEqual(submitKey(press('d', { meta: true }), lines, null), { do: 'discuss' })
  assert.deepEqual(submitKey(press('p'), lines, null), { do: 'press', verdict: 'comment' })
  assert.deepEqual(submitKey(press('m'), lines, null), { do: 'none' }, "someone else's pull request is not the user's to merge")
  for (const key of ['x', 's', 'j', '1', ' ']) assert.deepEqual(submitKey(press(key), lines, null), { do: 'none' }, key)
  assert.deepEqual(submitKey(press('ArrowDown'), lines, null), { do: 'walk', by: 1 })
  assert.deepEqual(submitKey(press('ArrowUp'), lines, null), { do: 'walk', by: -1 })
  // Tab moves between controls, and the window's ⌘ keys stay the window's.
  assert.equal(submitKey(press('Tab'), lines, null), null)
  assert.equal(submitKey(press('/', { meta: true }), lines, null), null)
  // With no question waiting, D is nothing in Submit; ⌘D still opens the agent.
  assert.deepEqual(submitKey(press('d'), submitOf(CHANGE, undefined, 0).lines, null), { do: 'none' })
})
