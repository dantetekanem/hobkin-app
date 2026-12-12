import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { resolveVoiceModelPath, shortVoiceModelName, VOICE_MODEL_DEFAULT, type VoiceConfigChange } from '#shared/protocol/voice.ts'
import { GeminiKeyStore, isAuthOrTokenError, MissingGeminiKeyError, redactSecret } from '../src/voice/credentials.ts'
import { GEMINI_LIVE_WS_BASE, GeminiLiveClient, type GeminiLiveCallbacks, type GeminiLiveOptions, type GeminiLiveSocketLike } from '../src/voice/gemini-live.ts'
import { VoiceSettingsFile } from '../src/voice/settings.ts'

const wsUrl = 'wss://voice-proxy.example.test/ws'
const modelPrefix = 'projects/example-project/locations/us-central1/publishers/google/models/'
const model = `${modelPrefix}gemini-live-example`

test('private voice proxy config survives normal settings edits without crossing the RPC boundary', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'voice-settings-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const settings = new VoiceSettingsFile(root)
  const proxy = { wsUrl, model, tokenEnv: 'EXAMPLE_TOKEN', tokenCommand: ['example-cli', 'token'], headers: { 'X-Example': 'private-value' } }
  writeFileSync(settings.path, JSON.stringify({ proxy }), { mode: 0o600 })
  const keys = new GeminiKeyStore({
    readStoredProxy: () => settings.readRaw().proxy ?? null,
    fileExists: () => false,
    env: { HOBKIN_VOICE_PROXY_URL: 'ws://localhost:8080', HOBKIN_VOICE_PROXY_MODEL: 'other', EXAMPLE_TOKEN: 'example-secret' },
  })
  const view = settings.save({ enabled: true, proxy: { tokenCommand: ['ignored'] } } as VoiceConfigChange, () => keys.detectSource())
  assert.equal(view.detectedSource, 'proxy')
  for (const field of ['proxy', 'headers', 'wsUrl', 'tokenEnv', 'tokenCommand', 'model']) assert.ok(!(field in view))
  for (const value of ['example-secret', 'EXAMPLE_TOKEN', 'example-cli', wsUrl, model, 'private-value']) assert.ok(!JSON.stringify(view).includes(value))
  assert.equal(statSync(settings.path).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(settings.path, 'utf8')).proxy, proxy)
  assert.deepEqual(await keys.resolve(), { wsUrl, model, headers: proxy.headers, source: 'proxy', authMode: 'bearer', apiKey: 'example-secret' })
})

test('higher priority personal credentials added after a proxy was cached always win', async () => {
  const env: Record<string, string> = { HOBKIN_VOICE_PROXY_URL: wsUrl, HOBKIN_VOICE_PROXY_TOKEN: 'proxy-token' }
  let rc = ''
  let key: string | null = null
  let ref: string | null = null
  const calls: string[] = []
  const keys = new GeminiKeyStore({
    env, fileExists: () => true, readText: async () => rc, readTextSync: () => rc,
    readStoredKey: () => key, readStoredOpRef: () => ref,
    runOp: async (_bin, args) => { calls.push(args[1]!); return `fixture-${args[1]}` },
  })
  const check = async (source: string, apiKey: string) => {
    const n = calls.length
    assert.equal(keys.detectSource(), source)
    assert.equal(calls.length, n, 'source detection never invokes op')
    const resolved = await keys.resolve()
    assert.equal(resolved.source, source)
    assert.equal(resolved.apiKey, apiKey)
  }
  await check('proxy', 'proxy-token')
  env.HOBKIN_GEMINI_OP_REF = 'op://example/fallback/key'
  await check('1password', `fixture-${env.HOBKIN_GEMINI_OP_REF}`)
  rc = 'export GOOGLE_API_KEY=op://example/rc/key'
  await check('1password', 'fixture-op://example/rc/key')
  rc = 'export GOOGLE_API_KEY=rc-key'
  await check('zshrc', 'rc-key')
  env.GEMINI_API_KEY = 'op://example/env/key'
  await check('1password', 'fixture-op://example/env/key')
  env.GEMINI_API_KEY = 'env-key'
  await check('env', 'env-key')
  key = 'saved-key'
  await check('settings', 'saved-key')
  ref = 'op://example/saved/key'
  await check('1password', `fixture-${ref}`)
  assert.equal((await keys.resolve('op://example/explicit/key')).apiKey, 'fixture-op://example/explicit/key')
})

