import assert from 'node:assert/strict'
import { test } from 'node:test'
import { driveMountedComputeRemove } from '../src/features/settings/compute-remove-window.ts'
import type { PoolDestination } from '#shared/protocol/pool.ts'

const pairingA = 'a'.repeat(64)
const pairingB = 'b'.repeat(64)

function makeFixture(initialPairing = pairingA) {
  let screen = 'home'
  let previewOpen = false
  let confirmClicks = 0
  let currentPairing = initialPairing
  let activeElement: unknown = null

  const doc = { defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) } }
  const rect = { left: 10, top: 10, right: 200, bottom: 80, width: 190, height: 70 }
  const mark = (attrs: Record<string, string> = {}, click = () => {}) => ({
    attrs,
    isConnected: true,
    parentElement: null,
    ownerDocument: doc,
    scrollTop: 0,
    getAttribute: (k: string) => attrs[k] ?? null,
    getClientRects: () => [rect],
    getBoundingClientRect: () => rect,
    closest: (_sel: string): unknown => null,
    matches: () => false,
    scrollIntoView: () => {},
    focus(this: unknown) { activeElement = this },
    click,
  })
  const openBtn = mark({ 'data-compute-remove-open': 'studio' }, () => { previewOpen = true })
  const cancelBtn = mark({ 'data-compute-remove-cancel': 'studio' }, () => { previewOpen = false })
  const confirmBtn = mark({ 'data-compute-remove-confirm': 'studio' }, () => { confirmClicks++ })
  const previewEl = {
    ...mark({ 'data-compute-remove-preview': 'studio' }),
    querySelectorAll: (sel: string) => sel === '[data-compute-remove-confirm]' ? [confirmBtn] : sel === '[data-compute-remove-cancel]' ? [cancelBtn] : [],
  }
  const rowEl = {
    ...mark({ 'data-compute-machine': 'studio', 'data-compute-pairing': initialPairing }),
    getAttribute: (k: string) => k === 'data-compute-pairing' ? currentPairing : k === 'data-compute-machine' ? 'studio' : null,
    querySelectorAll: (sel: string) => {
      if (sel === '[data-compute-remove-preview]') return previewOpen ? [previewEl] : []
      if (sel === '[data-compute-remove-open]') return previewOpen ? [] : [openBtn]
      if (sel === '[data-compute-remove-cancel]') return previewOpen ? [cancelBtn] : []
      if (sel === '[data-compute-remove-confirm]') return previewOpen ? [confirmBtn] : []
      return []
    },
  }
  const settingsRoot = {
    ...mark({ 'data-settings-root': '' }),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 600, width: 600, height: 600 }),
    querySelectorAll: (sel: string) => sel === 'section[aria-label]' ? [tileEl] : [],
  }
  const tileEl = {
    ...mark({ 'aria-label': 'External compute' }),
    closest: (sel: string) => sel === '[data-settings-root]' ? settingsRoot : null,
    contains: (el: unknown) => el === tileEl || el === openBtn || el === cancelBtn,
    querySelector: () => openBtn,
    querySelectorAll: (sel: string) => sel === '[data-compute-machine]' ? [rowEl] : [],
  }
  const mainOwner = {
    ...mark({ 'data-active-canvas-screen': 'settings' }),
    contains: (el: unknown) => el === settingsRoot || el === tileEl || el === openBtn || el === cancelBtn,
    querySelector: (sel: string) => sel === '[data-canvas-screen]' ? mainOwner : null,
    querySelectorAll: (sel: string) => sel.includes('data-settings-root') ? [settingsRoot] : [],
  }
  const page = {
    hidden: false,
    hasFocus: () => true,
    get activeElement() { return activeElement },
    querySelector: (sel: string) => screen === 'settings' && sel === '[data-active-canvas-screen="settings"]' ? mainOwner : null,
    querySelectorAll: (sel: string) => screen === 'settings' && sel.includes('data-settings-root') ? [settingsRoot] : [],
  } as unknown as Document

  const read = async (): Promise<PoolDestination[]> => [
    { name: 'studio', pairingId: currentPairing, destination: 'worker@studio', slots: 2, revoked: false, reachable: true, ready: true, version: '0.5.12' },
  ]
  const obs = () => ({ screen, visible: true, overlay: null, overlayStack: [], surface: undefined })
  return {
    drive: (op: 'open' | 'cancel', pairing = pairingA) =>
      driveMountedComputeRemove({ kind: 'compute-remove', op, name: 'studio', pairing }, page, read, () => true, el => Boolean(el), () => true, () => { screen = 'settings' }, obs, async () => {}),
    replacePairing: (next: string) => { currentPairing = next },
    isPreviewOpen: () => previewOpen,
    confirmClicks: () => confirmClicks,
  }
}

test('driveMountedComputeRemove opens and cancels removal preview for exact pairing without confirming removal', async () => {
  const f = makeFixture(pairingA)
  assert.equal(await f.drive('cancel', pairingA), false, 'cancel refuses when preview is not open')
  assert.equal(await f.drive('open', pairingA), true)
  assert.equal(f.isPreviewOpen(), true)
  assert.equal(f.confirmClicks(), 0, 'never clicks Confirm removal')

  // Replacement under the same machine name invalidates the old pairing ID.
  assert.equal(await f.drive('cancel', pairingB), false)
  assert.equal(await f.drive('cancel', pairingA), true)
  assert.equal(f.isPreviewOpen(), false)
  assert.equal(f.confirmClicks(), 0)

  // After a machine is replaced with a new pairingId under the same name, old pairingId fails closed.
  f.replacePairing(pairingB)
  assert.equal(await f.drive('open', pairingA), false)
  assert.equal(f.isPreviewOpen(), false)
  assert.equal(await f.drive('open', pairingB), true)
  assert.equal(f.isPreviewOpen(), true)
  assert.equal(f.confirmClicks(), 0)
})
