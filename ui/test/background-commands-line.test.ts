import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createElement, type ReactNode } from 'react'
import type { BackgroundCommand } from '#shared/protocol/background-commands.ts'
import { mountView, passing, readViews } from './view-draws.ts'

const MOTION_PROPS = new Set(['initial', 'animate', 'exit', 'transition', 'whileTap', 'layout', 'layoutId'])
type Props = Record<string, unknown> & { children?: ReactNode }
const plain = (tag: string, dropped: ReadonlySet<string>) =>
  function Plain({ children, ...rest }: Props) {
    return createElement(tag, Object.fromEntries(Object.entries(rest).filter(([key]) => !dropped.has(key))), children)
  }
const motion = { button: plain('button', MOTION_PROPS), div: plain('div', MOTION_PROPS), li: plain('li', MOTION_PROPS) }

const sent: [string, unknown][] = []
let output: () => Promise<unknown> = async () => ({ id: 'copy', stdout: 'copied 1\n', stderr: 'slow disk\n', truncated: true })
const host = await import('../src/lib/host/index.ts')
readViews({
  'motion/react': { ...(await import('motion/react')), AnimatePresence: passing, motion },
  'components/ui/button.tsx': { Button: plain('button', new Set(['variant', 'size'])) },
  'features/agent-activity/TaskList.tsx': { useRoom: () => 400, Tasks: () => null },
  'features/schedules/text-measure.ts': { useTextMeasure: () => (text: string) => text.length * 6 },
  'lib/host/index.ts': {
    ...host,
    runCommand: (name: string, args: unknown) => {
      sent.push([name, args])
      return name === 'background.output' ? output() : Promise.resolve({})
    },
  },
})
const { hostStore } = host
const { useDrop } = await import('../src/features/agent-activity/drop.ts')
const { ChatCommands, CommandsLine } = await import('../src/features/background-commands/CommandsLine.tsx')

const { ScheduleLineView } = await import('../src/features/schedules/ScheduleLine.tsx')
const { ScheduleRing } = await import('../src/features/schedules/ScheduleRing.tsx')
const { useScheduleList } = await import('../src/features/schedules/use-schedules.ts')

// The schedules line listens for its key on the window, which a test has none of.
globalThis.addEventListener ??= () => {}
globalThis.removeEventListener ??= () => {}

const before = hostStore.getState()
afterEach(() => {
  hostStore.setState(before, true)
  useDrop.setState({ open: null, owner: null })
  useScheduleList.setState({ open: null })
  sent.length = 0
})

const copy: BackgroundCommand = { id: 'copy', owner: { kind: 'main' }, name: 'Copy photos', state: 'running', startedAt: new Date(Date.now() - 90_000).toISOString() }
const other: BackgroundCommand = { ...copy, id: 'other', owner: { kind: 'hobkin', id: 'abcd1234' }, name: 'Build the site' }
const show = (...backgroundCommands: BackgroundCommand[]) => hostStore.setState({ snapshot: { ...before.snapshot, backgroundCommands } })

type Page = Awaited<ReturnType<typeof mountView>>
const button = (page: Page, text: string) => {
  const found = page.container.querySelectorAll('button').find((each) => each.textContent.includes(text))
  assert.ok(found, `a button that says ${text}`)
  return found
}
const shownLabel = (page: Page, text: string) => button(page, text).querySelector('[aria-hidden="false"]')?.textContent

async function withPage(tree: () => ReactNode, run: (page: Page) => Promise<void>) {
  const page = await mountView(tree, true)
  try {
    await run(page)
  } finally {
    await page.unmount()
  }
}

test('an agent’s line shows its own commands alone, and nothing with none', async () => {
  show(copy, other)
  await withPage(() => createElement(CommandsLine, { agentId: 'hobkin:abcd1234', hue: 10 }), async (page) => {
    await page.change(() => button(page, '1 command').click())
    assert.match(page.container.textContent, /Build the site/)
    assert.doesNotMatch(page.container.textContent, /Copy photos/)
    await page.change(() => show(copy))
    assert.equal(page.container.textContent, '')
    await page.change(() => show(copy, { ...other, id: 'another' }))
    assert.equal(button(page, '1 command').getAttribute('aria-expanded'), 'false', 'a new command does not reopen an expired list')
  })
})

test('the dock marks a live background command only on its owner and keeps its schedule and research badges', async () => {
  const update = (state: BackgroundCommand['state']) => hostStore.setState({
    home: 'fixture',
    snapshot: { ...before.snapshot, backgroundCommands: [copy, { ...other, state }], agentSchedules: [{ id: 'timer', owner: other.owner, state: 'waiting' }] },
  })
  update('running')
  const face = (agentId: string) => createElement(ScheduleRing, { agentId, activeResearch: true, children: 'Agent' })
  await withPage(() => createElement('div', null, face('hobkin:abcd1234'), face('abcd1234')), async (page) => {
    const terminal = () => page.container.querySelectorAll('[aria-label="Active background command"]')
    assert.equal(terminal().length, 1)
    assert.equal(terminal()[0]?.parentNode?.getAttribute('data-schedules'), 'breathes')
    assert.ok(terminal()[0]?.parentNode?.querySelector('[aria-label="Active schedule"]'))
    assert.ok(terminal()[0]?.parentNode?.querySelector('[aria-label="Active autoresearch"]'))
    await page.change(() => update('stopping'))
    assert.equal(terminal().length, 1)
    await page.change(() => update('stopped'))
    assert.equal(terminal().length, 0)
    assert.equal(page.container.querySelector('[data-schedules]')?.getAttribute('data-schedules'), 'lit')
    assert.deepEqual(sent, [])
  })
})

