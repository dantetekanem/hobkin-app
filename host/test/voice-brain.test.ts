import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { WebSocket } from 'ws'
import type { VoiceActiveContext, VoiceClientEvent, VoiceHostEvent } from '#shared/protocol/voice.ts'
import type { RuntimeIntegrations } from '../src/integration-host.ts'
import { loadPiCodingAgent, type PiModel, type PiModelRuntime } from '../src/pi.ts'
import { createScriptedSessionFactory } from '../src/scripted.ts'
import {
  buildVoiceBrainSystemPrompt,
  buildVoiceBrainTurnPrompt,
  createHostVoiceBrainFactory,
  createPersistentVoiceBrainSession,
  geminiDeclToPiSchema,
  resolveVoiceBrainModel,
  type PiBrainAgentSession,
  type VoiceBrainSession,
  type VoiceBrainTurnInput,
} from '../src/voice/brain.ts'
import { VoiceBridge } from '../src/voice/bridge.ts'
import { GeminiKeyStore, type ResolvedGeminiKey } from '../src/voice/credentials.ts'
import { GeminiLiveClient, type GeminiLiveOptions } from '../src/voice/gemini-live.ts'
import { VOICE_TOOL_DECLARATIONS, type VoiceHostSeat } from '../src/voice/tools.ts'

class MockKeys extends GeminiKeyStore {
  override async resolve(): Promise<ResolvedGeminiKey> {
    return { source: 'env', apiKey: 'fixture-voice-key-1234567890' }
  }
}

