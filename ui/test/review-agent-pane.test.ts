import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentPaneKey, type PaneKey } from '../src/features/review/agent/AgentPane.tsx'
import { agentShownFor, useReviewAgent, type DiscussCommand } from '../src/features/review/agent/agent-store.ts'

const press = (key: string, more: Partial<PaneKey> = {}): PaneKey => ({ key, meta: false, ctrl: false, alt: false, shift: false, used: false, composing: false, ...more })

test("the review's agent opens beside the review with the hobkin the host names, and hiding it keeps that hobkin", async () => {
  useReviewAgent.setState({ agents: {} })
  const calls: unknown[] = []
  const command: DiscussCommand = async (name, args) => {
    calls.push([name, args])
    return { hobkin: 'h7', started: true, reopened: false, sent: args.text != null }
  }
  assert.equal(agentShownFor('change:hobkin:1', useReviewAgent.getState().agents), false)
  const done = await useReviewAgent.getState().discuss('change:hobkin:1', command, '  Why a lock?  ')
  assert.deepEqual(done, { hobkin: 'h7', started: true, reopened: false, sent: true })
  assert.deepEqual(calls, [['review.discuss', { id: 'change:hobkin:1', text: 'Why a lock?' }]])
  assert.deepEqual(useReviewAgent.getState().of('change:hobkin:1'), { hobkin: 'h7', open: true, busy: false, error: null })
  assert.equal(agentShownFor('change:hobkin:1', useReviewAgent.getState().agents), true)
  // Another review has its own agent, or none yet.
  assert.equal(agentShownFor('change:hobkin:2', useReviewAgent.getState().agents), false)

  // Hidden, as its close button or a verdict does: it is the same hobkin when it opens again.
  useReviewAgent.getState().setOpen('change:hobkin:1', false)
  assert.deepEqual(useReviewAgent.getState().of('change:hobkin:1'), { hobkin: 'h7', open: false, busy: false, error: null })
  await useReviewAgent.getState().discuss('change:hobkin:1', command)
  assert.deepEqual(calls.at(-1), ['review.discuss', { id: 'change:hobkin:1' }])
  assert.equal(useReviewAgent.getState().of('change:hobkin:1').open, true)
})

test("an agent the host cannot start shows beside the review with why, and the next ask clears it", async () => {
  useReviewAgent.setState({ agents: {} })
  const refusing: DiscussCommand = async () => {
    throw new Error('hobkin has no folder for this repository.')
  }
  assert.equal(await useReviewAgent.getState().discuss('pull:o/r#4', refusing), null)
  assert.deepEqual(useReviewAgent.getState().of('pull:o/r#4'), { hobkin: null, open: true, busy: false, error: 'hobkin has no folder for this repository.' })
  const taking: DiscussCommand = async () => ({ hobkin: 'h9', started: true, reopened: false, sent: false })
  await useReviewAgent.getState().discuss('pull:o/r#4', taking)
  assert.deepEqual(useReviewAgent.getState().of('pull:o/r#4'), { hobkin: 'h9', open: true, busy: false, error: null })
})

test('⌘D, and an Escape nothing in the agent used, give the keyboard back to the review; every other key is the agent’s', () => {
  assert.equal(agentPaneKey(press('d', { meta: true })), 'review')
  assert.equal(agentPaneKey(press('D', { meta: true })), 'review')
  assert.equal(agentPaneKey(press('Escape')), 'review')
  // The first Escape while a turn runs asks to stop it: the talk box used it.
  assert.equal(agentPaneKey(press('Escape', { used: true })), null)
  assert.equal(agentPaneKey(press('Escape', { shift: true })), null)
  assert.equal(agentPaneKey(press('Escape', { composing: true })), null)
  assert.equal(agentPaneKey(press('d')), null)
  assert.equal(agentPaneKey(press('d', { meta: true, shift: true })), null)
})
