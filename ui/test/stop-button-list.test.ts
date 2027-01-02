import { keyLabel } from '../src/lib/platform.ts'
import assert from 'node:assert/strict'
import { after, mock, test } from 'node:test'
import { cloneElement, createElement, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import type { HobkinSummary } from '../../shared/protocol/hobkins.ts'
import type { StopControlTarget } from '../../shared/protocol/snapshot.ts'
import type { TalkAgent } from '../src/features/work/talk.ts'
import type { TalkBox, TalkControls } from '../src/features/work/use-talk-controls.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

// The list on the round Stop button draws in place, so its entries are clicked as the user clicks them. The parts of the
// main chat's box that need a real page are stood in for.
readViews({
  'components/ui/tooltip.tsx': {
    Tooltip: passing,
    TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) => cloneElement(render, undefined, children),
    TooltipContent: passing,
  },
  'motion/react': { motion: stillMotion, AnimatePresence: passing },
  'features/chat/AttachmentTray.tsx': { AttachButton: () => null, AttachmentTray: () => null, SentImages: () => null },
  'features/chat/ChatAvatar.tsx': { ChatAvatar: () => null },
  'features/chat/PromptEditor.tsx': { PromptEditor: () => null, AgentPromptEditor: () => null },
  'features/chat/SlashPanel.tsx': { SlashPanel: () => null, slashRowId: () => '' },
  'features/chat/StatusLine.tsx': { StatusLine: () => null },
})
const { HostConnection } = await import('../src/lib/host/connection.ts')
/** The turns the host was asked to stop, by their runs. */
const stopped: string[] = []
mock.method(HostConnection.prototype, 'command', (name: string, args: { target?: { runId: string } }) => {
  if (name === 'execution.stop' && args.target) stopped.push(args.target.runId)
  return new Promise(() => {})
})
const { hostStore } = await import('../src/lib/host/index.ts')
const { useChat } = await import('../src/features/chat/chat-store.ts')
const { Composer } = await import('../src/features/chat/Composer.tsx')
const { SendButton } = await import('../src/features/chat/TalkControls.tsx')
const { useTalkControls } = await import('../src/features/work/use-talk-controls.ts')
after(() => mock.restoreAll())

const turn = (kind: 'main' | 'run', runId: string): StopControlTarget => ({ kind, runId, generation: `generation-${runId}`, parentId: null, rootId: runId, label: runId, canStop: true, canForce: true })
const hobkin: HobkinSummary = {
  id: 'a1b2c3d4', title: 'Fix the tests', cwd: '/tmp', engine: { kind: 'tier', tier: 'mid' }, state: 'working', turns: 2, run: 'hobkin:a1b2c3d4:2',
  last: null, waiting: null, createdAt: '2026-11-25T09:00:00.000Z',
}
// The main chat, a run and a durable Hobkin, each in a turn that can be stopped.
hostStore.setState({
  home: '/h', epoch: 1, link: 'open', owner: { state: 'live', limits: { images: 4, imageBytes: 1 } },
  snapshot: { stopControls: { home: '/h', epoch: 'e', targets: [turn('main', 'turn:A'), turn('run', 'once:recap'), turn('run', hobkin.run!)] }, hobkins: [hobkin] },
})

type Node = Awaited<ReturnType<typeof mountView>>['container']
const buttons = (node: Node): Node[] => (node.tagName === 'BUTTON' ? [node] : node.childNodes.flatMap(buttons))
/** The list's entry the user clicks, by its words. */
function entry(page: Node, label: string): Node {
  const found = buttons(page).find((button) => button.childNodes[0]?.textContent === label)
  assert.ok(found, `the list has a ${label} entry to click`)
  return found
}
/** The entries that send the box's words, in the list's order. */
const SENDING = ['Steer', 'Send after the turn', 'Stop and send now']

