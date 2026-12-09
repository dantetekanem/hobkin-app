import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReviewedControlDescriptor } from '#shared/integration/manifest.ts'
import { consentToReviewedControls } from '#shared/integration/reviewed-control-window.ts'
import { reviewedControlsInvitation, type ReviewedControlAttestation } from '#shared/integration/reviewed-controls.ts'
import { ReviewedFrameControls } from '../src/integration/reviewed-frame-controls.ts'

const descriptors: readonly ReviewedControlDescriptor[] = [
  { id: 'details', label: 'View', role: 'tab' },
  { id: 'summary', label: 'View', role: 'tab' },
  { id: 'draft', label: 'Draft', role: 'private-input' },
  { id: 'mic', label: 'Microphone', role: 'audio-permission' },
  { id: 'export', label: 'Export', role: 'external-owner' },
]
const state: readonly ReviewedControlAttestation[] = [
  { id: 'details', state: 'available' }, { id: 'summary', state: 'selected' },
  { id: 'draft', state: 'human-only' }, { id: 'mic', state: 'human-only' }, { id: 'export', state: 'human-only' },
]

/** No real frame, browser, integration, or OS action participates. */
function wire() {
  const sent: unknown[] = []
  const inert = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onmessageerror: null,
    postMessage: (message: unknown) => sent.push(message),
    close: () => {},
  }
  return { sent, port: inert as unknown as MessagePort, deliver: (data: unknown) => inert.onmessage?.({ data }) }
}
const current = () => true

test('one observed and declared available tab can be acknowledged; duplicate labels, human controls and replay cannot dispatch', async () => {
  const bridge = new ReviewedFrameControls('fixture', 'screen', descriptors)
  const doc = wire()
  bridge.connect(doc.port)
  assert.equal(bridge.inspect(current).status, 'not-observed')
  doc.deliver({ type: 'state', controls: state })
  const view = bridge.inspect(current)
  assert.equal(view.status, 'observed')
  assert.equal(view.controls.length, 5)
  assert.equal(view.controls[0]?.label, view.controls[1]?.label)
  assert.deepEqual(view.controls.slice(1).map(row => row.ref), [undefined, undefined, undefined, undefined])
  const ref = view.controls[0]?.ref
  assert.ok(ref?.startsWith('reviewed:'))
  const choice = bridge.choose(ref!, current)
  assert.deepEqual(doc.sent, [{ type: 'choose', id: 'details', ref }])
  doc.deliver({ type: 'ack', ref: 'old', accepted: true })
  doc.deliver({ type: 'state', controls: [{ id: 'details', state: 'selected' }] })
  doc.deliver({ type: 'ack', ref, accepted: true })
  const receipt = await choice
  assert.equal(receipt.status, 'acknowledged')
  assert.deepEqual(receipt.view.controls, [{ ...descriptors[0], state: 'selected' }])
  assert.equal((await bridge.choose(ref!, current)).status, 'refused')
  assert.equal((await bridge.choose('draft', current)).status, 'refused')
  assert.equal(doc.sent.length, 1)
  bridge.disconnect()
})

test('malformed or undeclared state is not a finite attestation; an observation expires on subsequent state or inspection', async () => {
  const bridge = new ReviewedFrameControls('fixture', 'screen', descriptors)
  const doc = wire()
  bridge.connect(doc.port)
  doc.deliver({ type: 'state', controls: state })
  const old = bridge.inspect(current).controls[0]?.ref
  const ref = bridge.inspect(current).controls[0]?.ref
  assert.ok(old && ref && old !== ref)
  assert.equal((await bridge.choose(old, current)).status, 'refused')
  assert.equal((await bridge.choose(ref, current)).status, 'refused', 'a choice consumes the entire observation, even on rejection')
  doc.deliver({ type: 'state', controls: [{ id: 'details', state: 'available', text: 'not admitted' }] })
  assert.equal(bridge.inspect(current).status, 'not-observed')
  doc.deliver({ type: 'state', controls: [{ id: 'private', state: 'available' }] })
  assert.equal(bridge.inspect(current).status, 'not-observed')
  doc.deliver({ type: 'state', controls: [{ id: 'draft', state: 'available' }] })
  assert.equal(bridge.inspect(current).status, 'not-observed')
  assert.deepEqual(doc.sent, [])
  bridge.disconnect()
})

