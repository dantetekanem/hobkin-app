import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { createElement } from 'react'
import { firstVisit, welcomeStillFits, showWelcome, useFirstVisit, SETUP_PROMPT, connectionVisit, setupQuestion } from '../src/features/onboarding/welcome.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

const first = { home: '/a', epoch: 1, messages: [{ role: 'user' as const, content: 'Set up a routine', id: 'setup' }] }

test('the welcome belongs to the first setup, not a manual tour, later question, reconnect or another home', () => {
  assert.equal(firstVisit('again', first), null)
  assert.equal(firstVisit('first-run', { ...first, home: null }), null)
  assert.equal(firstVisit('first-run', first), null, 'history wins even if the local setup mark was lost')
  assert.equal(firstVisit('first-run', first, 'another request'), null)
  const visit = firstVisit('first-run', first, 'Set up a routine')
  assert.equal(welcomeStillFits(visit, first), true)
  assert.equal(welcomeStillFits(visit, { ...first, messages: [...first.messages, { id: 'notice', role: 'notice', content: '' }] }), true)
  assert.equal(welcomeStillFits(visit, { ...first, messages: [...first.messages, { id: 'next', role: 'user', content: 'Hi' }] }), false)
  assert.equal(welcomeStillFits(visit, { ...first, epoch: 2 }), false)
  assert.equal(welcomeStillFits(visit, { ...first, home: '/b' }), false)
  assert.equal(welcomeStillFits(null, first), false)
})

test('a later account offers the same three setups in the current conversation without repeating first-run Home', () => {
  const provider = { id: 'openrouter', name: 'OpenRouter', connected: true, connectedBy: 'environment' as const }
  const host = { ...first, models: { providers: [provider], models: [{ id: 'x', name: 'x', thinking: ['low'], provider: provider.id, contextWindow: null }] } }
  const later = connectionVisit(host, provider)!
  assert.equal(later.first, false)
  assert.ok(welcomeStillFits(later, host))
  assert.match(setupQuestion(later), /OpenRouter API/)
  assert.match(setupQuestion({ ...later, account: { id: 'openai-codex', connectedBy: 'sign-in' } }), /ChatGPT subscription/)
  for (const question of [SETUP_PROMPT, setupQuestion(later)]) assert.match(question, /Light, Balanced (?:and|or) Heavy/)
  assert.ok(!welcomeStillFits(later, { ...host, models: null }))
  assert.ok(!welcomeStillFits(later, { ...host, models: { providers: [provider], models: [] } }))
  assert.ok(!welcomeStillFits(later, { ...host, messages: [] }))
  const visit = firstVisit('first-run', { ...host, messages: [] })!
  assert.ok(visit.first)
  assert.equal(setupQuestion(visit), setupQuestion(later))
})

test('the welcome never covers an unavailable home, a live card or a pending decision', () => {
  assert.ok(showWelcome(true, false, 0, 0))
  assert.ok(!showWelcome(false, false, 0, 0))
  assert.ok(!showWelcome(true, true, 0, 0))
  assert.ok(!showWelcome(true, false, 1, 0))
  assert.ok(!showWelcome(true, false, 0, 1))
})

