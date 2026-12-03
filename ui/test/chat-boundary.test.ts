import assert from 'node:assert/strict'
import { after, mock, test } from 'node:test'
import { createElement, useState } from 'react'
import { mountView } from './view-draws.ts'

mock.method(console, 'error', () => {})
after(() => mock.restoreAll())

const { ChatBoundary, retryFailedChats } = await import('../src/app/ChatBoundary.tsx')

test('chat failure leaves the canvas usable and records the failure; Try again remounts chat', async () => {
  const error = new Error('chat draw failed')
  const attempts: unknown[][] = []
  let broken = true
  const Chat = () => {
    if (broken) throw error
    return createElement('p', null, 'chat works')
  }
  const Canvas = () => {
    const [count, setCount] = useState(0)
    return createElement('button', { onClick: () => setCount(count + 1) }, `canvas ${count}`)
  }
  const page = globalThis as unknown as { window?: Record<string, unknown> }
  page.window ??= {}
  const previous = page.window.hobkinRecovery
  page.window.hobkinRecovery = { record: (...args: unknown[]) => attempts.push(args) }
  const view = await mountView(() => createElement('main', null,
    createElement(ChatBoundary, { children: createElement(Chat) }), createElement(Canvas)))
  try {
    assert.match(view.container.textContent, /Chat could not be drawn/)
    assert.ok(attempts.some(([phase, failure]) => phase === 'chat' && failure === error))
    const main = view.container.firstChild!
    await view.change(() => main.childNodes[1]!.click())
    assert.match(main.textContent, /canvas 1/)

    const retry = main.childNodes[0]!.childNodes.find((child) => child.tagName === 'BUTTON')!
    await view.change(() => retry.click())
    assert.match(main.textContent, /Chat could not be drawn/)
    broken = false
    const retryAgain = main.childNodes[0]!.childNodes.find((child) => child.tagName === 'BUTTON')!
    await view.change(() => retryAgain.click())
    assert.equal(main.textContent, 'chat workscanvas 1')
  } finally {
    await view.unmount()
    page.window.hobkinRecovery = previous
  }
})

test('a hot update retries failed chat but does not remount healthy chat', async () => {
  let broken = true
  let mounts = 0
  const HealthyChat = () => {
    useState(() => ++mounts)
    return createElement('p', null, 'chat works')
  }
  const Chat = () => {
    if (broken) throw new Error('chat draw failed')
    return createElement(HealthyChat)
  }
  const view = await mountView(() => createElement(ChatBoundary, { children: createElement(Chat) }))
  try {
    assert.match(view.container.textContent, /Chat could not be drawn/)
    broken = false
    await view.change(retryFailedChats)
    assert.equal(view.container.textContent, 'chat works')
    assert.equal(mounts, 1)
    await view.change(retryFailedChats)
    assert.equal(mounts, 1)
  } finally {
    await view.unmount()
  }
})