test('a reload at the same address, covered owner or disposed instance cannot reuse outcomes or refs', async () => {
  const bridge = new ReviewedFrameControls('fixture', 'screen', descriptors)
  const first = wire(), replacement = wire()
  bridge.connect(first.port)
  first.deliver({ type: 'state', controls: state })
  const ref = bridge.inspect(current).controls[0]!.ref!
  const pending = bridge.choose(ref, current)
  bridge.connect(replacement.port)
  first.deliver({ type: 'ack', ref, accepted: true })
  assert.equal((await pending).status, 'unavailable')
  assert.equal(bridge.inspect(current).status, 'not-observed')
  replacement.deliver({ type: 'state', controls: state })
  assert.equal((await bridge.choose(ref, current)).status, 'refused')
  assert.deepEqual(replacement.sent, [])
  const newRef = bridge.inspect(current).controls[0]!.ref!
  let visible = true
  const next = bridge.choose(newRef, () => visible)
  visible = false
  replacement.deliver({ type: 'ack', ref: newRef, accepted: true })
  assert.equal((await next).status, 'unavailable')
  visible = true
  const finalRef = bridge.inspect(current).controls[0]!.ref!
  bridge.invalidate()
  assert.equal((await bridge.choose(finalRef, current)).status, 'refused')
  assert.equal(replacement.sent.length, 1)
  bridge.disconnect()
})

test('no host declaration remains non-opted-in; consenting without a local handler remains read-only', async () => {
  const bridge = new ReviewedFrameControls('fixture', 'screen', [])
  const doc = wire()
  bridge.connect(doc.port)
  doc.deliver({ type: 'state', controls: state })
  assert.deepEqual(bridge.inspect(current), { id: 'fixture', screen: 'screen', status: 'not-opted-in', controls: [] })
  assert.equal((await bridge.choose('details', current)).status, 'unavailable')
  const parent = {}
  let invite: ((event: unknown) => void) | undefined
  const own = { parent, addEventListener: (name: string, callback: (event: unknown) => void) => { if (name === 'message') invite = callback }, removeEventListener: () => {} } as unknown as Window
  const child = wire()
  const consent = consentToReviewedControls({ descriptors, state: () => state }, own)
  invite?.({ source: parent, data: { type: reviewedControlsInvitation }, ports: [child.port] })
  const expected = state.map(row => row.state === 'available' ? { ...row, state: 'disabled' } : row)
  assert.deepEqual(child.sent, [{ type: 'state', controls: expected }])
  child.deliver({ type: 'choose', id: 'details', ref: 'any' })
  assert.deepEqual(child.sent.at(-1), { type: 'ack', ref: 'any', accepted: false })
  consent.dispose()
  bridge.disconnect()
})

test('child opts in only to the parent port, never dispatches human controls, and closes on pagehide', () => {
  const doc = wire(), unrelated = wire()
  const parent = {}
  const listeners = new Map<string, (event: unknown) => void>()
  const own = { parent, addEventListener: (name: string, callback: (event: unknown) => void) => listeners.set(name, callback), removeEventListener: (name: string) => listeners.delete(name) } as unknown as Window
  let tab = false, privateInvocations = 0
  consentToReviewedControls({ descriptors, state: () => state.map(row => row.id === 'details' && tab ? { ...row, state: 'selected' } : row), navigation: { details: () => (tab = true), draft: () => (++privateInvocations > 0) } }, own)
  const message = (source: object, port: MessagePort) => listeners.get('message')?.({ source, data: { type: reviewedControlsInvitation }, ports: [port] })
  message({}, unrelated.port)
  assert.deepEqual(unrelated.sent, [])
  message(parent, doc.port)
  assert.deepEqual(doc.sent, [{ type: 'state', controls: state }])
  doc.deliver({ type: 'choose', id: 'draft', ref: 'a' })
  assert.equal(privateInvocations, 0)
  assert.deepEqual(doc.sent.at(-1), { type: 'ack', ref: 'a', accepted: false })
  doc.deliver({ type: 'choose', id: 'details', ref: 'b' })
  assert.equal(tab, true)
  assert.deepEqual(doc.sent.at(-1), { type: 'ack', ref: 'b', accepted: true })
  listeners.get('pagehide')?.({})
  assert.equal(listeners.has('message'), false)
  assert.equal(doc.port.onmessage, null)
})

