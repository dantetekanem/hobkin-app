import assert from 'node:assert/strict'
import { after, beforeEach, mock, test } from 'node:test'
import { createElement } from 'react'
import { create } from 'zustand'
import { applyHostMessage, applyLink, initialHostState, type HostState } from '../src/lib/host/state.ts'
import { mountView, readViews } from './view-draws.ts'

const hostStore = create<HostState>(() => initialHostState)
readViews({ 'lib/host/index.ts': { useHost: hostStore, hostStore } })
const { SetupStatus } = await import('../src/features/onboarding/SetupStatus.tsx')
mock.timers.enable({ apis: ['setTimeout'] })
after(() => mock.timers.reset())
beforeEach(() => hostStore.setState({
  ...initialHostState, link: 'open', home: '/fixture', epoch: 1, model: 'live', owner: { state: 'opening' },
  signIn: { status: 'signed-in' }, hex: 'missing',
}, true))
const live = { state: 'live', limits: { images: 4, imageBytes: 1024 } } as const

test('ten seconds is a status threshold, not a mandatory delay, failure or retry', async () => {
  const view = await mountView(() => createElement(SetupStatus))
  try {
    await view.change(() => { mock.timers.tick(9_999) })
    assert.equal(view.container.textContent, '')
    await view.change(() => { mock.timers.tick(1) })
    assert.match(view.container.textContent, /Chat is still starting/)
    await view.change(() => hostStore.setState({ owner: live }))
    assert.equal(view.container.textContent, '')
    await view.change(() => hostStore.setState({ epoch: 2, owner: { state: 'opening' } }))
    await view.change(() => { mock.timers.tick(9_000) })
    await view.change(() => hostStore.setState({ owner: live }))
    await view.change(() => { mock.timers.tick(10_000) })
    assert.equal(view.container.textContent, '')
  } finally { await view.unmount() }
})

test('only the current signed-in opening can show a pending chat', async () => {
  hostStore.setState({ signIn: { status: 'signed-out' } })
  const view = await mountView(() => createElement(SetupStatus))
  try {
    await view.change(() => { mock.timers.tick(15_000) })
    assert.equal(view.container.textContent, '')
    await view.change(() => hostStore.setState({ signIn: { status: 'signed-in' } }))
    await view.change(() => { mock.timers.tick(9_000) })
    await view.change(() => hostStore.setState({ epoch: 2 }))
    await view.change(() => { mock.timers.tick(1_000) })
    assert.equal(view.container.textContent, '')
    await view.change(() => hostStore.setState({ owner: { state: 'failed', message: 'Launch failed' } }))
    await view.change(() => { mock.timers.tick(15_000) })
    assert.equal(view.container.textContent, '')
  } finally { await view.unmount() }
})

test('Hex announces actual completion or failure after leaving setup, not a local check or another Mac', async () => {
  hostStore.setState({ owner: live })
  const view = await mountView(() => createElement(SetupStatus))
  const change = (hex: NonNullable<HostState['hex']>) =>
    view.change(() => hostStore.setState(s => applyHostMessage(s, { type: 'hex', state: hex })))
  try {
    await change('ready')
    assert.equal(view.container.textContent, '')
    await change('installing')
    await change('failed')
    assert.match(view.container.textContent, /retry/i)
    await change('installing')
    assert.equal(view.container.textContent, '')
    await change('ready')
    assert.match(view.container.textContent, /Hex.*ready/i)
    await view.change(() => { mock.timers.tick(10_000) })
    assert.equal(view.container.textContent, '')
    await change('installing')
    await view.change(() => hostStore.setState(s => applyLink(s, 'lost')))
    await view.change(() => hostStore.setState({ link: 'open', home: '/another', epoch: 3, hex: 'ready' }))
    assert.equal(view.container.textContent, '')
  } finally { await view.unmount() }
})
