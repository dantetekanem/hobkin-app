import { expect, test } from 'bun:test'
import { createElement, useReducer } from 'react'
import { mountView, readViews } from './view-draws.ts'
import type { AutoResult } from '#shared/protocol/auto.ts'
import type { AutoRequest } from '../src/features/hobkins/AutoHobkinForm.tsx'

readViews({
  '@base-ui/react/dialog': { Dialog: { Title: 'h2', Description: 'p', Close: 'div' } },
  'components/ui/button.tsx': { Button: 'button' },
})
const { AutoHobkinForm } = await import('../src/features/hobkins/AutoHobkinForm.tsx')

test('Auto sends only on demand, asks before scoped transfer, and retries the same approval after reopening', async () => {
  const pending = { current: null as AutoRequest | null }
  const requests: AutoRequest[] = []
  const started: string[] = []
  const manuals: string[] = []
  const route = async (request: AutoRequest): Promise<AutoResult> => {
    requests.push(request)
    if (requests.length === 1) return { kind: 'choose', question: 'Copy committed files?', options: [{ id: 'copy', label: 'Copy abc123 to worker A' }] }
    if (requests.length === 2) throw new Error('Lost reply')
    return { kind: 'started', id: 'chat-id', run: 'run-id' }
  }
  const mount = () => mountView(() => createElement(AutoHobkinForm, { initialText: 'Test the project', pending, connected: true, active: true, home: '/home', route, onManual: text => manuals.push(text), onStarted: id => started.push(id) }))
  let mounted = await mount()
  type Node = typeof mounted.container
  function find(root: Node, match: (node: Node) => boolean): Node | undefined {
    if (match(root)) return root
    for (const child of root.childNodes) {
      const node = find(child, match)
      if (node) return node
    }
  }
  const button = (label: string) => find(mounted.container, node => node.tagName === 'BUTTON' && node.textContent === label)!
  try {
    expect(requests).toEqual([])
    const checkbox = find(mounted.container, node => node.type === 'checkbox')!
    expect(checkbox.checked).toBe(false)
    await mounted.change(() => checkbox.click())
    expect(requests).toEqual([])
    await mounted.change(() => button('Send').click())
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ text: 'Test the project', allowExternal: true })
    expect(mounted.container.textContent).toContain('Copy committed files?')
    await mounted.change(() => button('Copy abc123 to worker A').click())
    expect(requests[1]).toEqual({ ...requests[0], selection: 'copy' })
    expect(mounted.container.textContent).toContain('Lost reply')
    await mounted.unmount()
    mounted = await mount()
    expect(requests).toHaveLength(2)
    await mounted.change(() => button('Retry').click())
    expect(requests[2]).toEqual(requests[1])
    expect(started).toEqual(['chat-id'])
    expect(pending.current).toBeNull()
    expect(manuals).toEqual([])
  } finally { await mounted.unmount() }
})

test('Auto starts local by default, changing consent creates a new intent, and Manual sends nothing', async () => {
  const pending = { current: null as AutoRequest | null }
  const requests: AutoRequest[] = []
  const manuals: string[] = []
  const mounted = await mountView(() => createElement(AutoHobkinForm, {
    initialText: 'A first message', pending, connected: true, active: true, home: '/home',
    route: async request => { requests.push(request); throw new Error('Disconnected') },
    onManual: text => manuals.push(text), onStarted: () => { throw new Error('Unexpected start') },
  }))
  type Node = typeof mounted.container
  function find(root: Node, match: (node: Node) => boolean): Node | undefined {
    if (match(root)) return root
    for (const child of root.childNodes) {
      const found = find(child, match)
      if (found) return found
    }
  }
  const button = (label: string) => find(mounted.container, node => node.tagName === 'BUTTON' && node.textContent === label)!
  try {
    await mounted.change(() => button('Send').click())
    expect(requests[0]).toMatchObject({ text: 'A first message', allowExternal: false })
    await mounted.change(() => find(mounted.container, node => node.type === 'checkbox')!.click())
    expect(requests).toHaveLength(1)
    await mounted.change(() => button('Send').click())
    expect(requests[1]).toMatchObject({ text: 'A first message', allowExternal: true })
    expect(requests[1].requestId).not.toBe(requests[0].requestId)
    await mounted.change(() => button('Manual').click())
    expect(manuals).toEqual(['A first message'])
    expect(requests).toHaveLength(2)
  } finally { await mounted.unmount() }
})

