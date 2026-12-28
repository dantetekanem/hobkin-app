import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { mountView } from './view-draws.ts'

test('the real navigation offers a lesson only during fresh setup’s welcome, never on established homes or a replay', async () => {
  const { Trail } = await import('../src/app/Trail.tsx')
  const { useFirstVisit, firstVisit } = await import('../src/features/onboarding/welcome.ts')
  const { hostStore } = await import('../src/lib/host/index.ts')
  const before = hostStore.getState()
  hostStore.setState({ home: '/established', epoch: 7, messages: [] })
  const view = await mountView(() => createElement(Trail))
  const shown = () => Boolean(view.container.querySelector('[aria-label="Teach me more about this feature"]'))
  try {
    assert.equal(shown(), false)
    await view.change(() => useFirstVisit.setState(firstVisit('again', hostStore.getState()), true))
    assert.equal(shown(), false)
    await view.change(() => useFirstVisit.setState(firstVisit('first-run', hostStore.getState()), true))
    assert.equal(shown(), true)
    await view.change(() => hostStore.setState({ messages: [{ id: 'hi', role: 'user', content: 'hello' }] }))
    assert.equal(shown(), false)
  } finally {
    await view.unmount()
    hostStore.setState(before, true)
    useFirstVisit.setState(null, true)
  }
})
