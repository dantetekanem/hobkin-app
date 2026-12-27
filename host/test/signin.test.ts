import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { SignInState } from '#shared/protocol/signin.ts'
import type { SlashCommand } from '#shared/protocol/slash.ts'
import type { PiAuthInteraction } from '../src/pi.ts'
import { runCommand, type CommandHooks } from '../src/commands.ts'
import { SignIn, withoutSecrets } from '../src/signin.ts'
import { turnEventOf } from '../src/turn-relay.ts'
import { afterTest, Client, FAKE_SECRETS, fakeModelAccess, hostFor, type FakeAccessOptions, type View } from './support.ts'

const AUTH_URL = 'https://auth.openai.example/authorize?client_id=pi&state=public-state'
const REDIRECT = 'http://127.0.0.1:1455/auth/callback?code=SECRET-AUTH-CODE&state=public-state'

async function signInHost(t: TestContext, options: FakeAccessOptions = {}) {
  const pi = fakeModelAccess(options)
  const opened: string[] = []
  const log: string[] = []
  const host = await hostFor(t, { access: async () => pi.access, openUrl: (url) => void opened.push(url), log: (line) => void log.push(line) })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  const status = (wanted: SignInState['status']) => client.until((view) => view.signIn?.status === wanted, `sign-in to be ${wanted}`)
  return { ...pi, client, opened, log, status }
}

const signingIn = (view: View) => view.signIn as Extract<SignInState, { status: 'signing-in' }>