test('an expired choice refreshes under the same prompt, request ID and consent, including after reopening', async () => {
  const previous = { requestId: crypto.randomUUID(), text: 'Run the project tests', allowExternal: true, selection: 'old-choice' }
  const pending = { current: previous as AutoRequest | null }
  const requests: AutoRequest[] = []
  const mounted = await mountView(() => createElement(AutoHobkinForm, {
    initialText: 'Run the project tests', pending, connected: true, active: true, home: '/home',
    route: async request => {
      requests.push(request)
      if (request.selection) throw new Error('That choice expired or belongs to another prompt. Send the prompt again to see the current choices.')
      return { kind: 'choose', question: 'Choose a current worker?', options: [{ id: 'new-choice', label: 'Copy to worker B' }] }
    },
    onManual() {}, onStarted() { throw new Error('Unexpected start') },
  }))
  type Node = typeof mounted.container
  function find(root: Node, label: string): Node | undefined {
    if (root.tagName === 'BUTTON' && root.textContent === label) return root
    return root.childNodes.map(child => find(child, label)).find(Boolean)
  }
  try {
    await mounted.change(() => find(mounted.container, 'Retry')!.click())
    expect(requests).toEqual([previous])
    await mounted.change(() => find(mounted.container, 'Refresh choices')!.click())
    expect(requests[1]).toEqual({ requestId: previous.requestId, text: previous.text, allowExternal: true })
    expect(mounted.container.textContent).toContain('Choose a current worker?')
  } finally { await mounted.unmount() }
})

test('Auto ignores a response after the sheet closes or the host home changes', async () => {
  let active = true
  let home = '/home'
  const finishes: ((result: AutoResult) => void)[] = []
  const pending = { current: null as AutoRequest | null }
  const started: string[] = []
  let redraw: (() => void) | undefined
  function View() {
    const [, update] = useReducer(value => value + 1, 0)
    redraw = update
    return createElement(AutoHobkinForm, {
      initialText: 'Start work', pending, connected: true, active, home,
      route: () => new Promise<AutoResult>(resolve => { finishes.push(resolve) }),
      onManual() {}, onStarted: id => started.push(id),
    })
  }
  const mounted = await mountView(() => createElement(View))
  type Node = typeof mounted.container
  function find(root: Node): Node | undefined {
    if (root.tagName === 'BUTTON' && root.textContent === 'Send') return root
    return root.childNodes.map(find).find(Boolean)
  }
  try {
    const checkbox = mounted.container.childNodes.flatMap(function walk(node): Node[] { return node.type === 'checkbox' ? [node] : node.childNodes.flatMap(walk) })[0]!
    await mounted.change(() => checkbox.click())
    await mounted.change(() => find(mounted.container)!.click())
    const requestId = pending.current?.requestId
    expect(pending.current?.allowExternal).toBe(true)
    active = false
    await mounted.change(() => redraw!())
    active = true
    await mounted.change(() => redraw!())
    await mounted.change(() => finishes[0]!({ kind: 'started', id: 'closed', run: 'run' }))
    expect(started).toEqual([])
    expect(pending.current?.requestId).toBe(requestId)

    await mounted.change(() => find(mounted.container)!.click())
    home = '/other-home'
    await mounted.change(() => redraw!())
    await mounted.change(() => finishes[1]!({ kind: 'started', id: 'other-home', run: 'run' }))
    expect(started).toEqual([])
    expect(pending.current?.requestId).toBe(requestId)
    expect(finishes).toHaveLength(2)
  } finally { await mounted.unmount() }
})
