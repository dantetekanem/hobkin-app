import { keyLabel } from '../src/lib/platform.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { mountView, readViews } from './view-draws.ts'

readViews()
const { hostStore } = await import('../src/lib/host/index.ts')
const { DiscoveryCard } = await import('../src/features/discovery/DiscoveryCard.tsx')
const { useChat } = await import('../src/features/chat/chat-store.ts')
const { useView } = await import('../src/app/view-store.ts')

test('only live lessons reach the composer, for 30 seconds; reading and typing spend incoming opportunities', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  hostStore.setState({ home: '/test', snapshotReady: true, link: 'open', owner: { state: 'live', limits: { images: 4, imageBytes: 1 } } })
  useView.setState({ screen: 'home', canvasEngaged: false })
  const view = await mountView(() => createElement(DiscoveryCard, { home: '/test', quiet: true }))
  try {
    assert.ok(view.container.textContent.includes(keyLabel('⌘L')))
    assert.match(view.container.textContent, /focus the main message box/)
    await view.change(() => t.mock.timers.tick(30000))
    assert.equal(view.container.textContent, '')
    await view.change(() => hostStore.setState({ widgets: { widgets: [], running: [], problem: null, values: {} } }))
    assert.match(view.container.textContent, /free disk space/)
    await view.change(() => hostStore.setState({ canvas: { open: true, kind: 'drawing', url: 'https://example.com/drawing', title: 'Map', revision: 1 } }))
    await view.change(() => t.mock.timers.tick(15000))
    await view.change(() => useView.getState().engageCanvas())
    assert.match(view.container.textContent, /free disk space/, 'starting a canvas drag keeps the current Tip')
    await view.change(() => useView.getState().disengageCanvas())
    await view.change(() => useChat.getState().change({ type: 'typed', text: 'my draft' }))
    assert.match(view.container.textContent, /free disk space/, 'typing keeps the visible tip')
    await view.change(() => t.mock.timers.tick(14999))
    assert.match(view.container.textContent, /free disk space/)
    await view.change(() => t.mock.timers.tick(1))
    assert.equal(view.container.textContent, '')
    await view.change(() => useChat.getState().change({ type: 'typed', text: '' }))
    await view.change(() => hostStore.setState({ snapshot: { homeThoughts: [{ id: 'x', text: 'Not a lesson' }], reportAttention: [{ scheduleId: 'email', ignored: true }] } }))
    assert.equal(view.container.textContent, '')
    await view.change(() => hostStore.setState({ canvas: { open: true, kind: 'drawing', url: 'https://example.com/drawing', title: 'Map', revision: 2 } }))
    assert.match(view.container.textContent, /drawing is still open/)
    await view.change(() => useChat.getState().change({ type: 'typed', text: 'busy' }))
    const box = view.container.firstChild
    const close = box?.childNodes.flatMap(row => row.childNodes).find(node => node.attributes['aria-label'] === 'Close tip')
    assert.ok(close)
    await view.change(() => close.click())
    assert.equal(view.container.textContent, '')
    assert.equal(useChat.getState().draft.text, 'busy')
    await view.change(() => hostStore.setState({ link: 'lost' }))
    await view.change(() => { useView.setState({ screen: 'integrations' }); hostStore.setState({ link: 'open' }) })
    await view.change(() => useChat.getState().change({ type: 'typed', text: '' }))
    assert.equal(view.container.textContent, '', 'a teaching opportunity during typing does not replay')
  } finally { await view.unmount() }
})
