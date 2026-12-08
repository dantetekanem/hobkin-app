import { expect, test } from 'bun:test'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'

function fixture() {
  const home = {}, reports = {}, control = {}
  let observation: UiDriveObservation = { screen: 'home', owner: home, visible: true, focus: null, overlay: null, selection: null, controls: [{ key: 'reports', owner: control, role: 'button', label: 'Reports', disabled: false }] }
  let intended = 'home'
  let requests = 0
  let clock = 0
  const listeners = new Set<() => void>()
  let advance = () => { observation = { ...observation, screen: intended, owner: reports } }
  const drive = createUiDrive({
    observe: () => observation, currentScreen: () => intended,
    navigate: (screen) => { requests++; intended = screen; listeners.forEach(listener => listener()) },
    subscribeView: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    wait: async () => { clock += 1000; advance() },
    now: () => clock,
  })
  return { drive, update: (patch: Partial<UiDriveObservation>) => { observation = { ...observation, ...patch } }, advanceWith: (fn: () => void) => { advance = fn }, requests: () => requests, changeRoute: (screen: string) => { intended = screen; listeners.forEach(listener => listener()) } }
}

test('reads curated opaque refs and refuses refs after a mounted owner/selection/epoch changes', async () => {
  const f = fixture()
  const first = await f.drive.run({ kind: 'read' })
  expect(first.ok).toBe(true)
  if (!first.ok) return
  const ref = first.view.controls![0]!.ref
  expect(first.view.focus).toBeNull()
  expect(ref).not.toContain('reports')
  const within = await f.drive.run({ kind: 'read', within: ref })
  expect(within.ok).toBe(true)
  f.update({ selection: 'another-entity' })
  expect(await f.drive.run({ kind: 'read', within: ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
  const selected = await f.drive.run({ kind: 'state' })
  if (!selected.ok || !selected.view.selection) throw new Error('Expected selected entity')
  expect(selected.view.selection).not.toContain('another-entity')
  expect(await f.drive.run({ kind: 'read', within: selected.view.selection })).toMatchObject({ ok: false, error: { code: 'stale' } })
  f.update({ focus: 'screen' })
  expect(await f.drive.run({ kind: 'state' })).toMatchObject({ ok: true, view: { selection: selected.view.selection, focus: 'screen' } })
  expect(await fixture().drive.run({ kind: 'read', within: ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
})

test('opening waits for the actual mounted owner and is idempotent', async () => {
  const f = fixture()
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: true, view: { screen: 'reports', visible: true } })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: true, view: { screen: 'reports' } })
  expect(f.requests()).toBe(1)
})

test('never navigates behind the protected overlay or a hidden window', async () => {
  const f = fixture()
  f.update({ overlay: 'dialog' })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  const read = await f.drive.run({ kind: 'read' })
  expect(read).toMatchObject({ ok: true, view: { overlay: 'dialog', controls: [] } })
  f.update({ overlay: null, visible: false })
  expect(await f.drive.run({ kind: 'state' })).toMatchObject({ ok: true, view: { visible: false, focus: null } })
  expect(await f.drive.run({ kind: 'read' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(f.requests()).toBe(0)
})

test('open fails rather than certifying a competing navigation or cancelled epoch', async () => {
  const f = fixture()
  f.advanceWith(() => f.update({ overlay: 'dialog' }))
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  const g = fixture()
  const pending = g.drive.run({ kind: 'open', screen: 'reports' })
  g.drive.dispose()
  expect(await pending).toMatchObject({ ok: false, error: { code: 'stale' } })
  const h = fixture()
  h.advanceWith(() => { h.changeRoute('work'); h.changeRoute('reports') })
  expect(await h.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'stale' } })
})

test('disabled or missing rendered control is not navigable', async () => {
  const f = fixture()
  f.update({ controls: [{ key: 'reports', owner: {}, role: 'button', label: 'Reports', disabled: true }] })
  expect(await f.drive.run({ kind: 'read' })).toMatchObject({ ok: true, view: { controls: [{ disabled: true }] } })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  f.update({ controls: [] })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(f.requests()).toBe(0)
})

test('missing mount times out without a second navigation, and does not accept overlapping requests', async () => {
  const f = fixture()
  f.advanceWith(() => f.update({ screen: 'unavailable', owner: null }))
  const pending = f.drive.run({ kind: 'open', screen: 'reports' })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(await pending).toMatchObject({ ok: false, error: { code: 'timeout' } })
  expect(f.requests()).toBe(1)
})

test('all seven named destinations open only through an entitled navigation path', async () => {
  const destinations = ['home', 'reports', 'routines', 'actions', 'work', 'settings', 'integrations'] as const
  const f = fixture()
  f.update({ controls: destinations.filter(key => key !== 'integrations').map(key => ({ key, owner: {}, role: 'button', label: key, disabled: false })), shortcuts: ['integrations'] })
  for (const screen of destinations) {
    expect(await f.drive.run({ kind: 'open', screen })).toMatchObject({ ok: true, view: { screen, visible: true } })
  }
  expect(f.requests()).toBe(6)
})

test('state does not invent a mount and read refuses the unavailable screen', async () => {
  const f = fixture()
  f.update({ owner: null, screen: 'unavailable' })
  expect(await f.drive.run({ kind: 'state' })).toMatchObject({ ok: true, view: { screen: 'unavailable', focus: null, selection: null } })
  expect(await f.drive.run({ kind: 'read' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
})

test('click resolves only a read-issued rendered route and waits for its owner', async () => {
  const f = fixture()
  const read = await f.drive.run({ kind: 'read' })
  if (!read.ok) throw new Error('Expected mounted read')
  const ref = read.view.controls![0]!.ref
  const forged = `${ref}x`
  expect(await f.drive.run({ kind: 'click', ref: forged })).toMatchObject({ ok: false, error: { code: 'stale' } })
  expect(await fixture().drive.run({ kind: 'click', ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
  expect(f.requests()).toBe(0)
  expect(await f.drive.run({ kind: 'click', ref })).toMatchObject({ ok: true, view: { screen: 'reports', visible: true } })
  expect(await f.drive.run({ kind: 'click', ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
  const after = await f.drive.run({ kind: 'read' })
  if (!after.ok) throw new Error('Expected destination read')
  expect(await f.drive.run({ kind: 'click', ref: after.view.controls![0]!.ref })).toMatchObject({ ok: true, view: { screen: 'reports' } })
  expect(f.requests()).toBe(1)
})

test('click refuses disabled, hidden, unrendered, foreign-role and non-route controls without navigation', async () => {
  const rejected = [
    { key: 'reports', owner: {}, role: 'button', label: 'Reports', disabled: true },
    { key: 'reports', owner: {}, role: 'checkbox', label: 'Reports', disabled: false },
    { key: 'approve', owner: {}, role: 'button', label: 'Approve', disabled: false },
  ]
  for (const control of rejected) {
    const f = fixture()
    f.update({ controls: [control] })
    const read = await f.drive.run({ kind: 'read' })
    if (!read.ok) throw new Error('Expected mounted read')
    expect(await f.drive.run({ kind: 'click', ref: read.view.controls![0]!.ref })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(f.requests()).toBe(0)
  }
  for (const patch of [{ visible: false }, { overlay: 'dialog' }, { controls: [], shortcuts: ['reports'] as const }, { owner: {} }, { routeKey: 'different' }, { controls: [{ key: 'reports', owner: {}, role: 'button', label: 'Reports', disabled: false }] }]) {
    const f = fixture()
    const read = await f.drive.run({ kind: 'read' })
    if (!read.ok) throw new Error('Expected mounted read')
    f.update(patch)
    expect(await f.drive.run({ kind: 'click', ref: read.view.controls![0]!.ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
    expect(f.requests()).toBe(0)
  }
})

test('ref is stale on an owner replacement even if the screen label remains the same', async () => {
  const f = fixture()
  const first = await f.drive.run({ kind: 'read' })
  if (!first.ok) throw new Error('Expected a mounted read')
  f.update({ owner: {} })
  expect(await f.drive.run({ kind: 'read', within: first.view.controls![0]!.ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
  const g = fixture()
  g.advanceWith(() => g.update({ owner: {} }))
  expect(await g.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'stale' } })
})
