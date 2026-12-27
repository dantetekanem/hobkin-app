import assert from 'node:assert/strict'
import { after, beforeEach, mock, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { CommandError, HostConnection } from '../src/lib/host/connection.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import { screenStore } from '../src/lib/host/screen.ts'
import { chatLoginStrip } from '../src/features/chat/chat-login.ts'
import { emptyDraft } from '../src/features/chat/draft.ts'
import { emptyOutbox } from '../src/features/chat/outbox.ts'
import { useReportReply } from '../src/features/reports/reply.ts'
import { useQuotes } from '../src/features/selection/quotes.ts'

// No socket or browser: the actual chat store issues requests to a controlled host command boundary.
const sent: { name: string; args: unknown; answer: (value: unknown) => void; refuse: (error: Error) => void }[] = []
mock.method(HostConnection.prototype, 'command', (name: string, args: unknown) =>
  name === 'slash.list' ? Promise.resolve({ commands: [] }) : new Promise((answer, refuse) => sent.push({ name, args, answer, refuse })))
mock.timers.enable({ apis: ['setTimeout'] })
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, addEventListener() {}, removeEventListener() {},
} })
const { useChat } = await import('../src/features/chat/chat-store.ts')
const { ChatLoginStrip } = await import('../src/features/chat/ChatLoginStrip.tsx')
const { SigningIn } = await import('../src/features/signin/ConnectModels.tsx')

const failed: ChatMessage = { id: 'a'.repeat(64), role: 'assistant', at: 1000, content: 'Credentials rejected', modelFailure: { kind: 'auth', provider: 'openai-codex' } }
const notice: ChatMessage = { id: 'notice', role: 'notice', at: 1001, content: 'A notice after the failure' }
const user: ChatMessage = { id: 'next-user', role: 'user', at: 1002, content: 'A new message' }
const owner = { state: 'live', limits: { images: 4, imageBytes: 1 } } as const
const signedOut = { status: 'signed-out' } as const
const provider = { id: 'openai-codex', name: 'OpenAI Codex', signIn: { label: 'ChatGPT', subscription: true }, connected: true, connectedBy: 'sign-in' } as const
const home = '/fake/home'
const epoch = 1
const target = { failure: failed.id, home, epoch }
const report = { id: 'report', title: 'A report' }
const quote = { id: 'quote', text: 'A quote', from: null }
const image = { id: 'upload', name: 'image.png', mimeType: 'image/png', preview: 'blob:upload' }
const contextDraft = { ...emptyDraft, text: 'Draft text', attachments: [image], sent: ['Old message'], kept: [{ id: 'kept', at: 100, text: 'Kept draft', attachments: [] }] }
const turn = () => new Promise((resolve) => setImmediate(resolve))
const commands = () => sent.map(({ name, args }) => ({ name, args }))
const view = () => chatLoginStrip(hostStore.getState(), useChat.getState().loginPending)
const typed = (text: string) => useChat.getState().change({ type: 'typed', text })
const recover = () => useChat.getState().recoverLogin(target)

beforeEach(async () => {
  hostStore.setState({ ...initialHostState, link: 'open', snapshotReady: true, home, owner, epoch, model: 'live', messages: [failed, notice], signIn: signedOut, models: { models: [], providers: [provider] } }, true)
  await turn()
  sent.length = 0
  useChat.setState({ draft: contextDraft, outbox: emptyOutbox, commands: [], problem: null, said: null, loginPending: false })
  useReportReply.setState({ report })
  useQuotes.setState({ byTarget: { main: [quote] } })
})

after(() => {
  hostStore.setState(initialHostState, true)
  useChat.setState({ draft: emptyDraft, outbox: emptyOutbox, problem: null, said: null, loginPending: false })
  useReportReply.getState().clear()
  useQuotes.setState({ byTarget: {} })
  mock.timers.reset()
  mock.restoreAll()
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
  else Reflect.deleteProperty(globalThis, 'window')
})

function keptContext(text: string) {
  assert.deepEqual(useChat.getState().draft, { ...contextDraft, text })
  assert.deepEqual(useChat.getState().outbox, emptyOutbox)
  assert.equal(useReportReply.getState().report, report)
  assert.deepEqual(useQuotes.getState().byTarget.main, [quote])
  assert.deepEqual(hostStore.getState().messages, [failed, notice])
}