test('the first question respects a busy composer, focuses an editable draft and sends the edited words on Enter', async t => {
  const old = ['window', 'location'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, { location: { search: '' }, window: Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  }) })
  t.after(() => {
    for (const [key, value] of old) {
      if (value) Object.defineProperty(globalThis, key, value)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  readViews({
    'components/ui/tooltip.tsx': { Tooltip: passing, TooltipTrigger: passing, TooltipContent: () => null },
    'motion/react': { motion: stillMotion, AnimatePresence: passing },
    'features/chat/AttachmentTray.tsx': { AttachButton: () => null, AttachmentTray: () => null },
    'features/chat/ChatAvatar.tsx': { ChatAvatar: () => null },
    'features/chat/PromptEditor.tsx': { PromptEditor: () => null },
    'features/chat/SlashPanel.tsx': { SlashPanel: () => null, slashRowId: () => '' },
    'features/chat/StatusLine.tsx': { StatusLine: () => null },
    'features/chat/TalkControls.tsx': { QueuedRows: () => null, SendButton: () => null, imagesLine: () => '' },
  })
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const { hostStore } = await import('../src/lib/host/index.ts')
  const { useChat } = await import('../src/features/chat/chat-store.ts')
  const { Composer } = await import('../src/features/chat/Composer.tsx')
  const { useReportReply } = await import('../src/features/reports/reply.ts')
  const sent: string[] = []
  const command = mock.method(HostConnection.prototype, 'command', (name: string, args: { text: string }) => {
    if (name === 'conversation.send') sent.push(args.text)
    return new Promise(() => {})
  })
  const before = hostStore.getState()
  const chat = useChat.getState()
  hostStore.setState({ home: '/new', epoch: 7, link: 'open', owner: { state: 'live', limits: { images: 4, imageBytes: 1 } } })
  const visit = firstVisit('first-run', hostStore.getState())
  useFirstVisit.setState(visit, true)
  const scroll = { scroller: { current: null }, content: { current: null }, pinned: true, jumpToLatest() {}, stick() {}, scrollByPage() {}, onScroll() {} }
  const view = await mountView(() => createElement(Composer, { scroll, followWithin: { current: null } }), true)
  try {
    const input = view.container.querySelector('textarea')!
    const offer = () => view.container.querySelector('button[data-setup-suggestion]')
    assert.match(offer()!.textContent, /Light[\s\S]*Balanced[\s\S]*Heavy/)
    assert.equal(input.value, '')
    await view.change(() => {
      const first = offer()!
      chat.change({ type: 'typed', text: 'My own question' })
      first.click()
    })
    assert.equal(offer(), null)
    assert.equal(input.value, 'My own question')
    await view.change(() => chat.change({ type: 'typed', text: '' }))
    await view.change(() => {
      const first = offer()!
      chat.change({ type: 'attached', attachment: { id: 'a', name: 'photo', mimeType: 'image/png', preview: 'blob:test' } })
      first.click()
    })
    assert.equal(offer(), null)
    assert.equal(input.value, '')
    assert.equal(useChat.getState().draft.attachments[0]?.id, 'a')
    await view.change(() => chat.change({ type: 'detached', id: 'a' }))
    await view.change(() => {
      const first = offer()!
      useReportReply.getState().attach({ id: '1', title: 'New report' })
      first.click()
    })
    assert.equal(input.value, '')
    assert.equal(useReportReply.getState().report?.id, '1')
    await view.change(() => useReportReply.getState().clear())
    await view.change(() => {
      const first = offer()!
      hostStore.setState({ epoch: 8 })
      first.click()
    })
    assert.equal(input.value, '')
    assert.equal(offer(), null)
    await view.change(() => hostStore.setState({ epoch: 7 }))
    await view.change(() => view.container.querySelector('button[aria-label="Dismiss suggestion"]')!.click())
    assert.equal(input.value, '')
    assert.equal(offer(), null)
    await view.change(() => useFirstVisit.setState(visit, true))
    await view.change(() => {
      const old = offer()!
      useFirstVisit.setState({ ...visit! }, true)
      old.click()
    })
    assert.equal(input.value, '', 'a stale button cannot consume the next connection’s question')
    await view.change(() => offer()!.click())
    assert.equal(input.value, SETUP_PROMPT)
    assert.equal(document.activeElement, input)
    assert.deepEqual(sent, [])
    const edited = input.value + ' I mostly write code.'
    Object.assign(input, { selectionStart: edited.length, selectionEnd: edited.length })
    await view.change(() => input.focusIn())
    await view.change(() => chat.change({ type: 'typed', text: edited }))
    await view.change(() => input.press('Enter'))
    assert.deepEqual(sent, [edited])
    assert.equal(useFirstVisit.getState(), null)
  } finally {
    await view.unmount()
    useReportReply.getState().clear()
    hostStore.setState(before)
    useChat.setState(chat)
    useFirstVisit.setState(null, true)
    command.mock.restore()
  }
})
