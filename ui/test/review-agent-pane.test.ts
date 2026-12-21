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
  // An open composer menu can consume Escape before the pane sees it.
  assert.equal(agentPaneKey(press('Escape', { used: true })), null)
  assert.equal(agentPaneKey(press('Escape', { shift: true })), null)
  assert.equal(agentPaneKey(press('Escape', { composing: true })), null)
  assert.equal(agentPaneKey(press('d')), null)
  assert.equal(agentPaneKey(press('d', { meta: true, shift: true })), null)
})

test('switching reviews, leaving with Escape, and closing the review never end its agent', async (t) => {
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
  let release!: (done: Awaited<ReturnType<DiscussCommand>>) => void
  useView.setState({ screen: 'work', trail: [], openReview: null })
  view().openReviewFor(b)
  const starting = useReviewAgent.getState().discuss(b, () => new Promise(resolve => { release = resolve }))
  view().openReviewFor(a)
  assert.equal(useReviewAgent.getState().of(b).busy, true)
  assert.equal(useReviewAgent.getState().of(b).open, true)
  view().openReviewFor(b)
  view().leave()
  assert.deepEqual(calls, [])
  assert.equal(useReviewAgent.getState().of(b).open, false)
  assert.equal(useReviewAgent.getState().of(a).open, true)
  release({ hobkin: 'h7', started: true, reopened: false, sent: false })
  await starting
  assert.deepEqual(useReviewAgent.getState().of(b), { hobkin: 'h7', open: false, busy: false, error: null })
  view().openReviewFor(a)
  view().closeReview()
  assert.deepEqual(calls, [])
  assert.equal(useReviewAgent.getState().of(a).open, false)
})

test('clicking the pane X leaves a pending start alone, preserves its identity, and does not leave the review', async (t) => {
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
    assert.deepEqual(commands, [])
    assert.deepEqual(useReviewAgent.getState().of(id), { hobkin: null, open: false, busy: true, error: null })
    await mounted.change(() => release({ hobkin: 'h7', started: true, reopened: false, sent: false }))
    await starting
    assert.deepEqual(useReviewAgent.getState().of(id), { hobkin: 'h7', open: false, busy: false, error: null })
  } finally { await mounted.unmount() }
})

test('Escape in a working review agent composer returns to the review instead of arming Stop', async (t) => {
  const { mountView } = await import('./view-draws.ts')
  const { useTalkControls } = await import('../src/features/work/use-talk-controls.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const before = hostStore.getState()
  t.after(() => hostStore.setState(before, true))
  const hobkin = 'a1b2c3d4'
  const run = `hobkin:${hobkin}:1`
  const home = '/fake'
  const summary = {
    id: hobkin, title: 'Review abc1234: Example', cwd: '/tmp', engine: { kind: 'tier', tier: 'high' },
    state: 'working', turns: 1, run, last: null, waiting: null, createdAt: '2026-11-25T09:00:00.000Z',
  } as const
  const commands: string[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: string) => {
    if (name === 'slash.list') return { commands: [] }
    commands.push(name)
  })
  hostStore.setState({
    home, link: 'open', epoch: 1, snapshotReady: true, owner: { state: 'live', limits: { images: 4, imageBytes: 1 } },
    snapshot: {
      hobkins: [summary],
      stopControls: { home, epoch: 'e', targets: [{ kind: 'run', runId: run, generation: 'g', parentId: null, rootId: run, label: 'Run', canStop: true, canForce: true }] },
    },
  })
  const agent = { kind: 'hobkin', id: hobkin } as const
  const noop = () => {}
  let controls: ReturnType<typeof useTalkControls> | undefined
  const box = {
    escapeStopsTurn: false, canSend: false, empty: true, queued: false,
    send: noop, setDraft: noop, dropNotes: noop, setProblem: noop,
  }
  const mounted = await mountView(() => { controls = useTalkControls(agent, box); return null })
  try {
    assert.ok(controls?.working, 'a stoppable turn is running')
    const escape = { key: 'Escape', nativeEvent: { isComposing: false } } as Parameters<typeof controls.onKeyDown>[0]
    const beforeEscape = commands.length
    await mounted.change(() => {
      const used = controls?.onKeyDown(escape)
      assert.equal(used, false)
      assert.equal(agentPaneKey(press('Escape', { used })), 'review')
      assert.equal(controls?.onKeyDown(escape), false, 'a repeated Escape also does not stop the turn')
    })
    assert.equal(controls?.stopArmed, false)
    assert.deepEqual(commands.slice(beforeEscape), [])
  } finally { await mounted.unmount() }
})
