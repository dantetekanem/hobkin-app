import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LayoutReceipt } from '#shared/protocol/ui-drive-layout.ts'
import { createMountedLayout } from '../src/app/layout-window.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { useGrids } from '../src/app/grid-store.ts'
import { useView } from '../src/app/view-store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { mountedPage } from './mounted-page-fixture.ts'

/** No actual document, local settings, agent, chat or host transport is used. */
test('layout receipts require current committed geometry and do not authorize replay, takeover or a hidden page', t => {
  const host = hostStore.getState(), view = useView.getState(), grids = useGrids.getState()
  t.after(() => { hostStore.setState(host, true); useGrids.setState(grids, true); useView.setState(view, true) })
  hostStore.setState({ link: 'open', owner: { state: 'live', limits: { images: 0, imageBytes: 0 } }, snapshotReady: true, snapshot: { ...host.snapshot, connection: 'connected', runs: [], hobkins: [] } })
  useGrids.setState({ grids: [] })
  useView.setState({ screen: 'home', conversationWidth: 460, spotlight: false, veil: null, previewFrom: null, previewReturn: null })
  const fixture = mountedPage(), page = fixture.document
  const chat = fixture.element({ chatSide: '' }), seam = fixture.element({ layoutConversationDivider: '' })
  const surface = fixture.element({ canvasSurface: '' }), section = fixture.element({ canvasScreen: 'home' }), owner = fixture.element()
  owner.parentElement = section; section.parentElement = surface
  seam.attrs.set('role', 'separator'); seam.attrs.set('aria-orientation', 'vertical')
  Object.defineProperty(page, 'querySelectorAll', { value: (selector: string) => [chat, seam, surface, section, owner].filter(node => node.matches(selector)) })
  const draw = (width: number) => {
    const rect = (left: number, width: number) => ({ left, top: 0, width, height: 800, right: left + width, bottom: 800 })
    chat.getBoundingClientRect = () => rect(0, width)
    seam.getBoundingClientRect = () => rect(width, 10)
    surface.getBoundingClientRect = section.getBoundingClientRect = owner.getBoundingClientRect = () => rect(width + 10, 1400 - width - 10)
    seam.attrs.set('aria-valuenow', String(width))
  }
  const observed = (): UiDriveObservation => ({ screen: 'home', routeKey: 'home', owner, visible: true, focus: null, overlay: null, selection: null, controls: [] })
  let intent = 0, allowed = true
  const mounted = createMountedLayout(page, node => !!node, () => intent)
  const mayAct = () => allowed
  const selected = (result: ReturnType<NonNullable<ReturnType<typeof mounted>>>): LayoutReceipt => {
    if (result.status !== 'selected') throw new Error(`Expected visible layout: ${result.status}`)
    return result.layout
  }
  const show = () => selected(mounted({ kind: 'layout', op: 'show' }, observed(), mayAct)!(observed()))
  draw(460)
  let receipt = show()
  assert.equal(receipt.conversationWidth, 460)
  const resize = mounted({ kind: 'layout', op: 'resize', target: 'conversation', width: 580, ref: receipt.ref }, observed(), mayAct)!
  assert.equal(useView.getState().conversationWidth, 580)
  assert.equal(resize(observed()).status, 'waiting', 'store writes are not visible receipt evidence')
  draw(580)
  const beforeResize = receipt.ref
  receipt = selected(resize(observed()))
  assert.notEqual(receipt.ref, beforeResize)
  assert.equal(receipt.conversationWidth, 580)
  assert.equal(mounted({ kind: 'layout', op: 'reset', target: 'conversation', ref: beforeResize }, observed(), mayAct)!(observed()).status, 'stale')
  receipt = show(); intent++
  assert.equal(mounted({ kind: 'layout', op: 'reset', target: 'conversation', ref: receipt.ref }, observed(), mayAct)!(observed()).status, 'stale')
  receipt = show(); fixture.hide(true)
  assert.equal(mounted({ kind: 'layout', op: 'reset', target: 'conversation', ref: receipt.ref }, observed(), mayAct), undefined)
  fixture.hide(false); receipt = show()
  const reset = mounted({ kind: 'layout', op: 'reset', target: 'conversation', ref: receipt.ref }, observed(), mayAct)!
  draw(460); allowed = false
  assert.equal(reset(observed()).status, 'unavailable', 'deadline/takeover cannot attest a later paint')
})