function latch() {
  let resolve = () => {}
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

// A deferred fake, never a real browser or provider. The two phases must use the same single-flight lock.
test('chat login waits for user approval and the existing chat refresh, without a duplicate sign-in', async () => {
  const browser = browserFlow()
  const pi = fakeModelAccess({ stored: ['openai'], flow: browser.flow })
  const refreshing = latch()
  const release = latch()
  const finished = latch()
  const opened: string[] = []
  const signIn = new SignIn({ access: async () => pi.access, keychain: false, log: () => {}, openUrl: (url) => void opened.push(url), onChange: () => {
    if ('chatLogin' in signIn.state && signIn.state.chatLogin) finished.resolve()
  } })
  const failure = 'f'.repeat(64)
  await signIn.start('openai', { failure, refreshMain: async () => { refreshing.resolve(); await release.promise } })
  await assert.rejects(signIn.start('openai'), /already under way/)
  assert.deepEqual(opened, [AUTH_URL])
  assert.equal(signIn.state.status, 'signing-in')
  browser.approve()
  await refreshing.promise
  assert.deepEqual(signIn.state, { status: 'signing-in', provider: 'openai', chat: true, finishing: true, lines: ['Refreshing model access in this conversation…'] })
  await assert.rejects(signIn.start('openai'), /already under way/)
  signIn.cancel()
  release.resolve()
  await finished.promise
  assert.deepEqual(signIn.state, { status: 'signed-in', chatLogin: { provider: 'openai', failure, outcome: 'completed' } })
  await assert.rejects(signIn.start('openai', { failure, atFailure: true }), /already repaired/i)
  assert.deepEqual(pi.logins, ['openai'])
})

test('a late cancel cannot hide a provider write that already committed', async () => {
  const committed = latch()
  const completed = latch()
  const finished = latch()
  const pi = fakeModelAccess({ stored: ['openai'], flow: async () => { committed.resolve(); await completed.promise } })
  let refreshed = false
  const signIn = new SignIn({ access: async () => pi.access, keychain: false, log: () => {}, openUrl: () => {}, onChange: () => {
    if ('chatLogin' in signIn.state && signIn.state.chatLogin) finished.resolve()
  } })
  await signIn.start('openai', { refreshMain: async () => { refreshed = true } })
  await committed.promise
  signIn.cancel()
  completed.resolve()
  await finished.promise
  assert.equal(refreshed, true)
  assert.equal(signIn.state.status === 'signed-in' && signIn.state.chatLogin?.outcome, 'completed')
})

test('chat sign-in and callback answers are window-only and bypass integration hooks', async () => {
  let dispatches = 0
  const run = () => { dispatches++; return { ok: true } }
  const hooks: CommandHooks = { from: 'window', before: async () => { throw Error('sign-in reached an integration') }, after: () => { throw Error('sign-in result reached an integration') } }
  const handlers = { 'signin.recover': run, 'slash.run': run, 'signin.answer': run }
  for (const [name, args] of [
    ['signin.recover', { failure: 'f'.repeat(64) }],
    ['slash.run', { name: '/login', args: 'openai' }],
    ['signin.answer', { prompt: 'active', value: REDIRECT }],
  ] as const) {
    assert.equal((await runCommand(handlers, name, args)).ok, false)
    assert.equal((await runCommand(handlers, name, args, hooks)).ok, true)
  }
  assert.equal(dispatches, 3)
})

test('program credentials never reach command hooks, including failed operations', async () => {
  const calls: string[] = []
  const hooks: CommandHooks = {
    from: 'window', before: async () => { calls.push('before'); return null }, after: () => { calls.push('after') },
  }
  for (const [name, args] of [
    ['setup.sign-in-program', { name: 'gh' }],
    ['setup.sign-in-program-code', { name: 'claude', attempt: 'example', code: 'fixture' }],
    ['setup.sign-in-program-wait', { name: 'gh', attempt: 'example' }],
    ['setup.sign-in-program-cancel', { name: 'gh', attempt: 'example' }],
  ] as const) {
    const handlers = { [name]: () => ({ code: 'fixture' }) }
    assert.equal((await runCommand(handlers, name, args)).ok, false)
    assert.equal((await runCommand(handlers, name, args, hooks)).ok, true)
    assert.equal((await runCommand({}, name, args, hooks)).ok, false)
    assert.deepEqual(calls, [])
  }
})

test('a failed provider open can be retried without restarting the host', async t => {
  const pi = fakeModelAccess({ stored: ['openai'] })
  let opens = 0
  const failed = latch()
  const host = await hostFor(t, { access: async () => {
    if (++opens === 1) { failed.resolve(); throw Error('Transient') }
    return pi.access
  } })
  await failed.promise
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.run('models.list')
  await client.until(view => view.signIn?.status === 'signed-in', 'catalog recovered')
  assert.equal(opens, 2)
})

test('a committed login with a failed model refresh recovers with a read, not another login', async () => {
  const pi = fakeModelAccess()
  const list = pi.access.list
  const finished = latch()
  let offline = false
  pi.access.list = async () => { if (offline) throw Error('fixture-private-value'); return list() }
  const signIn = new SignIn({ access: async () => pi.access, keychain: false, log() {}, openUrl() {}, onChange() {
    if (offline && signIn.state.status === 'signed-out') finished.resolve()
  } })
  await signIn.refresh()
  offline = true
  await signIn.start('openai')
  await finished.promise
  assert.equal(signIn.state.status === 'signed-out' && signIn.state.problem?.code, 'catalog')
  assert.doesNotMatch(JSON.stringify(signIn.state), /fixture-private-value/)
  offline = false
  await signIn.refresh()
  assert.deepEqual(signIn.state, { status: 'signed-in' })
  assert.deepEqual(pi.logins, ['openai'])
})

test('Copilot accepts its explicit blank default, then opens a device URL only once', async t => {
  const answers: string[] = []
  const pi = await signInHost(t, {
    catalog: [{ id: 'github-copilot', name: 'Copilot', signIn: { label: 'Copilot', subscription: true }, models: [] }],
    flow: async (_, auth) => {
      answers.push(await auth.prompt({ type: 'text', message: 'GitHub Enterprise URL/domain (blank for github.com)' }))
      for (let i = 0; i < 2; i++) auth.notify({ type: 'device_code', userCode: 'fixture', verificationUri: 'https://github.com/login/device' })
    },
  })
  await pi.status('signed-out')
  await pi.client.run('signin.start', { provider: 'github-copilot' })
  const { prompt } = signingIn(await pi.client.until(view => view.signIn?.status === 'signing-in' && view.signIn.prompt, 'default prompt'))
  assert.ok(prompt?.allowEmpty)
  await pi.client.run('signin.answer', { prompt: prompt.id, value: '' })
  await pi.status('signed-out')
  assert.deepEqual(answers, [''])
  assert.deepEqual(pi.opened, ['https://github.com/login/device'])
})

test('turn messages never forward the raw provider failure to the window', () => {
  assert.deepEqual(turnEventOf({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '401 fixture-private-value' } }),
    { kind: 'message-end', role: 'assistant', stop: 'error' })
})

