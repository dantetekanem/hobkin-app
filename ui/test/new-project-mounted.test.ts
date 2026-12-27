import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactNode } from 'react'
import { mountView, passing, readViews } from './view-draws.ts'

let dismiss: () => void
let finalFocus: () => unknown
let command: (name: string) => unknown
const dialog = {
  Root: ({ children, onOpenChange }: { children: ReactNode; onOpenChange: (open: boolean) => void }) => {
    dismiss = () => onOpenChange(false)
    return children
  },
  Portal: passing, Backdrop: () => null, Title: passing, Description: passing,
  Popup: ({ children, finalFocus: target }: { children: ReactNode; finalFocus: () => unknown }) => {
    finalFocus = target
    return children
  },
  Close: ({ children, disabled }: { children: ReactNode; disabled: boolean }) =>
    createElement('button', { onClick: dismiss, disabled }, children),
}
readViews({
  '@base-ui/react/dialog': { Dialog: dialog }, 'app/still.ts': { useStill: () => true },
  'components/ui/button.tsx': { Button: ({ children, disabled, onClick }: { children: ReactNode; disabled?: boolean; onClick?: () => void }) =>
    createElement('button', { disabled, onClick }, children) },
  'components/ui/kbd.tsx': { Kbd: passing }, 'components/ui/switch.tsx': { Switch: () => null },
  'features/work/parts.tsx': { Segmented: () => null }, 'features/work/store.ts': { useWorkUi: {} },
  'lib/host/client.ts': { runCommand: async (name: string) => command(name) },
})
const { NewProjectSheet } = await import('../src/features/work/NewProjectSheet.tsx')
const folder = '~/Projects/book'
const found = { typed: folder, found: 'folder', git: true, name: 'book' }
const inspected = () => new Promise(resolve => setTimeout(resolve, 285))
async function form() {
  let closed = 0
  const view = await mountView(() => createElement(NewProjectSheet, { open: true, from: 'work', live: true,
    onClose: () => { closed++ }, returnTo: { current: null } }), true)
  const button = (label: string) => view.container.querySelectorAll('button').find(b => b.textContent.startsWith(label))!
  await view.change(() => button('Open').click())
  await view.change(inspected)
  return { view, button, closed: () => closed }
}

test('a failed folder check offers the same lookup again instead of staying busy', async () => {
  let asks = 0
  command = name => {
    if (name === 'work.folder.pick') return { folder }
    if (++asks === 1) throw Error('Host disconnected')
    return found
  }
  const { view, button } = await form()
  try {
    assert.match(view.container.textContent, /Host disconnected/)
    assert.doesNotMatch(view.container.textContent, /Looking…/)
    assert.ok(button('Add project').disabled)
    await view.change(() => button('Retry').click())
    await view.change(inspected)
    assert.equal(asks, 2)
    assert.equal(button('Add project').disabled, false)
  } finally { await view.unmount() }
})

test('an add guards dismissals, keeps the form after refusal and hands focus to the row on success', async () => {
  let pending = Promise.withResolvers<unknown>()
  let adds = 0
  command = name => {
    if (name === 'work.folder.pick') return { folder }
    if (name === 'work.project.look') return found
    adds++
    return pending.promise
  }
  const { view, button, closed } = await form()
  try {
    await view.change(() => { button('Add project').click(); button('Add project').click(); dismiss() })
    assert.equal(adds, 1)
    assert.equal(closed(), 0)
    for (const name of ['Open', 'Cancel', 'Close']) assert.ok(button(name).disabled)
    await view.change(() => pending.reject(Error('Not saved')))
    assert.match(view.container.textContent, /Not saved/)
    assert.equal(view.container.querySelector('input')!.value, folder)
    pending = Promise.withResolvers<unknown>()
    await view.change(() => button('Add project').click())
    const row = document.createElement('button')
    document.querySelector = ((selector: string) => selector === '[data-world-project="book"]' ? row : null) as typeof document.querySelector
    await view.change(() => pending.resolve({ slug: 'book', name: 'book' }))
    assert.equal(closed(), 1)
    assert.equal(finalFocus(), row)
  } finally { await view.unmount() }
})