class MockSocket extends EventEmitter {
  readyState = 1
  sent: string[] = []
  send(data: string) { this.sent.push(data) }
  close(code = 1000, reason = '') { this.readyState = 3; this.emit('close', code, Buffer.from(reason)) }
  frame(obj: unknown) { this.emit('message', JSON.stringify(obj)) }
  setup() { this.emit('open'); this.frame({ setupComplete: {} }) }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function baseSeat(overrides: Partial<VoiceHostSeat> = {}): VoiceHostSeat {
  return {
    home: tmpdir(),
    dataRoot: () => '/tmp/absent-voice-brain-fixture',
    listHobkins: async () => [{ id: '6020a530', title: 'Fix Voice Mode', state: 'waiting', cwd: '/Users/test/app', turns: 1 }],
    listRuns: () => [],
    readHobkin: async (id) => ({
      hobkin: { id, title: 'Fix Voice Mode', state: 'waiting', cwd: '/Users/test/app', turns: 1 },
      turns: [{ n: 1, status: 'completed', prompt: 'Start', answer: 'Ready.' }],
    }),
    startHobkin: async ({ title }) => ({ id: 'abcd1234', title: title ?? 'New agent' }),
    sayHobkin: async () => ({ started: true, queued: false }),
    stopRun: async () => {},
    endHobkin: async () => {},
    sayRun: async () => {},
    openScreen: () => {},
    ...overrides,
  }
}

test('resolveVoiceBrainModel picks main/high/mid tiers by thinking level, preserves fast-tier xhigh on fallback, and skips launcher configs', () => {
  const root = mkdtempSync(join(tmpdir(), 'voice-brain-cfg-'))
  try {
    writeFileSync(
      join(root, 'config.json'),
      JSON.stringify({
        main: { model: 'openai-codex/gpt-6.2-astra', effort: 'medium' },
        background: { harness: 'pi', model: 'openai-codex/gpt-6.2-sol', effort: 'medium' },
        tiers: {
          fast: { model: 'openai-codex/gpt-6-luna', effort: 'xhigh' },
          mid: { model: 'openai-codex/gpt-6.2-sol', effort: 'medium' },
          high: { model: 'openai-codex/gpt-6.2-astra', effort: 'xhigh' },
        },
      }),
    )

    assert.deepEqual(resolveVoiceBrainModel(root, 'low', ['low', 'medium', 'high', 'xhigh']), {
      tier: 'mid',
      model: 'openai-codex/gpt-6.2-sol',
      effort: 'low',
    })
    assert.deepEqual(resolveVoiceBrainModel(root, 'medium', ['low', 'medium', 'high', 'xhigh']), {
      tier: 'main',
      model: 'openai-codex/gpt-6.2-astra',
      effort: 'medium',
    })
    assert.deepEqual(resolveVoiceBrainModel(root, 'high', ['low', 'medium', 'high', 'xhigh']), {
      tier: 'high',
      model: 'openai-codex/gpt-6.2-astra',
      effort: 'xhigh',
    })
    // Clamp gracefully when a model does not support xhigh.
    assert.deepEqual(resolveVoiceBrainModel(root, 'high', ['low', 'medium']), {
      tier: 'high',
      model: 'openai-codex/gpt-6.2-astra',
      effort: 'medium',
    })

    // When only fast tier is configured, never downgrade its configured xhigh effort on medium/high thinking.
    writeFileSync(
      join(root, 'config.json'),
      JSON.stringify({ tiers: { fast: { model: 'openai-codex/gpt-6-luna', effort: 'xhigh' } } }),
    )
    assert.deepEqual(resolveVoiceBrainModel(root, 'low', ['low', 'medium', 'high', 'xhigh']), {
      tier: 'fast',
      model: 'openai-codex/gpt-6-luna',
      effort: 'low',
    })
    assert.deepEqual(resolveVoiceBrainModel(root, 'medium', ['low', 'medium', 'high', 'xhigh']), {
      tier: 'fast',
      model: 'openai-codex/gpt-6-luna',
      effort: 'xhigh',
    })
    assert.deepEqual(resolveVoiceBrainModel(root, 'high', ['low', 'medium', 'high', 'xhigh']), {
      tier: 'fast',
      model: 'openai-codex/gpt-6-luna',
      effort: 'xhigh',
    })

    // Falls back cleanly to main when only main is configured, promoting high thinking to high effort.
    writeFileSync(join(root, 'config.json'), JSON.stringify({ main: { model: 'openai-codex/gpt-6.2-astra', effort: 'medium' } }))
    assert.deepEqual(resolveVoiceBrainModel(root, 'medium', ['low', 'medium', 'high', 'xhigh']), {
      tier: 'main',
      model: 'openai-codex/gpt-6.2-astra',
      effort: 'medium',
    })
    assert.deepEqual(resolveVoiceBrainModel(root, 'high', ['low', 'medium', 'high', 'xhigh']), {
      tier: 'main',
      model: 'openai-codex/gpt-6.2-astra',
      effort: 'high',
    })

    // Returns null when an external launcher manages Pi.
    writeFileSync(
      join(root, 'config.json'),
      JSON.stringify({ launcher: { command: ['pi'] }, tiers: { high: { model: 'openai-codex/gpt-6.2-astra', effort: 'xhigh' } } }),
    )
    assert.equal(resolveVoiceBrainModel(root, 'medium'), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('buildVoiceBrainSystemPrompt loads Hobkin & Pi AGENTS.md directions and buildVoiceBrainTurnPrompt preserves verbatim speech', () => {
  const root = mkdtempSync(join(tmpdir(), 'voice-brain-prompt-'))
  const agentDir = join(root, 'pi-agent')
  mkdirSync(agentDir, { recursive: true })
  try {
    writeFileSync(join(root, 'AGENTS.md'), 'Standing rule: always verify before shipping.')
    writeFileSync(join(agentDir, 'AGENTS.md'), 'Global rule: keep responses concise and evidence-backed.')

    const sys = buildVoiceBrainSystemPrompt({
      dataRoot: root,
      agentDir,
      nativeBrowser: true,
      integrationToolNames: ['gmail_search', 'calendar_list'],
      brain: { now: 'Fri, Jan 2, 2027, 09:00 AM EST' },
      context: { screen: 'agent', openAgent: 'hobkin:6020a530', openAgentTitle: 'Fix Voice Mode' },
    })
    assert.match(sys, /Standing rule: always verify before shipping/)
    assert.match(sys, /Global rule: keep responses concise and evidence-backed/)
    assert.match(sys, /gmail_search, calendar_list/)
    assert.match(sys, /Fix Voice Mode/)
    assert.match(sys, /NEVER compress a rich multi-sentence user request/)
    assert.match(sys, /read_agent/)
    assert.match(sys, /Brief:/i)

    // Volatile timestamp & active screen context MUST trail static instructions and AGENTS.md for prompt caching.
    const staticAgentsIdx = sys.indexOf('Standing rule: always verify before shipping.')
    const piRulesIdx = sys.indexOf('Global rule: keep responses concise and evidence-backed.')
    const timeIdx = sys.indexOf('Current local time: Fri, Jan 2, 2027, 09:00 AM EST.')
    const screenIdx = sys.indexOf('Screen: agent')
    assert.ok(staticAgentsIdx > 0 && piRulesIdx > staticAgentsIdx)
    assert.ok(timeIdx > piRulesIdx, 'Current local time must come after AGENTS.md and piDirections')
    assert.ok(screenIdx > timeIdx, 'Screen context must come at the end of the system prompt')

    const sysLater = buildVoiceBrainSystemPrompt({
      dataRoot: root,
      agentDir,
      nativeBrowser: true,
      integrationToolNames: ['gmail_search', 'calendar_list'],
      brain: { now: 'Fri, Jan 2, 2027, 10:15 AM EST' },
      context: { screen: 'home', openAgent: null },
    })
    assert.equal(sys.slice(0, timeIdx), sysLater.slice(0, timeIdx), 'static prefix before volatile tail must be byte-identical across sessions')

    const turn = buildVoiceBrainTurnPrompt({
      request: 'Send issue to agent',
      verbatimTurns: [
        { role: 'user', text: 'First paragraph explaining the watchdog disconnects after six seconds.' },
        { role: 'user', text: 'Second paragraph explaining voice mode needs full context and intelligence.' },
      ],
      context: { screen: 'agent', openAgent: 'hobkin:6020a530', openAgentTitle: 'Fix Voice Mode' },
      agentUpdates: ['Agent "Fix Voice Mode" finished its turn.'],
      signal: new AbortController().signal,
    })
    assert.match(turn, /First paragraph explaining the watchdog disconnects after six seconds/)
    assert.match(turn, /Second paragraph explaining voice mode needs full context and intelligence/)
    assert.match(turn, /RECENT AGENT UPDATES/)
    assert.match(turn, /Send issue to agent/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('createPersistentVoiceBrainSession serializes turns, supersedes stale in-flight turns, scrubs secrets, and surfaces errors', async () => {
  const prompts: string[] = []
  let aborts = 0
  let disposed = 0
  let releaseFirst!: () => void

  const fakeSession: PiBrainAgentSession = {
    messages: [],
    async prompt(text: string) {
      prompts.push(text)
      if (prompts.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
        fakeSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Stale reply' }] })
        return
      }
      if (prompts.length === 2) {
        fakeSession.messages.push({
          role: 'assistant',
          content: [{ type: 'text', text: 'Done — sent the full context. Token: sk-secretvalue1234567890' }],
        })
        return
      }
      fakeSession.messages.push({ role: 'assistant', stopReason: 'error', errorMessage: 'Rate limited' })
    },
    async abort() {
      aborts += 1
      releaseFirst?.()
    },
    dispose() {
      disposed += 1
    },
  }

  const brain = createPersistentVoiceBrainSession({
    session: fakeSession,
    model: 'openai-codex/gpt-6-luna',
    effort: 'medium',
  })

  // Start first slow turn, then supersede immediately with a second turn.
  const first = brain.ask({
    request: 'First request',
    verbatimTurns: [{ role: 'user', text: 'First request' }],
    signal: new AbortController().signal,
  })
  await tick()
  const second = brain.ask({
    request: 'Updated request',
    verbatimTurns: [{ role: 'user', text: 'Actually do the updated request with details' }],
    signal: new AbortController().signal,
  })

  await assert.rejects(first, /Superseded|cancelled/i)
  const result = await second
  assert.equal(aborts, 1)
  assert.match(result.answer, /Done — sent the full context/)
  assert.doesNotMatch(result.answer, /sk-secretvalue1234567890/)

  // Error stopReason throws instead of returning prior turn's text.
  await assert.rejects(
    brain.ask({ request: 'Third', verbatimTurns: [], signal: new AbortController().signal }),
    /Rate limited/,
  )

  brain.dispose()
  assert.equal(disposed, 1)
})

test('a question that replaces another is answered by a real Pi session, however slowly that stops', async (t) => {
  const agentDir = mkdtempSync(join(tmpdir(), 'hobkin-voice-replaced-'))
  t.after(() => rmSync(agentDir, { recursive: true, force: true }))
  let began!: () => void
  const working = new Promise<void>((resolve) => { began = resolve })
  const [pi, createSession] = await Promise.all([
    loadPiCodingAgent(),
    createScriptedSessionFactory(agentDir, ({ index }) => {
      if (index > 0) return { text: 'Two are working, and you started both.' }
      began()
      return { text: 'Looking', hold: true }
    }),
  ])
  const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } })
  const { session } = await createSession({ cwd: agentDir, tools: [], settingsManager })
  const brain = createPersistentVoiceBrainSession({ session: session as PiBrainAgentSession, model: 'scripted', effort: 'low' })
  t.after(() => brain.dispose())
  const ask = (request: string, signal = new AbortController().signal) =>
    brain.ask({ request, verbatimTurns: [{ role: 'user', text: request }], signal })

  const stop = new AbortController()
  const first = assert.rejects(ask('What are my agents doing?', stop.signal))
  await working
  stop.abort()
  const second = ask('What are my agents doing, and who started them?')
  await first
  assert.match((await second).answer, /you started both/)
})

test('the voice channel forwards every word the user said to Hobkin, acknowledges at once, shows its tools and reads its reply word for word', async (t) => {
  const ui = new MockSocket()
  const upstream: MockSocket[] = []
  const liveConfigs: GeminiLiveOptions[] = []
  const asked: VoiceBrainTurnInput[] = []
  let disposed = 0

  const fakeBrain: VoiceBrainSession = {
    model: 'openai-codex/gpt-6-luna',
    effort: 'medium',
    async ask(input) {
      asked.push(input)
      input.onToolActivity?.({ id: 't1', name: 'message_agent', status: 'running', summary: 'Messaging agent…' })
      input.onEmitEvent?.({ type: 'navigate', agentId: 'hobkin:6020a530' })
      input.onToolActivity?.({ id: 't1', name: 'message_agent', status: 'done', summary: 'Messaged agent 6020a530' })
      return {
        answer: 'Sent the full audio and intelligence breakdown to your Max agent.',
        model: 'openai-codex/gpt-6-luna',
        effort: 'medium',
        durationMs: 12,
        toolCalls: 1,
      }
    },
    dispose() {
      disposed += 1
    },
  }

  const bridge = new VoiceBridge({
    seat: baseSeat(),
    keys: new MockKeys(),
    brainFlushMs: 10,
    updateFlushMs: 10,
    createBrain: async () => fakeBrain,
    createLiveClient: (opts) => {
      const sock = new MockSocket()
      upstream.push(sock)
      liveConfigs.push(opts)
      return new GeminiLiveClient({ ...opts, createSocket: () => sock })
    },
  })
  t.after(() => bridge.close())

  bridge.handleConnection(ui as unknown as WebSocket)
  const control = (msg: VoiceClientEvent) => ui.emit('message', JSON.stringify(msg), false)
  control({ type: 'start', context: { screen: 'agent', openAgent: 'hobkin:6020a530', openAgentTitle: 'Fix Voice Mode' } })
  await tick()

  const provider = upstream[0]!
  provider.setup()

  // Gemini Live gets only the channel tools, whatever Hobkin itself can do.
  const setup = JSON.parse(provider.sent[0]!).setup
  const toolNames = setup.tools[0].functionDeclarations.map((d: { name: string }) => d.name)
  assert.deepEqual(toolNames, ['think', 'go_to', 'review_step', 'review_rebuild', 'mark_all_reports_read', 'end_voice'])

  // User speaks two detailed paragraphs across multiple ASR chunks; Gemini passes a tiny 5-word summary to `think`.
  const cb = liveConfigs[0]!.callbacks
  cb.onInputTranscript('The audio keeps disconnecting after six seconds while I am talking. ')
  cb.onInputTranscript('Also stop letting Gemini Live make decisions—route everything through Luna with full context.')
  cb.onToolCalls([{ id: 'think-1', name: 'think', args: { request: 'Send that to the agent' } }])
  await delay(40)

  // Immediate tool response acknowledged `think` so Gemini Live can say "One sec." / "Ok." right away.
  const toolResp = provider.sent.map((s) => JSON.parse(s)).find((m) => m.toolResponse)
  assert.ok(toolResp, 'think acknowledged immediately')
  assert.equal(toolResp.toolResponse.functionResponses[0].response.output.status, 'thinking')

  // Luna received EVERY verbatim word Leo spoke, not just Gemini's 5-word summary!
  assert.equal(asked.length, 1)
  assert.equal(asked[0]!.request, 'Send that to the agent')
  assert.equal(asked[0]!.verbatimTurns.length, 1)
  assert.match(asked[0]!.verbatimTurns[0]!.text, /disconnecting after six seconds/)
  assert.match(asked[0]!.verbatimTurns[0]!.text, /route everything through Luna with full context/)

  // UI received live tool chips AND navigate event from the brain, using model-agnostic labels.
  const uiEvents = ui.sent.map((line) => JSON.parse(line) as VoiceHostEvent)
  assert.ok(uiEvents.some((e) => e.type === 'tool' && e.name === 'message_agent' && e.status === 'done'))
  assert.ok(uiEvents.some((e) => e.type === 'navigate' && e.agentId === 'hobkin:6020a530'))
  assert.ok(!uiEvents.some((e) => e.type === 'tool' && e.name === 'think' && /Luna/i.test(e.summary)))

  // Provider received [BRAIN REPLY] clientContent turn instructing natural conversational delivery.
  const brainDelivery = provider.sent
    .map((s) => JSON.parse(s) as { clientContent?: { turns?: Array<{ parts?: Array<{ text?: string }> }> } })
    .find((m) => Boolean(m.clientContent))
  const brainText = brainDelivery?.clientContent?.turns?.[0]?.parts?.[0]?.text ?? ''
  assert.match(brainText, /\[BRAIN REPLY\]/)
  assert.match(brainText, /Sent the full audio and intelligence breakdown to your Max agent/)

  // `end_voice` closes Voice Mode immediately without calling Luna.
  cb.onToolCalls([{ id: 'end-1', name: 'end_voice', args: {} }])
  await tick()
  assert.equal(asked.length, 1, 'end_voice did not wake Luna')
  const latestEvents = ui.sent.map((line) => JSON.parse(line) as VoiceHostEvent)
  assert.ok(latestEvents.some((e) => e.type === 'navigate' && e.action === 'close-voice'))

  bridge.close()
  assert.equal(disposed, 1, 'disposed VoiceBrainSession on teardown')
})

test('createHostVoiceBrainFactory wires all Hobkin seat tools, Pi builtin tools, and active integration tools with valid JSON schemas', async () => {
  const root = mkdtempSync(join(tmpdir(), 'voice-brain-factory-'))
  try {
    writeFileSync(
      join(root, 'config.json'),
      JSON.stringify({ tiers: { fast: { model: 'openai-codex/gpt-6-luna', effort: 'xhigh' } } }),
    )
    const messaged: Array<{ id: string; text: string }> = []
    const integrationCalls: Array<{ name: string; args: unknown }> = []
    const emitted: VoiceHostEvent[] = []
    let capturedTools: Array<{ name: string; parameters: Record<string, unknown>; execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }> }> = []

    const fakeIntegrations: RuntimeIntegrations = {
      tools: () => [
        { name: 'browser_run', description: 'skip duplicate', parameters: { type: 'object', properties: {} } },
        { name: 'gmail_search', description: 'Search Gmail', parameters: { type: 'object', properties: { q: { type: 'string' } } } },
      ],
      callTool: async (name, args) => {
        integrationCalls.push({ name, args })
        return { text: 'Found 2 emails' }
      },
      hookedTools: () => [],
      beforeTool: async () => null,
      afterTool: async () => null,
      workflowFolders: () => [],
    }

    const factory = createHostVoiceBrainFactory({
      dataRoot: () => root,
      home: root,
      modelRuntime: async () => ({} as PiModelRuntime),
      integrations: () => fakeIntegrations,
      isLive: () => true,
      piAi: async () => ({ getSupportedThinkingLevels: () => ['low', 'medium', 'high', 'xhigh'] }),
      pi: async () => ({
        resolveCliModel: () => ({ model: { id: 'gpt-6-luna', provider: 'openai-codex', name: 'GPT-6 Luna' } as PiModel }),
        SettingsManager: { inMemory: () => ({}) },
        SessionManager: { inMemory: () => ({}) },
        DefaultResourceLoader: class { async reload() {} },
        getAgentDir: () => root,
        createReadToolDefinition: () => ({ name: 'read', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: '' }] }) }),
        createLsToolDefinition: () => ({ name: 'ls', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: '' }] }) }),
        createGrepToolDefinition: () => ({ name: 'grep', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: '' }] }) }),
        createFindToolDefinition: () => ({ name: 'find', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: '' }] }) }),
        createBashToolDefinition: () => ({ name: 'bash', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: '' }] }) }),
        createAgentSession: async (opts) => {
          capturedTools = opts.customTools as typeof capturedTools
          const session: PiBrainAgentSession = {
            messages: [],
            async prompt() {
              const msgTool = capturedTools.find((t) => t.name === 'message_agent')!
              await msgTool.execute('call-1', { id: '6020a530', text: 'Full detailed context here.' })
              const gmailTool = capturedTools.find((t) => t.name === 'gmail_search')!
              await gmailTool.execute('call-2', { q: 'from:example' })
              const navTool = capturedTools.find((t) => t.name === 'navigate_hobkin')!
              await navTool.execute('call-3', { screen: 'actions' })
              session.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'All done.' }] })
            },
            async abort() {},
            dispose() {},
          }
          return { session }
        },
      }),
    })

    const brain = await factory({
      thinking: 'high',
      seat: baseSeat({
        sayHobkin: async (id, text) => {
          messaged.push({ id, text })
          return { started: true, queued: false }
        },
      }),
      sessionState: {},
      emitEvent: (ev) => emitted.push(ev),
      nativeBrowser: true,
    })

    assert.ok(brain, 'brain session created')
    assert.equal(brain!.model, 'openai-codex/gpt-6-luna')
    assert.equal(brain!.effort, 'xhigh')

    const names = capturedTools.map((t) => t.name)
    assert.ok(names.includes('bash') && names.includes('read') && names.includes('grep'))
    assert.ok(names.includes('start_agent') && names.includes('message_agent') && names.includes('manage_action_item'))
    assert.ok(names.includes('ask_main_chat'))
    assert.ok(names.includes('gmail_search'))
    assert.ok(!names.includes('browser_run'), 'does not duplicate browser_run')

    // Every converted declaration has lowercase JSON Schema types.
    for (const decl of VOICE_TOOL_DECLARATIONS) {
      const schema = geminiDeclToPiSchema(decl)
      assert.equal(schema.type, 'object')
    }

    const res = await brain!.ask({
      request: 'Do all three',
      verbatimTurns: [{ role: 'user', text: 'Message the agent, check Gmail, and open Action Items.' }],
      signal: new AbortController().signal,
    })
    assert.equal(res.answer, 'All done.')
    assert.equal(res.toolCalls, 3)
    assert.deepEqual(messaged, [{ id: '6020a530', text: 'Full detailed context here.' }])
    assert.deepEqual(integrationCalls, [{ name: 'gmail_search', args: { q: 'from:example' } }])
    assert.ok(emitted.some((e) => e.type === 'navigate' && e.screen === 'actions'))

    brain!.dispose()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('superseded brain turn that resolves after abort emits terminal tool event (no dangling pill) and preserves uncompleted verbatim speech for the superseding turn', async (t) => {
  const ui = new MockSocket()
  const upstream: MockSocket[] = []
  const liveConfigs: GeminiLiveOptions[] = []
  const asked: VoiceBrainTurnInput[] = []
  let resolveFirst!: (answer: string) => void

  const fakeBrain: VoiceBrainSession = {
    model: 'openai-codex/gpt-6-luna',
    effort: 'medium',
    async ask(input) {
      asked.push(input)
      if (asked.length === 1) {
        // Simulate resolving cleanly right AFTER think-2 already aborted think-1's controller.
        const answer = await new Promise<string>((resolve) => { resolveFirst = resolve })
        return { answer, model: 'openai-codex/gpt-6-luna', effort: 'medium', durationMs: 10, toolCalls: 0 }
      }
      return { answer: 'Handled both paragraphs cleanly.', model: 'openai-codex/gpt-6-luna', effort: 'medium', durationMs: 5, toolCalls: 0 }
    },
    dispose() {},
  }

  const bridge = new VoiceBridge({
    seat: baseSeat(),
    keys: new MockKeys(),
    brainFlushMs: 10,
    updateFlushMs: 10,
    createBrain: async () => fakeBrain,
    createLiveClient: (opts) => {
      const sock = new MockSocket()
      upstream.push(sock)
      liveConfigs.push(opts)
      return new GeminiLiveClient({ ...opts, createSocket: () => sock })
    },
  })
  t.after(() => bridge.close())

  bridge.handleConnection(ui as unknown as WebSocket)
  ui.emit('message', JSON.stringify({ type: 'start', context: { screen: 'home', openAgent: null } }), false)
  await tick()
  upstream[0]!.setup()

  const cb = liveConfigs[0]!.callbacks
  cb.onInputTranscript('First paragraph with crucial error details.')
  cb.onToolCalls([{ id: 'think-1', name: 'think', args: { request: 'First part' } }])
  await tick()

  // Before think-1 settles, user adds a second part and think-2 supersedes think-1.
  cb.onInputTranscript('Second paragraph adding the target tier.')
  cb.onToolCalls([{ id: 'think-2', name: 'think', args: { request: 'Second part' } }])
  // Even if think-1's promise resolves normally after abort, it must close its UI pill and never deliver a stale reply.
  resolveFirst('Stale reply from think-1')
  await delay(50)

  // Both think-1 and think-2 received terminal UI tool events (no dangling activeBrainIds).
  const events = ui.sent.map((line) => JSON.parse(line) as VoiceHostEvent)
  const think1Done = events.find((e) => e.type === 'tool' && e.id === 'think-1' && e.status === 'done')
  const think2Done = events.find((e) => e.type === 'tool' && e.id === 'think-2' && e.status === 'done')
  assert.ok(think1Done, 'superseded think-1 emitted terminal done event to clear UI pill')
  assert.ok(think2Done, 'superseding think-2 emitted terminal done event')

  // think-2 received BOTH paragraphs because think-1 never completed cleanly.
  const combinedText = asked[1]!.verbatimTurns.map((u) => u.text).join(' ')
  assert.match(combinedText, /First paragraph with crucial error details/)
  assert.match(combinedText, /Second paragraph adding the target tier/)

  // Only think-2's answer was delivered as [BRAIN REPLY]; stale think-1 answer was suppressed.
  const deliveries = upstream[0]!.sent
    .map((s) => JSON.parse(s) as { clientContent?: { turns?: Array<{ parts?: Array<{ text?: string }> }> } })
    .filter((m) => Boolean(m.clientContent))
    .map((m) => m.clientContent!.turns![0]!.parts![0]!.text ?? '')
    .join('\n')
  assert.match(deliveries, /Handled both paragraphs cleanly/)
  assert.doesNotMatch(deliveries, /Stale reply from think-1/)
})