test('in the main chat Stop stops the turn, and each other entry sends the words as its key does', async () => {
  const actions = useChat.getState()
  const calls: unknown[][] = []
  useChat.setState({
    send: async (...args: unknown[]) => (calls.push(['send', ...args]), true),
    sendDuring: async (during) => (calls.push(['send during', during]), true),
    stop: (...args: unknown[]) => void calls.push(['stop', ...args]),
  })
  const scroll = { scroller: { current: null }, content: { current: null }, pinned: true, jumpToLatest() {}, stick() {}, scrollByPage() {}, onScroll() {} }
  const view = await mountView(() => createElement(Composer, { scroll, followWithin: { current: null } }))
  try {
    for (const label of SENDING) {
      assert.notEqual(entry(view.container, label).attributes.disabled, undefined, `with an empty box ${label} has nothing to send`)
      await view.change(() => entry(view.container, label).click())
    }
    await view.change(() => entry(view.container, 'Stop').click())
    assert.deepEqual(calls.splice(0), [['stop']], 'Stop works with an empty box')

    await view.change(() => useChat.getState().change({ type: 'typed', text: 'Only weekdays' }))
    for (const label of [...SENDING, 'Stop']) await view.change(() => entry(view.container, label).click())
    assert.deepEqual(calls, [['send'], ['send during', 'follow-up'], ['send during', 'interrupt'], ['stop']], 'Enter steers, Alt+Enter follows up, Control+Command+Enter interrupts')
    assert.equal(entry(view.container, 'Stop and send now').childNodes[1]?.textContent, keyLabel('⌃⌘↵'))
  } finally {
    await view.unmount()
    useChat.setState(actions)
  }
})

/** An agent's talk box as its page draws it: the controls every box shares, given to the button. */
function agentBox(agent: TalkAgent, draft: string) {
  const sent: unknown[][] = []
  const box: TalkBox = {
    canSend: draft !== '',
    empty: draft === '',
    queued: false,
    send: (words, queue) => void sent.push([words, queue]),
    setDraft() {},
    dropNotes() {},
    setProblem() {},
  }
  let controls: TalkControls | undefined
  function Box() {
    controls = useTalkControls(agent, box)
    return createElement(SendButton, { turnRunning: controls.working, canSend: box.canSend, stopping: controls.stopping, onStop: controls.stop, onSendKey: controls.runSendKey })
  }
  /** Enter in the box, with optional sending modifiers. */
  const press = (held: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) =>
    controls!.onKeyDown({ key: 'Enter', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...held, defaultPrevented: false, nativeEvent: { isComposing: false } } as unknown as KeyboardEvent<HTMLTextAreaElement>)
  return { Box, sent, press }
}

const agents: [string, TalkAgent, string][] = [
  ['a run', { kind: 'run', run: 'once:recap' }, 'once:recap'],
  ['a durable Hobkin', { kind: 'hobkin', id: hobkin.id }, hobkin.run!],
]
for (const [who, agent, run] of agents) {
  test(`in ${who}'s talk box Stop stops its turn, and each other entry sends the words as its key does in that box`, async () => {
    const empty = agentBox(agent, '')
    const view = await mountView(() => createElement(empty.Box))
    try {
      for (const label of SENDING) {
        assert.notEqual(entry(view.container, label).attributes.disabled, undefined, `with an empty box ${label} has nothing to send`)
        await view.change(() => entry(view.container, label).click())
      }
      assert.deepEqual(empty.sent, [])
      await view.change(() => entry(view.container, 'Stop').click())
      assert.deepEqual(stopped.splice(0), [run], 'Stop works with an empty box')
    } finally {
      await view.unmount()
    }

    const typed = agentBox(agent, 'Only weekdays')
    const page = await mountView(() => createElement(typed.Box))
    try {
      for (const label of SENDING) await page.change(() => entry(page.container, label).click())
      const clicked = typed.sent.splice(0)
      for (const held of [{}, { altKey: true }, { ctrlKey: true, metaKey: true }]) typed.press(held)
      assert.deepEqual(clicked, [[undefined, undefined], [undefined, 'follow-up'], [undefined, 'interrupt']])
      assert.deepEqual(clicked, typed.sent, 'Steer is Enter, Send after the turn Alt+Enter, and Stop and send now Control+Command+Enter')
      typed.press({ metaKey: true })
      typed.press({ ctrlKey: true })
      assert.equal(typed.sent.length, 3, 'bare Command+Enter and Control+Enter do not interrupt')
    } finally {
      await page.unmount()
    }
  })
}
