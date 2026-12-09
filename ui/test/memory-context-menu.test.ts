import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MemoryEntry } from '#shared/protocol/memory.ts'
import { createContextMenuWindow } from '../src/app/context-menu-window.ts'
import { mountMemoryDrive } from '../src/app/memory-window-drive.ts'
import { nativeMenuRef } from '../src/app/native-menu-evidence.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { useView } from '../src/app/view-store.ts'
import { memoryStore } from '../src/features/memory/use-memories.ts'
import { hostStore } from '../src/lib/host/client.ts'

const asElement = (node: object) => node as HTMLElement
const memory: MemoryEntry = { name: 'fixture-only-row', description: 'Fixture secret description', text: 'Fixture secret words', version: 'fixture-raw-version' }

test('an exact selected public Memory ellipsis opens and closes navigation only', () => {
  const original = memoryStore.getState(), host = hostStore.getState(), view = useView.getState()
  let opened = false, covered = false, privateRow = false, version = memory.version, opens = 0, escapes = 0, effects = 0
  const root = { isConnected: true, contains: (node: unknown) => node === trigger, querySelectorAll: () => [row] }
  const owner = { contains: (node: unknown) => node === root, matches: () => false }
  const row = { getAttribute: (key: string) => ({ 'data-memory': memory.name, 'data-memory-private': String(privateRow), 'data-memory-version': version }[key] ?? null), querySelectorAll: () => [trigger] }
  const trigger = {
    isConnected: true, ownerDocument: { activeElement: null as unknown },
    closest: (key: string) => key === '[data-memory]' ? row : owner,
    getAttribute: (key: string) => ({ 'data-native-menu-trigger': 'opaque-mount', 'data-native-menu-method': 'ellipsis', 'aria-expanded': String(opened) }[key] ?? null),
    matches: (key: string) => key === 'button[data-memory-more]',
    click: () => { opens++; opened = true; trigger.ownerDocument.activeElement = popup },
  }
  const item = { closest: () => popup, getAttribute: () => 'forget', matches: (key: string) => key.includes('menuitem'), click: () => { effects++ } }
  const popup = {
    dataset: { uiDriveOverlay: 'menu' }, getAttribute: () => 'opaque-mount', querySelectorAll: () => [item],
    matches: (key: string) => key === '[role="menu"]',
    dispatchEvent: (event: { key: string }) => { assert.equal(event.key, 'Escape'); escapes++; opened = false; trigger.ownerDocument.activeElement = trigger; return true },
  }
  const page = {
    querySelectorAll: (key: string) => key === '[data-native-menu-trigger]' ? [trigger] : opened ? [popup] : [],
    defaultView: { KeyboardEvent: class { readonly key: string; constructor(_type: string, init: { key: string }) { this.key=init.key } } },
  } as unknown as Document
  nativeMenuRef({ kind: 'trigger', id: 'opaque-mount', label: 'More for the selected memory', method: 'ellipsis', version: 'opaque-version' })(asElement(trigger))
  nativeMenuRef({ kind: 'popup', id: 'opaque-mount' })(asElement(popup))
  nativeMenuRef({ kind: 'item', key: 'forget', label: 'Forget', policy: 'handoff' })(asElement(item))
  const port = createContextMenuWindow(page, (node): node is HTMLElement => Boolean(node), node => node !== asElement(trigger) || !covered)
  const observe = () => port.project({ screen: 'memory', routeKey: 'memory', owner, visible: true, focus: opened ? 'overlay' : 'content', overlay: opened ? 'menu' : null, selection: null, overlayStack: opened ? ['menu'] : [], controls: [] } as UiDriveObservation)
  let unmount: (() => void) | undefined
  try {
    hostStore.setState({ home: 'synthetic-memory-menu-home', snapshotReady: true, snapshot: { ...host.snapshot, connection: 'connected' } })
    useView.setState({ screen: 'memory' })
    memoryStore.setState({ open: true, list: { memories: [memory] }, drafts: {}, busy: {}, forgotten: {}, saved: {}, reading: false, problem: null, stale: false, nowEdit: null, nowBusy: false })
    unmount = mountMemoryDrive({ root: asElement(root), current: () => ({ filter: 'all', query: '' }), select: () => assert.fail('menu must not select a row') })
    assert.equal(observe().controls.length, 0, 'unselected row is not exposed')
    trigger.ownerDocument.activeElement = trigger
    const before = observe(), control = before.controls[0]!
    assert.equal(control.label, 'More for the selected memory')
    assert.deepEqual(control.gestures, ['context-open'])
    assert.ok(!JSON.stringify({ key: control.key, label: control.label }).includes(memory.version!))
    covered = true
    assert.equal(observe().controls.length, 0)
    assert.equal(port.dispatch({ kind: 'shell', op: 'context-open', ref: 'fixture' }, before, control), undefined)
    covered = false
    privateRow = true
    assert.equal(observe().controls.length, 0)
    privateRow = false
    memoryStore.setState({ list: { memories: [{ ...memory, private: true }] } })
    assert.equal(observe().controls.length, 0)
    memoryStore.setState({ list: { memories: [{ ...memory, version: 'replacement' }] } })
    assert.equal(port.dispatch({ kind: 'shell', op: 'context-open', ref: 'fixture' }, before, control), undefined)
    version = 'replacement'
    nativeMenuRef({ kind: 'trigger', id: 'opaque-mount', label: 'More for the selected memory', method: 'ellipsis', version: 'opaque-replacement' })(asElement(trigger))
    assert.equal(port.dispatch({ kind: 'shell', op: 'context-open', ref: 'fixture' }, before, control), undefined, 'even after React commits the new version')
    const fresh = observe(), unchanged = memoryStore.getState()
    const land = port.dispatch({ kind: 'shell', op: 'context-open', ref: 'fixture' }, fresh, fresh.controls[0])
    assert.ok(land?.(observe()))
    const menu = observe()
    assert.equal(menu.surface, 'context-menu')
    assert.deepEqual(menu.controls.map(({ label, gestures }) => [label, gestures]), [['Forget', []]])
    assert.equal(port.dispatch({ kind: 'shell', op: 'context-choose', ref: 'fixture' }, menu, menu.controls[0]), undefined)
    const close = port.dispatch({ kind: 'shell', op: 'context-close' }, menu)
    assert.ok(close?.(observe()))
    assert.deepEqual([opens, escapes, effects], [1, 1, 0])
    assert.equal(memoryStore.getState(), unchanged)
  } finally {
    unmount?.()
    memoryStore.setState({ open: false })
    hostStore.setState(host)
    memoryStore.setState(original)
    useView.setState(view)
  }
})