test('env tokens allow instant startup; forced refresh bypasses both cached and stale env tokens', async () => {
  const cmd = ['example-cli', 'get token', '--scope', 'local']
  const env: Record<string, string> = { HOBKIN_VOICE_PROXY_URL: wsUrl, HOBKIN_VOICE_PROXY_TOKEN_ENV: 'LOCAL_TOKEN', HOBKIN_VOICE_PROXY_MODEL: model,
    LOCAL_TOKEN: 'startup-token', HOBKIN_VOICE_PROXY_TOKEN_CMD: JSON.stringify(cmd) }
  const calls: string[][] = []
  const keys = new GeminiKeyStore({ env, fileExists: () => false,
    runTokenCommand: async (bin, args, timeout) => { assert.equal(timeout, 15_000); calls.push([bin, ...args]); return `fresh-${calls.length}\n` },
  })
  assert.equal(keys.detectSource(), 'proxy')
  assert.equal((await keys.resolve()).apiKey, 'startup-token')
  assert.equal(calls.length, 0)
  assert.equal((await keys.resolve(undefined, { forceRefresh: true })).apiKey, 'fresh-1')
  assert.deepEqual(calls, [cmd])
  assert.equal((await keys.resolve()).apiKey, 'fresh-1')
  delete env.LOCAL_TOKEN
  // A token for the default environment endpoint must not override the selected token source.
  env.HOBKIN_VOICE_PROXY_TOKEN = 'another-endpoint-token'
  env.HOBKIN_VOICE_PROXY_TOKEN_CMD = 'example-cli get-token'
  assert.equal((await keys.resolve()).apiKey, 'fresh-2')
  assert.deepEqual(calls[1], ['example-cli', 'get-token'])
  keys.clearProxyCache()
  assert.equal((await keys.resolve()).apiKey, 'fresh-3')
  keys.clear()
  assert.equal((await keys.resolve()).apiKey, 'fresh-4')
  delete env.HOBKIN_VOICE_PROXY_TOKEN_CMD
  await assert.rejects(keys.resolve(), MissingGeminiKeyError)
  env.LOCAL_TOKEN = 'rotated-token'
  assert.equal((await keys.resolve(undefined, { forceRefresh: true })).apiKey, 'rotated-token')
})

test('the default token runner passes argv literally, and no invalid/incomplete proxy is active', async () => {
  const literal = 'token-with-$HOME'
  const env: Record<string, string> = { HOBKIN_VOICE_PROXY_URL: wsUrl, HOBKIN_VOICE_PROXY_TOKEN_CMD: JSON.stringify([process.execPath, '-e', 'console.log(process.argv.at(-1))', literal]) }
  const keys = new GeminiKeyStore({ env, fileExists: () => false })
  assert.equal((await keys.resolve()).apiKey, literal)
  env.HOBKIN_VOICE_PROXY_TOKEN_CMD = '[bad JSON'
  assert.equal(keys.detectSource(), null)
  delete env.HOBKIN_VOICE_PROXY_TOKEN_CMD
  assert.equal(keys.detectSource(), null)
  env.HOBKIN_VOICE_PROXY_URL = 'https://voice-proxy.example.test/ws'
  env.HOBKIN_VOICE_PROXY_TOKEN = 'env-token'
  assert.equal(keys.detectSource(), null)
  await assert.rejects(keys.resolve(), MissingGeminiKeyError)
})

const fixtures = ['example-secret', 'AIza1234567890abcdefghijklmno', 'AQ.1234567890abcdefghijklmno',
  'ya29.example-token', 'ghp_exampleToken', 'sk-0123456789abcdef012345', 'xoxb-example-token', 'eyJabcdefghijkl.eyJabcdefghijklm.abcdefghijklm']