test('opted-in drilldown, reveal, and cancel callbacks attest visible state; stale and unoffered choices are rejected', async () => {
  const operations: readonly ReviewedControlDescriptor[] = [
    { id: 'record', label: 'Open record', role: 'drilldown' },
    { id: 'safe-detail', label: 'Reveal detail', role: 'reveal' },
    { id: 'flow', label: 'Cancel flow', role: 'cancel' },
  ]
  const parent = {}
  const listeners = new Map<string, (event: unknown) => void>()
  const own = { parent, addEventListener: (name: string, callback: (event: unknown) => void) => listeners.set(name, callback), removeEventListener: (name: string) => listeners.delete(name) } as unknown as Window
  const doc = wire()
  const completed = new Set<string>()
  const invoked: string[] = []
  const perform = (id: string) => {
    invoked.push(id)
    completed.add(id)
    return true
  }
  const consent = consentToReviewedControls({
    descriptors: operations,
    state: () => operations.map(({ id }) => ({ id, state: completed.has(id) ? 'selected' as const : 'available' as const })),
    navigation: {
      record: () => perform('record'),
      'safe-detail': () => perform('safe-detail'),
      flow: () => perform('flow'),
    },
  }, own)
  listeners.get('message')?.({ source: parent, data: { type: reviewedControlsInvitation }, ports: [doc.port] })
  const attestations = () => operations.map(({ id }) => ({ id, state: completed.has(id) ? 'selected' as const : 'available' as const }))
  assert.deepEqual(doc.sent, [{ type: 'state', controls: attestations() }])

  doc.deliver({ type: 'choose', id: 'unoffered', ref: 'unoffered-ref' })
  assert.deepEqual(doc.sent.slice(-2), [
    { type: 'state', controls: attestations() },
    { type: 'ack', ref: 'unoffered-ref', accepted: false },
  ])
  assert.deepEqual(invoked, [])

  doc.deliver({ type: 'choose', id: 'record', ref: 'record-ref' })
  assert.deepEqual(doc.sent.slice(-2), [
    { type: 'state', controls: attestations() },
    { type: 'ack', ref: 'record-ref', accepted: true },
  ])
  assert.deepEqual(doc.sent.at(-2), { type: 'state', controls: [
    { id: 'record', state: 'selected' }, { id: 'safe-detail', state: 'available' }, { id: 'flow', state: 'available' },
  ] }, 'the accepted drilldown is visibly attested after its callback changes state')
  assert.deepEqual(invoked, ['record'])
  doc.deliver({ type: 'choose', id: 'record', ref: 'stale-record-ref' })
  assert.deepEqual(doc.sent.slice(-2), [
    { type: 'state', controls: attestations() },
    { type: 'ack', ref: 'stale-record-ref', accepted: false },
  ])
  assert.deepEqual(invoked, ['record'], 'a stale, no-longer-available operation cannot invoke its callback again')

  doc.deliver({ type: 'choose', id: 'safe-detail', ref: 'reveal-ref' })
  assert.deepEqual(doc.sent.at(-2), { type: 'state', controls: [
    { id: 'record', state: 'selected' }, { id: 'safe-detail', state: 'selected' }, { id: 'flow', state: 'available' },
  ] }, 'the accepted reveal is visibly attested after its callback changes state')
  assert.deepEqual(doc.sent.at(-1), { type: 'ack', ref: 'reveal-ref', accepted: true })

  doc.deliver({ type: 'choose', id: 'flow', ref: 'cancel-ref' })
  assert.deepEqual(doc.sent.at(-2), { type: 'state', controls: [
    { id: 'record', state: 'selected' }, { id: 'safe-detail', state: 'selected' }, { id: 'flow', state: 'selected' },
  ] }, 'the accepted cancel is visibly attested after its callback changes state')
  assert.deepEqual(doc.sent.at(-1), { type: 'ack', ref: 'cancel-ref', accepted: true })
  assert.deepEqual(invoked, ['record', 'safe-detail', 'flow'])
  consent.dispose()
})
