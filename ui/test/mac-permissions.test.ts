import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { initialHostState, type HostState } from '../src/lib/host/state.ts'
import { mountView, readViews } from './view-draws.ts'
import { backgroundPermission, useNoticePermission } from '../src/features/notifications/permission.ts'

const calls: string[] = []
let mic: string | null, notice: string, screen: { granted: boolean; asked: boolean }
let media: () => Promise<unknown>, answer: () => Promise<string>
const busy: boolean[] = []
let focused = true
const invoke = async (name: string, args?: { ask?: boolean }) => {
  calls.push(name + (args?.ask ? ':ask' : ''))
  switch (name) {
    case 'shell_features': return { notices: true }
    case 'microphone_permission': return mic
    case 'notice_permission': return args?.ask ? answer() : notice
    case 'screen_capture_permission': return screen
    case 'screen_capture_request_permission': return screen = { granted: false, asked: true }
    default: throw Error(`Unexpected command ${name}`)
  }
}
readViews({
  'components/ui/button.tsx': { Button: 'button' },
  'lib/open-link.ts': { openAddress: () => assert.fail('must not open any app') },
  'lib/host/index.ts': {
    useHost: (select: (state: HostState) => unknown) => select(initialHostState),
    runCommand: async () => ({ needs: [] }),
  },
})
const { NeedsReview } = await import('../src/features/onboarding/NeedsReview.tsx')

async function review(only?: 'gh') {
  mic = notice = 'prompt'
  screen = { granted: false, asked: false }
  answer = async () => 'granted'
  media = async () => stream()
  focused = true
  busy.length = calls.length = 0
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: (request: MediaStreamConstraints) => {
    calls.push('microphone')
    assert.deepEqual(request, { audio: true, video: false })
    return media()
  } } })
  const view = await mountView(() => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } })
    Object.assign(document, { visibilityState: 'visible', hasFocus: () => focused })
    return createElement(NeedsReview, { only, onboarding: true, onBusy: value => busy.push(value) }, 'Go on')
  }, true)
  const button = (text: string) => view.container.querySelectorAll('button').find(node => node.textContent === text && !node.disabled)
  const press = (label = 'Ask for permissions') => {
    const node = button(label)
    assert.ok(node, `${label} unavailable: ${view.container.textContent}`)
    Reflect.get(node, 'bubble').call(node, 'click', undefined, { isTrusted: true })
  }
  return { view, button, press, async close() {
    await view.unmount()
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
    if (previous) Object.defineProperty(navigator, 'mediaDevices', previous)
    else Reflect.deleteProperty(navigator, 'mediaDevices')
  } }
}
function stream() {
  mic = 'granted'
  const tracks = [1, 2].map(index => ({ stop: () => calls.push(`stop${index}`) }))
  return { getTracks: () => tracks, getAudioTracks: () => tracks }
}
const prompts = () => calls.filter(name => ['microphone', 'stop1', 'stop2', 'notice_permission:ask', 'screen_capture_request_permission'].includes(name))

test('review, recheck and synthetic clicks cannot prompt; a real click opens only the mic, stops every track and waits for each answer', async () => {
  const { view, close, button, press } = await review()
  const pending = Promise.withResolvers<unknown>(), notification = Promise.withResolvers<string>()
  media = () => pending.promise
  answer = () => notification.promise
  try {
    await view.change(() => button('Look again')!.click())
    await view.change(() => button('Ask for permissions')!.click())
    assert.deepEqual(prompts(), [])
    await view.change(() => {
      press()
      assert.deepEqual(prompts(), ['microphone'], 'WebKit needs the original gesture')
      press()
    })
    assert.deepEqual(busy, [true])
    assert.equal(button('Look again'), undefined)
    await view.change(() => pending.resolve(stream()))
    assert.deepEqual(prompts(), ['microphone', 'stop1', 'stop2', 'notice_permission:ask'])
    await view.change(() => notification.resolve('denied'))
    assert.deepEqual(prompts(), ['microphone', 'stop1', 'stop2', 'notice_permission:ask', 'screen_capture_request_permission'])
    assert.deepEqual(busy, [true, false])
    assert.equal(useNoticePermission.getState().state, 'denied')
    assert.match(view.container.textContent, /System Settings/)
    assert.match(view.container.textContent, /Screen & System Audio Recording/)
    assert.ok(button('Look again'))
  } finally { await close() }
})

