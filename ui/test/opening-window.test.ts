import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { create } from 'zustand'
import { initialHostState } from '../src/lib/host/state.ts'
import { openingPhase } from '../src/lib/host/frame.ts'
import { mountView, readViews } from './view-draws.ts'

test('the window draws one status until the first snapshot, then keeps the workspace through a restart', async () => {
  const useHost = create(() => initialHostState)
  readViews({
    'lib/host/hooks.ts': { useHost: () => useHost(state => openingPhase(state, true)) },
    'features/onboarding/store.ts': { useSetup: () => false },
    'features/settings/store.ts': { useSettings: () => true },
    'components/Mark.tsx': { Mark: () => null },
  })
  const { OpeningWindow } = await import('../src/app/OpeningWindow.tsx')
  const view = await mountView(() => createElement(OpeningWindow, { children: createElement('textarea') }))
  try {
    expect(view.container.querySelectorAll('[role="status"]').length).toBe(1)
    expect(view.container.querySelector('textarea')).toBeNull()
    await view.change(() => useHost.setState({ home: '/home', link: 'open', owner: { state: 'opening' } }))
    expect(view.container.querySelector('textarea')).toBeNull()
    await view.change(() => useHost.setState({ owner: { state: 'live', limits: { images: 1, imageBytes: 10 } }, snapshotReady: true }))
    const draft = view.container.querySelector('textarea')
    expect(draft).toBeTruthy()
    await view.change(() => useHost.setState({ owner: { state: 'opening' }, snapshotReady: false }))
    expect(view.container.querySelector('textarea')).toBe(draft)
  } finally {
    await view.unmount()
  }
})