test('diagnostics scrub keys, header lines, common token formats and explicit secrets', () => {
  const text = `${fixtures.join(' ')} ?key=query-token&keep=1\nbEaReR bearer-token_abc==\nAuThOrIzAtIoN: Other arbitrary-header-value\nnext`
  const clean = redactSecret(text, fixtures[0])
  for (const value of [...fixtures, 'query-token', 'bearer-token', 'arbitrary-header-value']) assert.ok(!clean.includes(value))
  assert.ok(clean.includes('?key=[redacted]&keep=1'))
  assert.ok(clean.includes('Bearer [redacted]\nAuthorization: [redacted]\nnext'))
  for (const code of [401, 403, 1008]) assert.ok(isAuthOrTokenError(code, ''))
  for (const error of ['Unexpected server response: 401', 'PERMISSION_DENIED', 'token expired', 'invalid_token', 'expired access token', 'AUTH_ERROR', 'UNAUTHENTICATED']) assert.ok(isAuthOrTokenError(0, error))
  assert.equal(isAuthOrTokenError(1006, 'socket reset'), false)
})

class FakeSocket extends EventEmitter implements GeminiLiveSocketLike {
  readyState = 1
  messages: string[] = []
  pings = 0
  send(data: string): void { this.messages.push(data) }
  ping(): void { this.pings++ }
  close(): void { this.readyState = 3 }
  receive(data: unknown): void { this.emit('message', Buffer.from(JSON.stringify(data))) }
}
const noop = () => {}
const callbacks: GeminiLiveCallbacks = {
  onSetupComplete: noop, onAudio: noop, onInputTranscript: noop, onOutputTranscript: noop, onInterrupted: noop,
  onTurnComplete: noop, onToolCalls: noop, onToolCallCancelled: noop, onError: noop, onClose: noop,
}
function create(options: Partial<GeminiLiveOptions> = {}) {
  const socket = new FakeSocket()
  let handshake: { url: string; headers?: Record<string, string> } | undefined
  const client = new GeminiLiveClient({ voice: 'tars', systemInstruction: '', tools: [], model: 'short-example', apiKey: 'test/key+123', callbacks,
    createSocket: (url, opts) => { handshake = { url, headers: opts?.headers }; return socket }, ...options })
  socket.emit('open')
  return { client, socket, handshake: handshake!, setup: JSON.parse(socket.messages[0]!).setup }
}

test('Live bearer handshake preserves the cloud resource and dispatches resumption/goAway updates', () => {
  const updates: unknown[] = []
  const { client, handshake, setup, socket } = create({ wsUrl, model, apiKey: 'bearer-key', headers: { 'X-Example': 'local', authorization: 'ignored' },
    authMode: 'bearer', resumptionHandle: 'previous', callbacks: { ...callbacks,
      onSessionResumptionUpdate: (update) => updates.push(update), onGoAway: (left) => updates.push(left) } })
  assert.deepEqual(handshake, { url: wsUrl, headers: { 'X-Example': 'local', Authorization: 'Bearer bearer-key' } })
  assert.equal(setup.model, model)
  assert.deepEqual(setup.contextWindowCompression, { slidingWindow: {} })
  assert.deepEqual(setup.sessionResumption, { handle: 'previous' })
  assert.ok(!('proactivity' in setup))
  socket.receive({ sessionResumptionUpdate: { newHandle: 'next', resumable: true } })
  socket.receive({ sessionResumptionUpdate: { resumable: false }, goAway: { timeLeft: '9s' } })
  assert.deepEqual(updates, [{ handle: 'next', resumable: true }, { resumable: false }, '9s'])
  client.close()
})