/** A call with a voice channel, whose Hobkin answers only when the test says so. */
async function channel(t: TestContext, { context, brain = true, seat = {} }: {
  context: VoiceActiveContext; brain?: boolean; seat?: Partial<VoiceHostSeat>
}) {
  const ui = new MockSocket(), provider = new MockSocket()
  let callbacks!: GeminiLiveOptions['callbacks']
  const asked: VoiceBrainTurnInput[] = [], answers: Array<(answer: string) => void> = [], personalities: Array<string | undefined> = []
  const session: VoiceBrainSession = {
    model: 'fixture', effort: 'medium', dispose() {},
    ask: (input) => new Promise((resolve, reject) => {
      asked.push(input)
      input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true })
      answers.push((answer) => resolve({ answer, model: 'fixture', effort: 'medium', durationMs: 1, toolCalls: 0 }))
    }),
  }
  const bridge = new VoiceBridge({
    seat: { ...baseSeat(), ...seat }, keys: new MockKeys(), brainFlushMs: 5, updateFlushMs: 5, companionFlushMs: 5, userQuietMs: 1, playbackTailGuardMs: 1,
    createBrain: async (options) => { personalities.push(options.personality); return brain ? session : null },
    createLiveClient: (opts) => { callbacks = opts.callbacks; return new GeminiLiveClient({ ...opts, createSocket: () => provider }) },
  })
  t.after(() => bridge.close())
  bridge.handleConnection(ui as unknown as WebSocket)
  const control = (event: VoiceClientEvent) => { ui.emit('message', JSON.stringify(event), false) }
  control({ type: 'start', context, personality: 'Dry humour.' })
  await tick()
  provider.setup()
  await tick()
  const call = async (name: string, args: Record<string, unknown> = {}, id: string = crypto.randomUUID()) => { callbacks.onToolCalls([{ id, name, args }]); await delay(5); return id }
  const sent = () => provider.sent.map((line) => JSON.parse(line))
  return {
    bridge, asked, answers, personalities, control, call, say: (text: string) => callbacks.onInputTranscript(text), callbacks: () => callbacks,
    events: () => ui.sent.map((line) => JSON.parse(line) as VoiceHostEvent),
    tools: () => sent()[0].setup.tools[0].functionDeclarations.map((tool: { name: string }) => tool.name) as string[],
    results: () => sent().flatMap((line) => line.toolResponse?.functionResponses ?? []),
    told: () => sent().flatMap((line) => line.clientContent?.turns[0].parts[0].text ?? []) as string[],
  }
}