test('a refusal skips that permission, previous screen requests go to Settings, a recheck reads restored access without asking', async () => {
  const { view, button, press, close } = await review()
  try {
    mic = 'denied'; screen.asked = true
    await view.change(() => press('Look again'))
    await view.change(() => press())
    assert.deepEqual(prompts(), ['notice_permission:ask'])
    assert.match(view.container.textContent, /Privacy & Security/)
    mic = notice = 'granted'; screen.granted = true
    await view.change(() => press('Look again'))
    assert.equal(button('Ask for permissions'), undefined)
    assert.doesNotMatch(view.container.textContent, /Privacy & Security/)
    assert.deepEqual(prompts(), ['notice_permission:ask'])
  } finally { await close() }
})

test('leaving, stopping, or losing the foreground suppresses subsequent dialogs even on a late WebKit grant', async () => {
  for (const reason of ['leave', 'stop', 'hide']) {
    const { view, press, close } = await review()
    const pending = Promise.withResolvers<unknown>()
    media = () => pending.promise
    await view.change(() => press())
    if (reason === 'leave') await close()
    if (reason === 'stop') await view.change(() => press('Stop asking'))
    if (reason === 'hide') focused = false
    await view.change(() => pending.resolve(stream()))
    assert.deepEqual(prompts(), ['microphone', 'stop1', 'stop2'], reason)
    assert.deepEqual(busy, [true, false], reason)
    if (reason !== 'leave') await close()
  }
})

test('missing input and an unanswered native notification do not claim permission or stack another dialog', async () => {
  const { view, press, close } = await review()
  media = async () => { throw new DOMException('No input', 'NotFoundError') }
  answer = async () => 'unknown'
  try {
    await view.change(() => press())
    assert.deepEqual(prompts(), ['microphone', 'notice_permission:ask'])
    assert.match(view.container.textContent, /No microphone/)
    assert.equal(useNoticePermission.getState().state, 'unknown')
    assert.deepEqual(busy, [true, false])
  } finally { await close() }
})

test('the GitHub-only review never checks Mac permissions', async () => {
  const { close, button } = await review('gh')
  try {
    assert.equal(button('Ask for permissions'), undefined)
    assert.deepEqual(calls, [])
  } finally { await close() }
})

test('background delivery reads permission without asking even if setup was skipped', async () => {
  for (const state of ['prompt', 'denied', 'granted'] as const) {
    const asked: boolean[] = []
    const granted = await backgroundPermission({ permission: async ask => { asked.push(ask); return state } })
    assert.deepEqual(asked, [false])
    assert.equal(granted, state === 'granted')
  }
})

test('a WebKit refusal overrides native eligibility; unsupported browser queries do not hide native grants', async () => {
  const { view, press, close } = await review()
  const before = Object.getOwnPropertyDescriptor(navigator, 'permissions')
  try {
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'denied' }) } })
    await view.change(() => press('Look again'))
    await view.change(() => press())
    assert.deepEqual(prompts(), ['notice_permission:ask', 'screen_capture_request_permission'])
    assert.match(view.container.textContent, /Microphone: Not allowed/)
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => { throw Error('unsupported') } } })
    notice = 'denied'; mic = 'granted'; screen.asked = false
    await view.change(() => press('Look again'))
    await view.change(() => press())
    assert.deepEqual(prompts(), ['notice_permission:ask', 'screen_capture_request_permission', 'screen_capture_request_permission'])
  } finally {
    if (before) Object.defineProperty(navigator, 'permissions', before)
    else Reflect.deleteProperty(navigator, 'permissions')
    await close()
  }
})

test('WebKit refusing access keeps setup usable and allows the remaining prompts', async () => {
  const { view, press, button, close } = await review()
  try {
    media = async () => { throw new DOMException('Blocked', 'NotAllowedError') }
    await view.change(() => press())
    assert.deepEqual(prompts(), ['microphone', 'notice_permission:ask', 'screen_capture_request_permission'])
    assert.match(view.container.textContent, /Microphone: Not allowed/)
    assert.equal(button('Ask for permissions'), undefined)
    assert.deepEqual(busy, [true, false])
  } finally { await close() }
})

test('Stop asking releases navigation, ignores a late notification grant and requires a fresh read', async () => {
  const { view, press, button, close } = await review()
  const pending = Promise.withResolvers<string>()
  try {
    mic = 'granted'
    answer = () => pending.promise
    await view.change(() => press('Look again'))
    await view.change(() => press())
    await view.change(() => press('Stop asking'))
    assert.deepEqual(busy, [true, false])
    assert.equal(button('Ask for permissions'), undefined)
    await view.change(() => pending.resolve('granted'))
    assert.deepEqual(prompts(), ['notice_permission:ask'])
    assert.equal(useNoticePermission.getState().state, 'prompt')
    notice = 'granted'
    await view.change(() => press('Look again'))
    assert.ok(button('Ask for permissions'))
    assert.equal(useNoticePermission.getState().state, 'granted')
    assert.deepEqual(prompts(), ['notice_permission:ask'])
  } finally { await close() }
})
