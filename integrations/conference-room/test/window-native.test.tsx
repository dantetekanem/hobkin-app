import { expect, test } from 'bun:test'
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server'
import type { Room } from '../contract.ts'
import part from '../window.tsx'
import { agentTarget, stopShortcut } from '../window/model.ts'
import { RoomView } from '../window/RoomView.tsx'

test('Conference Room is a bundled screen, with no private conversation in its sample or unknown slice', () => {
  expect(part.screens?.map(screen => screen.id)).toEqual(['conference-room'])
  expect(part.screens?.[0]?.id).toBe(part.manifest.screens[0].id)
  expect(part.unknown).toEqual({ agentActivity: {} })
  expect(part.sample(0)).toEqual(part.unknown)
  for (const command of Object.values(part.manifest.commands)) {
    expect(command.privateWindow).toBe(true)
    expect('hobkin' in command).toBe(false)
  }
})

test('the registered screen loads directly into a native pending view', async () => {
  const Screen = part.screens?.[0]?.component
  if (!Screen) throw Error('Missing conference screen')
  const markup = await new Response(await renderToReadableStream(<Screen/>)).text()
  expect(markup).toContain('role="status"')
  expect(markup).not.toContain('<iframe')
})

test('only a user gesture on the current screen can open a listed durable agent', () => {
  const id = 'a1234567'
  const rows = [{ id }, { id: 'bad' }]
  expect(agentTarget(id, rows, true)).toBe('hobkin:' + id)
  expect(agentTarget(id, rows, false)).toBeNull()
  expect(agentTarget('bad', rows, true)).toBeNull()
  expect(agentTarget(id, [], true)).toBeNull()
})

test('stop shortcut leaves editing, composition and ordinary or modified keys alone', () => {
  const event = { key: 'x', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, repeat: false, isComposing: false, defaultPrevented: false, isTrusted: true }
  expect(stopShortcut(event, false)).toBe(true)
  expect(stopShortcut(event, true)).toBe(false)
  for (const change of [{ key: 'c' }, { ctrlKey: false }, { repeat: true }, { isComposing: true }, { defaultPrevented: true }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { isTrusted: false }]) {
    expect(stopShortcut({ ...event, ...change }, false)).toBe(false)
  }
})

test('a live room shows native agent activity and stop confirmation, but an archived one is read-only', () => {
  const agent = { id: 'abc12345', name: 'Ada', model: 'test', effort: 'low', project: '', engine: 'pi', status: 'joined', percent: 0, role: 'Reviewer', agenda: 'Review' } as const
  const room: Room = {
    id: 'room', title: 'A meeting', goal: 'Discuss', project: '', minutes: 10, web: false, createdAt: 1, status: 'live',
    members: [agent], revision: 1, motions: [], notebook: [], done: [],
    entries: [{ id: '1', by: 'system', agent: agent.id, working: true, text: 'Preparing', kind: 'log', at: 1 }],
  }
  const render = (status: Room['status'], connected: boolean) => renderToStaticMarkup(<RoomView room={{ ...room, status }} connected={connected} back={() => {}}/>)
  const live = render('live', true)
  expect(live).toContain('aria-keyshortcuts="Control+X"')
  expect(live).toContain('<dialog')
  expect(live).toContain('data-mood="working"')
  expect(render('live', false)).not.toContain('data-mood="working"')
  const archive = render('completed', true)
  expect(archive).not.toContain('<dialog')
  expect(archive).not.toContain('<textarea')
})