const reviewsOnScreen: VoiceActiveContext = {
  screen: 'reviews', openAgent: null,
  rows: [
    { kind: 'review', id: 'pr:acme/app/411', title: 'Fix the login page', state: 'waits' },
    { kind: 'review', id: 'pr:acme/app/412', title: 'Queue exports', state: 'waits' },
  ],
}

test('a move happens at once and tells the voice model nothing to talk about; what the screen cannot settle goes to Hobkin', async (t) => {
  const h = await channel(t, { context: reviewsOnScreen })
  h.say('Review the second one.')
  // The privacy assertion checks the whole envelope. A random call ID can itself contain "412".
  const id = await h.call('go_to', { what: 'the second one', number: '2', list: 'reviews' }, 'navigate-review')
  assert.ok(h.events().some((e) => e.type === 'navigate' && e.reviewId === 'pr:acme/app/412'))
  const result = h.results().find((response) => response.id === id)
  assert.equal(result.response.output.ok, true)
  assert.doesNotMatch(JSON.stringify(result), /412|exports/i)
  assert.equal(h.asked.length, 0)

  h.say('Open the one we discussed yesterday.')
  const unclear = await h.call('go_to', { what: 'the one we discussed yesterday' })
  assert.equal(h.results().find((response) => response.id === unclear).response.output.status, 'thinking')
  assert.equal(h.asked.length, 1)
  assert.match(h.asked[0]!.verbatimTurns.map((turn) => turn.text).join(' '), /Review the second one\..*Opened on screen: Queue exports.*discussed yesterday/s)
  assert.deepEqual(h.asked[0]!.context?.rows, reviewsOnScreen.rows)
})