/** A flow that shows the page to approve on, then waits for the browser's answer or a pasted address, as Pi's ChatGPT sign-in does. */
function browserFlow() {
  let approve = () => {}
  const approved = new Promise<void>((resolve) => (approve = resolve))
  const pasted: string[] = []
  const flow = async (_provider: string, interaction: PiAuthInteraction) => {
    interaction.notify({ type: 'auth_url', url: AUTH_URL, instructions: 'Complete sign-in in your browser.' })
    const closePrompt = new AbortController()
    const manual = interaction.prompt({
      type: 'manual_code',
      message: 'Complete login in your browser, or paste the final redirect URL here:',
      placeholder: 'http://127.0.0.1:1455/auth/callback',
      signal: AbortSignal.any([closePrompt.signal, interaction.signal!]),
    })
    try {
      const answer = await Promise.race([approved.then(() => 'browser'), manual])
      if (answer !== 'browser') pasted.push(answer)
      interaction.notify({ type: 'progress', message: 'Exchanging authorization code for tokens...' })
    } catch (error) {
      if (interaction.signal?.aborted) throw Error('Login cancelled')
      throw error
    } finally {
      closePrompt.abort()
      manual.catch(() => {})
    }
  }
  return { flow, approve, pasted }
}

test('main /login works before the owner or model starts, and stale failure actions cannot sign in', async (t) => {
  const started = latch()
  const opened: string[] = []
  const pi = fakeModelAccess({ flow: async (_provider, { signal, notify }) => {
    notify({ type: 'auth_url', url: AUTH_URL })
    started.resolve()
    await new Promise<never>((_resolve, reject) => signal?.addEventListener('abort', () => reject(Error('cancelled')), { once: true }))
  } })
  const host = await hostFor(t, { live: true, access: async () => pi.access, openUrl: url => void opened.push(url) })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.until(view => view.signIn?.status === 'signed-out', 'no available model')
  assert.ok((await client.run<{ commands: SlashCommand[] }>('slash.list')).commands.some(command => command.name === '/login'))
  assert.equal((await client.command('signin.recover', { failure: 'f'.repeat(64) })).ok, false)
  assert.equal((await client.command('slash.run', { name: '/login', args: 'google' })).ok, false)
  assert.equal(pi.logins.length, 0)
  await client.run('slash.run', { name: '/login', args: 'openai' })
  await started.promise
  assert.equal(signingIn(client.view).chat, true)
  assert.deepEqual(opened, [AUTH_URL])
  assert.equal((await client.command('slash.run', { name: '/login', args: 'openai' })).ok, false)
  await client.run('signin.cancel')
  const state = (await client.until(view => view.signIn?.status === 'signed-out' && view.signIn.chatLogin?.outcome === 'cancelled', 'cancelled sign-in')).signIn
  assert.deepEqual(state, { status: 'signed-out', chatLogin: { provider: 'openai', outcome: 'cancelled' } })
  assert.deepEqual(pi.logins, ['openai'])
  assert.equal(pi.store.size, 0)
  assert.deepEqual(client.view.messages, [])
  assert.deepEqual(client.view.turns, [])
})