test('query auth enables proactive audio on supported models and skips it when unsupported or disabled', () => {
  const current = create({ model: VOICE_MODEL_DEFAULT })
  assert.equal(current.handshake.url, `${GEMINI_LIVE_WS_BASE}?key=test%2Fkey%2B123`)
  assert.equal(current.setup.model, `models/${VOICE_MODEL_DEFAULT}`)
  assert.deepEqual(current.setup.sessionResumption, {})
  assert.deepEqual(current.setup.proactivity, { proactiveAudio: true })
  assert.equal(current.setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 800)
  assert.equal(current.setup.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity, 'START_SENSITIVITY_HIGH')
  assert.equal(current.setup.realtimeInputConfig.automaticActivityDetection.endOfSpeechSensitivity, 'END_SENSITIVITY_LOW')
  current.socket.receive({ setupComplete: {} })
  current.client.sendTurnCancel()
  assert.deepEqual(JSON.parse(current.socket.messages.at(-1)!), { clientContent: { turnComplete: false } })
  current.client.close()
  const unsupported = create({ model: 'gemini-3.1-flash-live-preview' })
  assert.ok(!('proactivity' in unsupported.setup))
  unsupported.client.close()
  const disabled = create({ model: 'models/example', enableContextCompression: false, enableSessionResumption: false, proactiveAudio: false })
  assert.equal(disabled.setup.model, 'models/example')
  assert.ok(!('contextWindowCompression' in disabled.setup))
  assert.ok(!('sessionResumption' in disabled.setup))
  assert.ok(!('proactivity' in disabled.setup))
  disabled.client.close()
})

test('keepalive starts after setup, pings every 25 seconds, detects dead sockets without pong, and stops on local close, remote close, or error', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  try {
    for (const stop of ['local', 'remote', 'error']) {
      const { client, socket } = create()
      t.mock.timers.tick(25_000)
      assert.equal(socket.pings, 0)
      socket.receive({ setupComplete: {} })
      t.mock.timers.tick(24_999)
      assert.equal(socket.pings, 0)
      t.mock.timers.tick(1)
      assert.equal(socket.pings, 1)
      if (stop === 'local') client.close()
      if (stop === 'remote') socket.emit('close', 1001, Buffer.from('closed'))
      if (stop === 'error') socket.emit('error', new Error('disconnected'))
      t.mock.timers.tick(25_000)
      assert.equal(socket.pings, 1)
      client.close()
    }
    // A healthy socket answering pong keeps pinging; a dead socket missing pong fails on the next interval.
    const errors: string[] = []
    const { client, socket } = create({ callbacks: { ...callbacks, onError: (msg) => errors.push(msg) } })
    socket.receive({ setupComplete: {} })
    t.mock.timers.tick(25_000)
    assert.equal(socket.pings, 1)
    socket.emit('pong')
    t.mock.timers.tick(25_000)
    assert.equal(socket.pings, 2)
    assert.equal(errors.length, 0)
    // No pong before the next tick -> detected as timed out.
    t.mock.timers.tick(25_000)
    assert.equal(errors.length, 1)
    assert.match(errors[0]!, /keepalive/i)
    client.close()
  } finally { t.mock.timers.reset() }
})

test('Live redacts active keys, JWTs, Bearer and Authorization diagnostics on every provider error/close callback', () => {
  const errors: string[] = []
  const raw = `${fixtures.join(' ')} Bearer example-bearer-token\nAuthorization: Other header-token`
  const { socket } = create({ apiKey: fixtures[0], callbacks: { ...callbacks, onError: (msg) => errors.push(msg), onClose: (_code, msg) => errors.push(msg) } })
  socket.emit('error', new Error(raw))
  socket.receive({ error: { message: raw } })
  socket.emit('close', 1008, Buffer.from(raw))
  assert.deepEqual(errors, Array(3).fill(redactSecret(raw, fixtures[0])))
  for (const marker of [...fixtures, 'header-token', 'example-bearer-token']) assert.ok(!errors.join().includes(marker))
})

test('short model names preserve the configured cloud prefix without changing explicit full paths', () => {
  assert.equal(shortVoiceModelName(model), 'gemini-live-example')
  assert.equal(shortVoiceModelName('models/test-model'), 'test-model')
  assert.equal(resolveVoiceModelPath(VOICE_MODEL_DEFAULT, model), model)
  assert.equal(resolveVoiceModelPath('models/test-model', model), `${modelPrefix}test-model`)
  assert.equal(resolveVoiceModelPath('another', model), `${modelPrefix}another`)
  assert.equal(resolveVoiceModelPath(model, 'projects/another/models/default'), model)
  assert.equal(resolveVoiceModelPath('test-model'), 'test-model')
})