test('the voice channel invokes Rebuild directly and relays its progress, cost warning and refusal', async (t) => {
  const review = 'pr:acme/app/411'
  const calls: string[] = []
  const h = await channel(t, { context: { ...reviewsOnScreen, screen: 'review', openReview: review }, seat: {
    rebuildReview: async (id) => {
      calls.push(id)
      const current = { id, state: 'ready', head: 'a'.repeat(40), preparedAt: null, error: null, storyBy: null } as const
      if (calls.length === 1) return { ...current, phase: 'reading', stale: true }
      if (calls.length === 2) return { ...current, phase: null, stale: false, again: { why: 'Nothing changed. It costs a full review.' } }
      throw new Error('This review has landed.')
    },
  } })
  const ask = async (words: string, args = {}) => {
    h.say(words)
    const id = await h.call('review_rebuild', args)
    return h.results().find((response) => response.id === id).response
  }
  assert.equal((await ask('Rebuild this review.')).output.status, 'preparing')
  const warning = await ask('Rebuild this review again.')
  assert.equal(warning.output.status, 'confirmation_required')
  assert.match(warning.output.note, /costs a full review/)
  assert.equal((await ask('Rebuild review 412.', { review_id: 'pr:acme/app/412' })).error, 'This review has landed.')
  assert.deepEqual(calls, [review, review, 'pr:acme/app/412'])
  assert.equal(h.asked.length, 0)
})