test('recovery targets the latest failed reply without submitting or clearing anything', async () => {
  assert.equal(view().failure, failed.id)
  assert.equal(view().blocked, false)
  recover()
  recover()
  assert.deepEqual(commands(), [{ name: 'signin.recover', args: { failure: failed.id } }])
  assert.equal(view().status, 'Starting sign-in…')
  keptContext('Draft text')

  hostStore.setState({ signIn: { status: 'signing-in', provider: 'openai-codex', lines: [], chat: true } })
  sent[0]!.answer({ ok: true })
  await turn()
  recover()
  assert.equal(sent.length, 1)
  assert.equal(view().blocked, true)

  hostStore.setState({ signIn: { status: 'signed-in', chatLogin: { provider: 'openai-codex', failure: failed.id, outcome: 'completed' } } })
  assert.equal(view().failure, undefined)
  assert.match(view().status ?? '', /can try your message again/)
  recover()
  assert.equal(sent.length, 1)
  keptContext('Draft text')
})

test('busy, stale, and changed-home recovery clicks cannot start a login', () => {
  hostStore.setState({ snapshot: { busy: true } })
  assert.equal(view().blocked, true)
  recover()
  hostStore.setState({ snapshot: {}, messages: [failed, user] })
  assert.equal(view().failure, undefined)
  recover()
  hostStore.setState({ messages: [failed], epoch: 2 })
  recover()
  hostStore.setState({ epoch, home: '/another/home' })
  recover()
  hostStore.setState({ home, snapshotReady: false })
  assert.equal(view().failure, undefined)
  recover()
  assert.deepEqual(commands(), [])
})

test('the recovery action cannot replace a provider’s API-key route or invent an unsupported OAuth flow', () => {
  for (const entry of [{ ...provider, connectedBy: 'key' as const }, { ...provider, signIn: undefined }]) {
    hostStore.setState({ models: { models: [], providers: [entry] } })
    assert.equal(view().failure, undefined)
    recover()
  }
  assert.deepEqual(commands(), [])
})

test('typed /login runs before the owner opens, command discovery, or image upload; malformed usage is never a prompt', async () => {
  hostStore.setState({ owner: { state: 'opening' } })
  typed('/login no two')
  assert.equal(await useChat.getState().send(), false)
  assert.match(useChat.getState().problem ?? '', /one provider ID/)
  assert.deepEqual(commands(), [])
  keptContext('/login no two')

  typed(' /LOGIN openai-codex ')
  assert.equal(await useChat.getState().sendDuring('interrupt'), false)
  assert.deepEqual(commands(), [{ name: 'slash.run', args: { name: '/login', args: 'openai-codex' } }])
  keptContext(' /LOGIN openai-codex ')

  typed('New text while starting')
  sent[0]!.refuse(new Error('This provider does not offer sign-in.'))
  await turn()
  assert.match(useChat.getState().problem ?? '', /does not offer sign-in/)
  assert.equal(view().blocked, false)
  keptContext('New text while starting')
})

test('the slash list and recovery use the same pending guard; a blocked command stays in the input', async () => {
  useChat.setState({ commands: [{ name: '/login', description: 'Sign in to a provider', source: 'hobkin', count: 0 }] })
  typed('/log')
  recover()
  assert.equal(useChat.getState().slashKey('Enter'), true)
  assert.equal(useChat.getState().draft.text, '/log')
  assert.equal(sent.length, 1)
  sent[0]!.refuse(Error('Recovery was stale.'))
  await turn()
  assert.equal(useChat.getState().slashKey('Enter'), true)
  assert.deepEqual(commands()[1], { name: 'slash.run', args: { name: '/login' } })
  keptContext('/log')
  sent[1]!.answer({})
  await turn()
  keptContext('')
})

