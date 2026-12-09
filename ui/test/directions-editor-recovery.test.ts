import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createContext, createElement, useContext, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { DirectionsFile } from '#shared/protocol/directions.ts'
import { useChat } from '../src/features/chat/chat-store.ts'
import { mountView, readViews } from './view-draws.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { initialHostState } from '../src/lib/host/state.ts'

const ModalRequest = createContext<((open: boolean) => void) | null>(null)

// The plain-node renderer has no browser portal or paint. This shell keeps the real editor and close callback mounted,
// and labels its centered-modal geometry as simulated rather than claiming native popup rendering.
function Dialog({ open, onOpenChange, children }: { open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  return createElement(ModalRequest.Provider, { value: onOpenChange },
    createElement('div', { 'data-simulated-geometry': 'centered-modal', 'data-open': String(open) }, open ? children : null))
}
function DialogContent({ children }: { children: ReactNode }) {
  const request = useContext(ModalRequest)
  return createElement('div', { 'data-dialog-content': 'settings-directions' }, children,
    createElement('button', { type: 'button', 'aria-label': 'Dismiss directions', onClick: () => request?.(false) }, 'Dismiss'))
}
const DialogHeader = ({ children }: { children: ReactNode }) => createElement('header', null, children)
const DialogTitle = ({ children }: { children: ReactNode }) => createElement('h2', null, children)
const DialogDescription = ({ children }: { children: ReactNode }) => createElement('p', null, children)
const Button = ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', props, children)
const Kbd = ({ children }: { children: ReactNode }) => createElement('kbd', null, children)

readViews({
  'components/ui/button.tsx': { Button },
  'components/ui/dialog.tsx': { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle },
  'components/ui/kbd.tsx': { Kbd },
  'lib/host/index.ts': { useHasHost: () => true },
  'lib/utils.ts': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
})

const { DirectionsSection } = await import('../src/features/settings/DirectionsTile.tsx')
type Node = Awaited<ReturnType<typeof mountView>>['container']
type CommandCall = [string, unknown]
const baseline: DirectionsFile = {
  path: '/synthetic-home/AGENTS.md',
  text: 'Synthetic baseline direction.\n',
  version: 'fixture-version-1',
  exists: true,
}
const changedOnDisk: DirectionsFile = {
  path: baseline.path,
  text: 'Synthetic newer host direction.\n',
  version: 'fixture-version-2',
  exists: true,
}
const syntheticHome = '/synthetic-home'

function find(root: Node, predicate: (node: Node) => boolean): Node | undefined {
  if (predicate(root)) return root
  for (const child of root.childNodes) {
    const match = find(child, predicate)
    if (match) return match
  }
}
function button(root: Node, label: string): Node {
  const found = find(root, node => node.tagName === 'BUTTON' && (node.textContent.trim() === label || node.attributes['aria-label'] === label))
  if (!found) throw Error(`Cannot find button: ${label}`)
  return found
}
function enterText(target: Node, value: string): void {
  target.value = value
  // view-draws intentionally implements only a small DOM event surface; invoke the mounted textarea's React onChange
  // prop directly so the real editor handler still receives the synthetic input.
  const props = Object.entries(target).find(([key]) => key.startsWith('__reactProps$'))?.[1] as { onChange?: (event: { currentTarget: Node; target: Node }) => void } | undefined
  if (!props?.onChange) throw Error('The mounted directions textarea has no React change handler')
  props.onChange({ currentTarget: target, target })
}
function field(root: Node): Node {
  const found = find(root, node => node.tagName === 'TEXTAREA' && node.attributes['aria-label'] === "hobkin's directions")
  if (!found) throw Error('Cannot find the mounted directions editor')
  return found
}
function openHostFixture() {
  hostStore.setState({ ...initialHostState, link: 'open', snapshotReady: true, home: syntheticHome, epoch: 41 }, true)
}

// All reads and writes below are synthetic command replies; this fixture never reads a file or real settings.
test('mounted Settings directions keeps an edit on first dismissal and drops it only after a second dismissal', async t => {
  const calls: CommandCall[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => {
    calls.push([name, args])
    if (name === 'directions.read') return baseline
    if (name === 'directions.save') return { saved: true, file: baseline }
    throw Error(`Unexpected command: ${name}`)
  })
  openHostFixture()
  const conversationDraftBefore = useChat.getState().draft.text
  const view = await mountView(() => createElement('main', null, createElement(DirectionsSection)))
  const click = (label: string) => view.change(() => button(view.container, label).click())
  try {
    assert.equal(find(view.container, node => node.attributes['data-simulated-geometry'] === 'centered-modal')?.attributes['data-open'], 'false')
    await click('Edit directions')
    await view.change(() => {})
    assert.equal(field(view.container).value, baseline.text)
    assert.deepEqual(calls, [['directions.read', {}]])

    const draft = 'SYNTHETIC PRIVATE DRAFT — keep this only in the directions editor.'
    await view.change(() => enterText(field(view.container), draft))
    await click('Dismiss directions')
    await view.change(() => {})
    assert.equal(field(view.container).value, draft, 'the first close request keeps the field available to edit')
    assert.match(view.container.textContent, /Unsaved changes\. Close again to drop them\./)
    assert.equal(view.container.textContent.includes(draft), false, 'the draft is not rendered into any other page text')
    assert.equal(useChat.getState().draft.text, conversationDraftBefore, 'directions never write into the unrelated conversation draft')

    const revised = `${draft}\nStill only directions.`
    await view.change(() => enterText(field(view.container), revised))
    assert.equal(field(view.container).value, revised, 'the user can keep editing after the warning')
    assert.equal(useChat.getState().draft.text, conversationDraftBefore)

    await click('Dismiss directions')
    await view.change(() => {})
    assert.match(view.container.textContent, /Close again to drop them/)
    await click('Dismiss directions')
    await view.change(() => {})
    assert.equal(find(view.container, node => node.attributes['data-dialog-content'] === 'settings-directions'), undefined)
    assert.equal(calls.filter(([name]) => name === 'directions.save').length, 0, 'dismissal never saves the draft')

    await click('Edit directions')
    await view.change(() => {})
    assert.equal(field(view.container).value, baseline.text, 'reopening reads the unchanged synthetic baseline')
    assert.equal(calls.filter(([name]) => name === 'directions.read').length, 2)
    assert.equal(useChat.getState().draft.text, conversationDraftBefore)
  } finally {
    await view.unmount()
    hostStore.setState(initialHostState, true)
  }
})

test('mounted stale directions draft requires explicit reload and never appears in the conversation draft', async t => {
  const calls: CommandCall[] = []
  let reads = 0
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => {
    calls.push([name, args])
    if (name === 'directions.read') return ++reads === 1 ? baseline : changedOnDisk
    if (name === 'directions.save') return { saved: false, message: 'changed since open' }
    throw Error(`Unexpected command: ${name}`)
  })
  openHostFixture()
  const conversationDraftBefore = useChat.getState().draft.text
  const view = await mountView(() => createElement('main', null, createElement(DirectionsSection)))
  const click = (label: string) => view.change(() => button(view.container, label).click())
  try {
    await click('Edit directions')
    await view.change(() => {})
    const draft = 'SYNTHETIC PRIVATE STALE DRAFT — not a conversation message.'
    await view.change(() => enterText(field(view.container), draft))
    await click('Save⌘S')
    await view.change(() => {})

    assert.deepEqual(calls, [
      ['directions.read', {}],
      ['directions.save', { text: draft, version: baseline.version }],
    ])
    assert.match(view.container.textContent, /AGENTS\.md changed since it was opened\. Nothing was saved\./)
    assert.ok(button(view.container, 'Reload'), 'the conflict offers an explicit reload action')
    assert.equal(field(view.container).value, draft, 'the conflict does not silently replace the stale draft')
    assert.equal(find(view.container, node => node.tagName === 'BUTTON' && node.textContent.startsWith('Save'))?.disabled, true)
    assert.equal(useChat.getState().draft.text, conversationDraftBefore)
    assert.equal(view.container.textContent.includes(draft), false, 'the draft remains field-only, not visible on another surface')

    await click('Reload')
    await view.change(() => {})
    assert.deepEqual(calls, [
      ['directions.read', {}],
      ['directions.save', { text: draft, version: baseline.version }],
      ['directions.read', {}],
    ], 'only the user-requested reload reads the newer file')
    assert.equal(field(view.container).value, changedOnDisk.text)
    assert.equal(view.container.textContent.includes(draft), false)
    assert.equal(useChat.getState().draft.text, conversationDraftBefore)
    assert.equal(find(view.container, node => node.tagName === 'BUTTON' && node.textContent.startsWith('Save'))?.disabled, true)
  } finally {
    await view.unmount()
    hostStore.setState(initialHostState, true)
  }
})