test('a chat login reports refresh failure without disclosing Pi errors or retrying', async () => {
  const finished = latch()
  const pi = fakeModelAccess({ stored: ['openai'] })
  const log: string[] = []
  const signIn = new SignIn({ access: async () => pi.access, keychain: false, log: line => void log.push(line), openUrl: () => {}, onChange: () => {
    if ('chatLogin' in signIn.state && signIn.state.chatLogin) finished.resolve()
  } })
  await signIn.start('openai', { refreshMain: async () => { throw Error('fixture-private-value') } })
  await finished.promise
  assert.equal(signIn.state.status, 'signed-in')
  assert.equal(signIn.state.chatLogin?.outcome, 'refresh-failed')
  assert.match(signIn.state.problem?.message ?? '', /No message was resent/)
  assert.doesNotMatch(JSON.stringify([signIn.state, log]), /fixture-private-value/)
  assert.deepEqual(pi.logins, ['openai'])
})

test('reports signed out when no model is available', async (t) => {
  const { client, status } = await signInHost(t)

  const view = await status('signed-out')
  assert.deepEqual(view.signIn, { status: 'signed-out' })
  assert.notEqual(view.hello?.signIn.status, 'signed-in', 'the first thing a UI hears is not that it is signed in')
  assert.equal(client.received.some((message) => message.type === 'state' && message.signIn?.status === 'signed-in'), false)
})

test('an existing credential opens signed in', async (t) => {
  const pi = await signInHost(t, { stored: ['openai'] })

  assert.deepEqual((await pi.status('signed-in')).signIn, { status: 'signed-in' })
  const seen = pi.client.received.flatMap((message) => (message.type === 'hello' || message.type === 'state' ? [message.signIn?.status] : []))
  assert.equal(seen.includes('signed-out') || seen.includes('signing-in'), false, 'the sign-in screen never has a reason to show')
  assert.deepEqual(pi.logins, [])
  assert.deepEqual(pi.opened, [])
})

test('a pasted redirect url resolves the manual prompt', async (t) => {
  const browser = browserFlow()
  const pi = await signInHost(t, { flow: browser.flow })
  await pi.status('signed-out')

  await pi.client.run('signin.start', { provider: 'openai' })
  const { prompt } = signingIn(await pi.client.until((view) => view.signIn?.status === 'signing-in' && view.signIn.prompt, 'the field for the address'))
  assert.equal(prompt?.message, 'Complete login in your browser, or paste the final redirect URL here:')
  assert.equal(prompt?.placeholder, 'http://127.0.0.1:1455/auth/callback')

  // An answer to a prompt that is not on screen goes nowhere.
  const stale = await pi.client.command('signin.answer', { prompt: 'not-this-one', value: REDIRECT })
  assert.equal(stale.ok, false)

  await pi.client.run('signin.answer', { prompt: prompt!.id, value: REDIRECT })
  assert.deepEqual((await pi.status('signed-in')).signIn, { status: 'signed-in' })
  assert.deepEqual(browser.pasted, [REDIRECT], 'Pi got the address exactly as it was pasted')
  assert.equal(pi.store.has('openai'), true)
})

test('cancel aborts and stores nothing', async (t) => {
  const browser = browserFlow()
  const pi = await signInHost(t, { flow: browser.flow })
  await pi.status('signed-out')

  await pi.client.run('signin.start', { provider: 'openai' })
  await pi.client.until((view) => view.signIn?.status === 'signing-in' && view.signIn.prompt, 'the sign-in to be waiting')
  await pi.client.run('signin.cancel')

  // Back where it started, with no complaint: backing out is not a failure.
  assert.deepEqual((await pi.status('signed-out')).signIn, { status: 'signed-out' })
  assert.equal(pi.store.size, 0)
  browser.approve()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(pi.store.size, 0, 'an approval that comes after the cancel changes nothing')
  assert.equal(pi.client.view.signIn?.status, 'signed-out')

  // Cancelling when nothing is under way is fine too.
  assert.deepEqual(await pi.client.run('signin.cancel'), { ok: true })
})