test('a recoverable failure remains after cancel or refresh failure, with the specific outcome shown', () => {
  const result = { provider: 'openai-codex', failure: failed.id }
  hostStore.setState({ signIn: { ...signedOut, chatLogin: { ...result, outcome: 'cancelled' } } })
  assert.equal(view().status, 'Sign-in cancelled.')
  assert.equal(view().failure, failed.id)
  hostStore.setState({ signIn: { ...signedOut, chatLogin: { ...result, outcome: 'failed' }, problem: { code: 'port-busy', message: 'Pi’s sign-in port is busy.' } } })
  assert.equal(view().status, 'Pi’s sign-in port is busy.')
  hostStore.setState({ signIn: { ...signedOut, chatLogin: { ...result, outcome: 'refresh-failed' } } })
  assert.match(view().status ?? '', /could not be refreshed/)
  assert.equal(view().blocked, false)
  hostStore.setState({ messages: [failed, user] })
  assert.equal(view().status, undefined)
})

test('the recovery offer is a non-submitting button, disabled when busy and absent for history', (t) => {
  // Server rendering reads the store's server snapshot. Use the same host states as the live screen selector.
  t.mock.method(screenStore, 'getInitialState', hostStore.getState)
  const render = () => renderToStaticMarkup(createElement(ChatLoginStrip, { screen: 'home' }))
  const button = /<button[^>]*type="button"[^>]*>Auto-fix and login<\/button>/
  assert.match(render(), button)
  assert.doesNotMatch(render(), /<button[^>]* disabled=""/)
  hostStore.setState({ snapshot: { busy: true } })
  assert.match(render(), /<button[^>]* disabled=""[^>]*>Auto-fix and login<\/button>/)
  hostStore.setState({ snapshot: {}, messages: [failed, user] })
  assert.equal(render(), '')
})

test('chat login exposes the existing prompt and cancel inline only when the canvas route is protected', (t) => {
  t.mock.method(screenStore, 'getInitialState', hostStore.getState)
  const signIn = { status: 'signing-in', provider: 'openai-codex', lines: [], prompt: { id: 'prompt', kind: 'manual_code', message: 'Paste the redirect URL' } } as const
  const render = (screen: string) => renderToStaticMarkup(createElement(ChatLoginStrip, { screen }))
  hostStore.setState({ signIn: { ...signIn, lines: [], chat: true } })
  assert.doesNotMatch(render('home'), /Paste the redirect URL/)
  const work = render('work')
  assert.match(work, /<section aria-label="Model sign-in"/)
  assert.match(work, /Paste the redirect URL/)
  assert.match(work, /data-setup-signin-control="cancel"[^>]*>Cancel/)
  hostStore.setState({ signIn: { ...signIn, lines: [] } })
  assert.doesNotMatch(render('work'), /Paste the redirect URL/)
})

test('a plain request distinguishes lost acknowledgement from definite refusal', async () => {
  for (const mayHaveRun of [true, false]) {
    const sentRequest = useChat.getState().sendPlain('Set up my routines')
    sent.at(-1)!.refuse(new CommandError('disconnected', 'Disconnected', mayHaveRun))
    assert.equal(await sentRequest, mayHaveRun ? 'unknown' : false)
    assert.equal(useChat.getState().draft.text, 'Draft text')
  }
})

test('plain sends do not borrow the current draft or its login-like text', async () => {
  typed('/login')
  const send = useChat.getState().send('A request from settings')
  assert.deepEqual(commands(), [{ name: 'conversation.send', args: { text: 'A request from settings' } }])
  sent[0]!.answer({ id: 'accepted', queued: false })
  assert.equal(await send, true)
  assert.equal(useChat.getState().draft.text, '/login')
  assert.equal(useReportReply.getState().report, report)
  assert.deepEqual(useQuotes.getState().byTarget.main, [quote])
})

test('the existing sign-in surface shows refresh progress without reopening or cancelling browser approval', () => {
  const inProgress = { status: 'signing-in', provider: 'openai-codex', chat: true, authUrl: 'https://example.com/', lines: ['Pi is refreshing models…'] } as const
  const render = (finishing?: true) => renderToStaticMarkup(createElement(SigningIn, { signIn: { ...inProgress, lines: [...inProgress.lines], finishing }, onAnswer() {}, onCancel() {} }))
  assert.match(render(), /href="https:\/\/example\.com\/"/)
  const finishing = render(true)
  assert.doesNotMatch(finishing, /href=/)
  assert.match(finishing, /role="status"[^>]*>Pi is refreshing models…/)
  assert.match(finishing, /<button[^>]* disabled=""[^>]*>Cancel<\/button>/)
})