test('the voice channel marks all reports directly and relays counts, no-ops and failures without a brain turn', async (t) => {
  let calls = 0
  const h = await channel(t, { context: { screen: 'reports', openAgent: null }, seat: {
    markAllReportsRead: async () => {
      if (++calls === 1) return { marked: 3, remaining: 0 }
      if (calls === 2) return { marked: 0, remaining: 0 }
      throw new Error('Reports unavailable')
    },
  } })
  const mark = async () => {
    h.say('Mark all of them as read.')
    const id = await h.call('mark_all_reports_read')
    return h.results().find((response) => response.id === id).response
  }
  assert.deepEqual((await mark()).output, { ok: true, marked: 3, remaining: 0 })
  assert.deepEqual((await mark()).output, { ok: true, marked: 0, remaining: 0 })
  assert.equal((await mark()).error, 'Reports unavailable')
  assert.equal(calls, 3)
  assert.equal(h.asked.length, 0)
  assert.ok(!h.events().some((event) => event.type === 'navigate'))
})

test('talking over Hobkin never stops the work it was asked for; Cancel does', async (t) => {
  const h = await channel(t, { context: reviewsOnScreen })
  h.say('Check the build.')
  const id = await h.call('think', { request: 'Check the build' })
  const status = () => h.events().flatMap((e) => e.type === 'tool' && e.id === id ? [e.status] : [])

  h.control({ type: 'interrupt', seq: 1 })
  h.callbacks().onInterrupted()
  h.callbacks().onToolCallCancelled([id])
  await tick()
  assert.equal(h.asked[0]!.signal.aborted, false)
  assert.deepEqual(status(), ['running'])
  h.answers[0]!('The build passed.')
  await delay(30)
  assert.match(h.told().join('\n'), /The build passed\./)
  assert.deepEqual(status(), ['running', 'done'])

  h.say('Check it again.')
  await h.call('think', { request: 'Check it again' })
  h.control({ type: 'interrupt', seq: 2, cancel: true })
  await tick()
  assert.equal(h.asked[1]!.signal.aborted, true)
})