test('the main chat and Hobkin’s mind show the same commands, and each opens only its own list', async () => {
  show(copy)
  const both = () => createElement('div', null, createElement(ChatCommands), createElement('section', null, createElement(CommandsLine, { agentId: '#main', hue: 42 })))
  await withPage(both, async (page) => {
    const lines = page.container.querySelectorAll('[data-agent-fold="commands"]')
    assert.equal(lines.length, 2)
    await page.change(() => lines[0]!.click())
    assert.deepEqual(lines.map((line) => line.getAttribute('aria-expanded')), ['true', 'false'])
  })
})

test('in the main chat, opening the commands closes the schedules, and opening the schedules closes the commands', async () => {
  show(copy)
  const schedules = [{ id: 's', owner: { kind: 'main' }, name: 'Watch CI', state: 'paused' }] as const
  const chat = () => createElement('div', null, createElement(ScheduleLineView, { schedules, place: { kind: 'main' }, inRow: { width: 320 } }), createElement(ChatCommands))
  await withPage(chat, async (page) => {
    const open = () => [useScheduleList.getState().open, useDrop.getState().open]
    await page.change(() => button(page, 'Watch CI').click())
    await page.change(() => button(page, '1 command').click())
    assert.deepEqual(open(), [null, 'commands'])
    await page.change(() => button(page, 'Watch CI').click())
    assert.deepEqual(open(), ['main', null])
  })
})

test('a command’s output is asked for once, kept open as the command ends, and read again only by Refresh', async () => {
  show(copy)
  await withPage(() => createElement(ChatCommands), async (page) => {
    await page.change(() => button(page, '1 command').click())
    assert.deepEqual(sent, [], 'opening the list reads nothing')
    await page.change(() => button(page, 'Output').click())
    assert.deepEqual(sent, [['background.output', { id: 'copy' }]])
    for (const words of [/copied 1/, /slow disk/, /Only the newest output is kept/]) assert.match(page.container.textContent, words)

    await page.change(() => show({ ...copy, state: 'succeeded', endedAt: new Date().toISOString(), exitCode: 0 }))
    assert.match(page.container.textContent, /1 command ended/)
    assert.match(page.container.textContent, /Ended lately.*Copy photos.*succeeded.*exit 0.*copied 1/s)
    assert.equal(sent.length, 1, 'its end reads nothing')

    output = () => Promise.reject(new Error('Hobkin is restarting.'))
    await page.change(() => button(page, 'Refresh').click())
    assert.equal(page.container.querySelector('[role="alert"]')?.textContent, 'Could not read its output: Hobkin is restarting.')
    assert.equal(shownLabel(page, 'Refresh'), 'Try again')
    assert.match(page.container.textContent, /copied 1/, 'the last one read stays')
  })
})

test('when a command exits with focus on Stop, the keyboard moves to its output instead of leaving the list', async () => {
  show(copy)
  await withPage(() => createElement(ChatCommands), async (page) => {
    await page.change(() => button(page, '1 command').click())
    button(page, 'Stop').focus()
    await page.change(() => show({ ...copy, state: 'succeeded', exitCode: 0 }))
    assert.equal(document.activeElement as unknown, button(page, 'Output'))
    assert.deepEqual(sent, [])
  })
})

test('Stop is confirmed in place, says it is stopping while the host says so, and goes once the command ends', async () => {
  show(copy)
  await withPage(() => createElement(ChatCommands), async (page) => {
    await page.change(() => button(page, '1 command').click())
    await page.change(() => button(page, 'Stop').click())
    assert.equal(shownLabel(page, 'Stop'), 'Click again to confirm')
    assert.deepEqual(sent, [])
    await page.change(() => button(page, 'Stop').click())
    assert.deepEqual(sent, [['background.stop', { id: 'copy' }]])
    assert.equal(document.activeElement as unknown, button(page, 'Output'), 'the keyboard stays in the row')

    await page.change(() => show({ ...copy, state: 'stopping' }))
    assert.equal(shownLabel(page, 'Stop'), 'Stopping…')
    assert.equal(button(page, 'Stop').disabled, true)
    assert.match(page.container.textContent, /1 stopping/)

    await page.change(() => show({ ...copy, state: 'stopped', endedAt: new Date().toISOString(), signal: 'SIGTERM' }))
    assert.equal(page.container.querySelectorAll('button').some((each) => each.textContent.includes('Stop')), false)
    assert.match(page.container.textContent, /stopped.*SIGTERM/s)
  })
})
