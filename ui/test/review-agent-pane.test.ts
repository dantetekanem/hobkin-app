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

  // Hidden locally, as verdict handling does: it is the same hobkin when it opens again.
  useReviewAgent.getState().setOpen('change:hobkin:1', false)
  assert.deepEqual(useReviewAgent.getState().of('change:hobkin:1'), { hobkin: 'h7', open: false, busy: false, error: null })
  await useReviewAgent.getState().discuss('change:hobkin:1', command)
  assert.deepEqual(calls.at(-1), ['review.discuss', { id: 'change:hobkin:1' }])
  assert.equal(useReviewAgent.getState().of('change:hobkin:1').open, true)
})

test('a confirmed conflict sends a structured request to the review agent, without a verdict or free text', async () => {
  useReviewAgent.setState({ agents: {} })
  const id = 'pr:org/app/6'
  const recovery = { head: 'd'.repeat(40), start: 'c'.repeat(40), base: 'main', pull: id }
  const calls: unknown[] = []
  const result = await useReviewAgent.getState().discuss(id, async (name, args) => {
    calls.push([name, args])
    return { hobkin: 'h8', started: true, reopened: false, sent: true }
  }, recovery)
  assert.equal(result?.sent, true)
  assert.deepEqual(calls, [['review.discuss', { id, recovery }]])
  assert.equal(useReviewAgent.getState().of(id).open, true)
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

test('explicit close and Escape leave end only the review being closed, unlike navigation', async (t) => {
  const { useView } = await import('../src/app/view-store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const before = hostStore.getState()
  t.after(() => hostStore.setState(before, true))
  hostStore.setState({ home: '/fake' })
  const calls: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: string, args: unknown) => {
    calls.push([name, args]); return { ended: true }
  })
  const a = 'change:project:a', b = 'change:project:b'
  const view = useView.getState
  useReviewAgent.setState({ agents: {} })
  useReviewAgent.getState().setOpen(a, true)
  useReviewAgent.getState().setOpen(b, true)
  useView.setState({ screen: 'work', trail: [], openReview: null })
  view().openReviewFor(a)
  view().openReviewFor(b)
  assert.deepEqual(calls, [])
  view().leave()
  assert.deepEqual(calls, [['review.discuss-end', { id: b }]])
  assert.equal(useReviewAgent.getState().of(b).open, false)
  assert.equal(useReviewAgent.getState().of(a).open, true)
  view().openReviewFor(a)
  view().closeReview()
  assert.deepEqual(calls.at(-1), ['review.discuss-end', { id: a }])
  assert.equal(useReviewAgent.getState().of(a).open, false)
})

test('clicking the pane X requests end even during a pending start, without leaving the review', async (t) => {
  const { createElement } = await import('react')
  const { mountView } = await import('./view-draws.ts')
  const { AgentPane } = await import('../src/features/review/agent/AgentPane.tsx')
  const { useView } = await import('../src/app/view-store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const before = hostStore.getState()
  t.after(() => hostStore.setState(before, true))
  hostStore.setState({ home: '/fake' })
  const id = 'change:project:a'
  const commands: string[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: string, args: { id: string }) => {
    commands.push(name)
    assert.equal(args.id, id)
    return { ended: true }
  })
  useReviewAgent.setState({ agents: {} })
  useView.setState({ screen: 'review', openReview: id, trail: [] })
  let release!: (done: { hobkin: string; started: boolean; reopened: boolean; sent: boolean }) => void
  const starting = useReviewAgent.getState().discuss(id, () => new Promise(resolve => { release = resolve }))
  let returned = false
  const mounted = await mountView(() => useReviewAgent(state => state.of(id).open)
    ? createElement(AgentPane, { review: id, onBack: () => { returned = true }, onRetry: () => {} }) : null)
  try {
    const buttons = (node: typeof mounted.container): typeof mounted.container[] => node.tagName === 'BUTTON' ? [node] : node.childNodes.flatMap(buttons)
    const close = buttons(mounted.container).find(button => button.attributes['aria-label']?.startsWith('Close the review'))
    assert.ok(close)
    await mounted.change(() => close.click())
    assert.equal(returned, true)
    assert.equal(useView.getState().screen, 'review')
    assert.deepEqual(commands, ['review.discuss-end'])
    assert.equal(useReviewAgent.getState().of(id).open, false)
    await mounted.change(() => release({ hobkin: 'h7', started: true, reopened: false, sent: false }))
    await starting
    assert.equal(useReviewAgent.getState().of(id).open, false)
  } finally { await mounted.unmount() }
})