test('when Hobkin cannot start its voice session, requests go to the main chat and the voice model still gets no other tool', async (t) => {
  const posted: string[] = []
  const h = await channel(t, { context: reviewsOnScreen, brain: false, seat: { sendMainChat: async ({ text }) => { posted.push(text); return { id: 'main-1', queued: false } } } })
  assert.deepEqual(h.tools(), ['think', 'go_to', 'review_step', 'review_rebuild', 'mark_all_reports_read', 'end_voice'])
  const id = await h.call('think', { request: 'What is left on the build?' })
  assert.deepEqual(posted, ['[voice mode]: What is left on the build?'])
  assert.equal(h.results().find((response) => response.id === id).name, 'think')
  h.bridge.observeHostState({ busy: false, runs: [{ id: 'main-1', kind: 'main', state: 'completed' }], messages: [
    { id: 'u1', role: 'user', content: '[voice mode]: What is left on the build?' },
    { id: 'a1', role: 'assistant', content: 'Two tests are left.' },
  ] })
  await delay(30)
  assert.match(h.told().join('\n'), /Two tests are left/)
})

test('Hobkin knows how it should sound, what the main chat said since, and what is on screen by number', async (t) => {
  const messages = [{ id: 'm1', role: 'user', content: 'Before the call.' }]
  const h = await channel(t, { context: reviewsOnScreen, seat: { mainMessages: () => messages } })
  assert.match(h.personalities[0]!, /Dry humour\./)
  messages.push({ id: 'm2', role: 'assistant', content: 'The deploy is waiting for you.' })
  await h.call('think', { request: 'What did you just say?' })
  assert.deepEqual(h.asked[0]!.chatUpdates, [{ role: 'assistant', text: 'The deploy is waiting for you.' }])
  const prompt = buildVoiceBrainTurnPrompt(h.asked[0]!)
  assert.match(prompt, /The deploy is waiting for you/)
  assert.match(prompt, /2\. \[pr:acme\/app\/412\] "Queue exports"/)
  await h.call('think', { request: 'And now?' })
  assert.deepEqual(h.asked[1]!.chatUpdates, [])
})