test('no credential field reaches the socket or the log', async (t) => {
  const browser = browserFlow()
  // A failing provider may quote what it was given.
  let attempt = 0
  const pi = await signInHost(t, {
    flow: async (provider, interaction) => {
      attempt += 1
      if (attempt === 1) throw Error(`Token exchange failed for ${REDIRECT} with access_token=${FAKE_SECRETS.access}`)
      return browser.flow(provider, interaction)
    },
  })
  await pi.status('signed-out')

  await pi.client.run('signin.start', { provider: 'openai' })
  await pi.client.until((view) => view.signIn?.status === 'signed-out' && view.signIn.problem, 'the failure to show')
  await pi.client.run('signin.start', { provider: 'openai' })
  const { prompt } = signingIn(await pi.client.until((view) => view.signIn?.status === 'signing-in' && view.signIn.prompt, 'the field for the address'))
  await pi.client.run('signin.answer', { prompt: prompt!.id, value: REDIRECT })
  await pi.status('signed-in')
  await pi.client.live()
  await pi.client.run('conversation.send', { text: 'Hello' })
  await pi.client.until((view) => view.snapshot.busy === false && view.messages.length === 2, 'a reply')
  await pi.client.run('models.key-help', { provider: 'anthropic' })
  await pi.client.run('signin.out', { provider: 'openai' })
  await pi.status('signed-out')

  const wire = pi.client.received.map((message) => JSON.stringify(message)).join('\n')
  // The main startup's target (owner.startup.target) names that startup by home, epoch, token and session, and the window
  // sends it back with startup.force so a force reaches only the startup it saw. Its token is a nonce the host draws for
  // each startup, not a credential: it travels only on the socket, which opens only with the host's own token, and it
  // lets that socket do nothing it could not do already. The field rule reads the wire without it.
  const isStartupTarget = (value: unknown): value is { token: string } =>
    typeof value === 'object' && value !== null && 'epoch' in value && 'sessionId' in value && 'token' in value
  const withoutStartupToken = (key: string, value: unknown) => {
    if (key !== 'target' || !isStartupTarget(value)) return value
    return { ...value, token: undefined }
  }
  const wireFields = pi.client.received.map((message) => JSON.stringify(message, withoutStartupToken)).join('\n')
  const logged = pi.log.join('\n')
  assert.ok(wire.length > 1000 && pi.client.received.some((message) => message.type === 'state' && message.signIn))
  for (const [where, text, fields] of [['a message to the UI', wire, wireFields], ['the log', logged, logged]] as const) {
    for (const secret of [...Object.values(FAKE_SECRETS), 'SECRET-AUTH-CODE']) assert.equal(text.includes(secret), false, `${secret} is in ${where}`)
    // A credential field holds its value as a string. The models slice names the API-key route as an object, which holds none.
    assert.doesNotMatch(fields, /"(access|refresh|key|apiKey|api_key|access_token|refresh_token|id_token|credential|secret|token)"\s*:\s*"/i, `a credential field is in ${where}`)
  }
  // The sign-in still said enough to be followed.
  assert.match(logged, /openai/)
})

test('what a provider says is shown without anything that looks like a credential', () => {
  const shown = [
    `Token exchange failed for ${REDIRECT} with access_token=${FAKE_SECRETS.access}`,
    `{"refresh_token": "${FAKE_SECRETS.refresh}", "error": "invalid_grant"}`,
    `Authorization: Bearer ${FAKE_SECRETS.access} was rejected (status code 401)`,
    `OPENAI_API_KEY=${FAKE_SECRETS.apiKey} is not valid`,
  ].map(withoutSecrets)

  for (const secret of [...Object.values(FAKE_SECRETS), 'SECRET-AUTH-CODE']) assert.equal(shown.join('\n').includes(secret), false, secret)
  // What helps the user understand the failure stays.
  assert.match(shown[0]!, /Token exchange failed for http:\/\/127\.0\.0\.1:1455\/auth\/callback\?code=\[hidden\]&state=public-state/)
  assert.match(shown[1]!, /invalid_grant/)
  assert.match(shown[2]!, /status code 401/)
  assert.equal(withoutSecrets('Exchanging authorization code for tokens...'), 'Exchanging authorization code for tokens...')
})
