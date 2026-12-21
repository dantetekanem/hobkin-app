import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { WebSocket } from 'ws'
import type { VoiceActiveContext, VoiceClientEvent, VoiceHostEvent } from '#shared/protocol/voice.ts'
import type { ReviewListItem, ReviewMap } from '#shared/review/status.ts'
import { VoiceBridge, type VoiceBridgeOptions } from '../src/voice/bridge.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import { supportsProactiveAudioSetup, type GeminiLiveCallbacks, type GeminiLiveClient, type GeminiToolCall } from '../src/voice/gemini-live.ts'
import { buildVoiceSystemInstruction, executeVoiceTool, gatherVoiceBrainSnapshot, voiceRecentChat, voiceRuns, type VoiceHostSeat } from '../src/voice/tools.ts'
import { VoiceTranscriptStore } from '../src/voice/transcripts.ts'

const home: VoiceActiveContext = { screen: 'home', openAgent: null, openReview: null }
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
function seat(extra: Partial<VoiceHostSeat> = {}): VoiceHostSeat {
  return { home: tmpdir(), dataRoot: () => '/tmp/absent-voice-routing-fixture', listHobkins: async () => [], listRuns: () => [],
    startHobkin: async () => ({ id: 'abcd0001', title: 'New conversation' }), readHobkin: async () => { throw Error('No agent') },
    sayHobkin: async () => ({}), sayRun: async () => ({}), endHobkin: async () => ({}), stopRun: async () => ({}), openScreen: () => {}, ...extra }
}
async function live(extra: Partial<VoiceHostSeat>, options: Partial<VoiceBridgeOptions> = {}, context = home) {
  const events: VoiceHostEvent[] = [], texts: string[] = []
  const responses: Array<{ id: string; response: { output?: Record<string, unknown>; cancelled?: boolean; error?: string } }> = []
  let callbacks!: GeminiLiveCallbacks
  const bridge = new VoiceBridge({ seat: seat(extra), keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'fixture-personal-key' }, fileExists: () => false }),
    toolBargeInGraceMs: 0, updateFlushMs: 8, companionFlushMs: 8, userQuietMs: 24, ...options,
    createLiveClient: opts => {
      callbacks = opts.callbacks
      return { isReady: true, sendUserText: (s: string) => texts.push(s), sendAudioPcm16() {}, sendContextNote() {}, sendAudioStreamEnd() {}, close() {},
        sendToolResponses: (r: typeof responses) => responses.push(...r) } as unknown as GeminiLiveClient
    },
  })
  const window = Object.assign(new EventEmitter(), { readyState: 1, send: (s: string | Buffer) => { if (typeof s === 'string') events.push(JSON.parse(s)) }, close() {} })
  const control = (m: VoiceClientEvent) => window.emit('message', JSON.stringify(m), false)
  bridge.handleConnection(window as unknown as WebSocket)
  control({ type: 'start', context }); await tick(); callbacks.onSetupComplete()
  const speech = (ms: number) => window.emit('message', Buffer.alloc(ms * 16 * 2, 0x44), true)
  const call = (id: string, name: string, args: GeminiToolCall['args'] = {}) => callbacks.onToolCalls([{ id, name, args }])
  return { bridge, callbacks, events, responses, texts, control, speech, call }
}
function row(id: string, readyAt: string): ReviewListItem {
  return { id, title: `Review ${id}`, kind: 'change', state: 'ready', phase: null, project: 'fixture', head: 'abc', error: null, updatedAt: readyAt, preparedAt: readyAt }
}
const mapFor = (id: string): ReviewMap => ({ id, title: id, head: 'abc', summary: '', outdated: false, notices: [], nodes: [], wires: [], notes: [], paths: [],
  steps: ['overview', 'work', 'closing'].map((sid, i) => ({ id: sid, step: i + 1, title: sid, focus: [] })) })

test('voice seat adapters retain real snapshot content, notices, timestamps, review links and actual run/work fields', async () => {
  const rows = Array.from({ length: 22 }, (_, i) => ({ role: 'user', content: `msg${i}` }))
  const messages = voiceRecentChat([...rows, { role: 'notice', content: ' A review is ready. ', at: 1000, review: 'review-1' },
    { role: 'system', content: ' ', text: 'Already merged', review: 'review-2', reviewMerged: true },
    { role: 'assistant', text: 'Cleared', cleared: true }, { role: 'notice', content: 'Dismissed', dismissed: true }])
  assert.equal(messages.length, 15); assert.equal(messages[0]?.text, 'msg9')
  assert.deepEqual(messages.at(-2), { role: 'notice', text: 'A review is ready.', at: new Date(1000).toISOString(), review: 'review-1' })
  assert.deepEqual(messages.at(-1), { role: 'system', text: 'Already merged', review: 'review-2', reviewMerged: true })
  const work = { slug: 'example', item: 'one' }
  const [run] = voiceRuns([{ run: 'r1', title: 'First turn', state: 'running', work }], [{ id: 'r1', state: 'running', title: 'First turn', kind: 'background', cwd: '/tmp' }])
  assert.deepEqual(run, { id: 'r1', title: 'First turn', status: 'running', project: work, kind: 'background', cwd: '/tmp' })
  const host = seat({ recentChat: () => messages })
  const brain = await gatherVoiceBrainSnapshot(host)
  assert.deepEqual(brain.recentChat, messages)
  assert.deepEqual((await executeVoiceTool(host, 'read_recent_chat', {})).output.messages, messages)
  assert.match(buildVoiceSystemInstruction(home, brain), /review-2, merged/)
})

test('idle delegates have no initial turn, review delegation stays in place, and latest agent vs UI selection is ordered', async t => {
  const starts: Parameters<VoiceHostSeat['startHobkin']>[0][] = [], sent: string[] = []
  const old = { screen: 'agent', openAgent: 'hobkin:abcd0002', openReview: null }
  const h = await live({ startHobkin: async req => { starts.push(req); return { id: 'abcd0001', title: 'New agent' } },
    sayHobkin: async id => { sent.push(id) }, reviewDiscuss: async () => ({ hobkin: 'abcd0003', started: true, reopened: false, sent: true }) }, {}, old)
  t.after(() => h.bridge.close())
  h.call('a', 'start_agent', { task: '  ', phase: 'discuss' }); await tick()
  assert.equal('text' in starts[0]!, false); assert.equal(h.responses[0]?.response.output?.focused, true)
  h.call('b', 'message_agent', { text: 'First actual turn' }); await tick(); assert.equal(sent.at(-1), 'abcd0001')
  h.control({ type: 'context', context: { screen: 'agent', openAgent: 'hobkin:abcd0004' } })
  h.call('c', 'message_agent', { text: 'After selecting a different agent' }); await tick(); assert.equal(sent.at(-1), 'abcd0004')
  h.control({ type: 'context', context: { screen: 'review', openAgent: null, openReview: 'r' } })
  h.call('d', 'start_agent', { task: 'Prepare notes' }); await tick(); assert.equal(h.responses.at(-1)?.response.output?.focused, false)
  h.call('e', 'start_agent', { task: 'Prepare notes', focus: true }); await tick(); assert.equal(h.responses.at(-1)?.response.output?.focused, true)
  h.call('f', 'review_discuss', { question: 'Check the design' }); await tick()
  h.call('g', 'message_agent', { text: 'One more question' }); await tick(); assert.equal(sent.at(-1), 'abcd0003')
})

test('review list chooses across the full queue before truncation, excludes merged notices, retains progress after leaving', async t => {
  const items = Array.from({ length: 18 }, (_, i) => row(`r${i}`, new Date(1000 + i).toISOString()))
  const h = await live({ listReviews: async () => ({ reviews: items }), reviewMap: async id => mapFor(id),
    recentChat: () => [{ role: 'notice', review: 'r17', reviewMerged: true, text: 'Review ready', at: new Date(9999).toISOString() }],
    reviewNote: async () => ({ id: 'note' }) })
  t.after(() => h.bridge.close())
  h.control({ type: 'context', context: { screen: 'review', openAgent: null, openReview: 'r0',
    reviewState: { step: 2, stepId: 'work', totalSteps: 3, reviewedStepIds: ['overview'], seenNodeCount: 4, savedNoteCount: 2 } } })
  h.control({ type: 'context', context: home })
  h.call('stale', 'review_comment', { text: 'No target' }); await tick(); assert.match(h.responses.at(-1)?.response.error ?? '', /No active review/)
  h.call('list', 'list_reviews'); await tick(); const list = h.responses.at(-1)?.response.output
  assert.equal(list?.newestUnopenedReviewId, 'r16'); assert.equal(list?.newestUnopenedTitle, 'Review r16')
  const rows = list?.reviews as Array<{ opened: boolean; reviewedStepsCount: number; readyAt: string }>
  assert.equal(rows.length, 15); assert.equal(rows[0]?.opened, true); assert.equal(rows[0]?.reviewedStepsCount, 1); assert.equal(rows[0]?.readyAt, items[0]?.preparedAt)
  h.call('latest', 'open_review'); await tick(); assert.equal(h.responses.at(-1)?.response.output?.id, 'r16')
  h.call('resume', 'open_review', { review_id: 'r0' }); await tick(); const open = h.responses.at(-1)?.response.output
  assert.deepEqual(open?.readingProgress, { opened: true, completedStepsCount: 1, completedStepIds: ['overview'], totalSteps: 3,
    currentStep: 2, currentStepId: 'work', seenNodeCount: 4, savedNoteCount: 2, nextUnreviewedStep: { step: 2, stepId: 'work', title: 'work' } })
  assert.equal((open?.steps as ReviewMap['steps'])[1]?.id, 'work')
  assert.equal((open?.currentStep as { stepId: string }).stepId, 'work')
})

test('companion delegates [voice mode]: {message} directly to main chat with follow-up queueing', async () => {
  const sent: Array<{ text: string; during?: string }> = []
  const host = seat({
    sendMainChat: async (args) => {
      sent.push(args)
      return { id: `run-${sent.length}`, queued: sent.length > 1 }
    },
  })
  const first = await executeVoiceTool(host, 'ask_companion', { question: '  Check my calendar  ' })
  assert.deepEqual(sent[0], { text: '[voice mode]: Check my calendar', during: 'follow-up' })
  assert.deepEqual(first.output, {
    ok: true,
    delegated: true,
    runId: 'run-1',
    queued: false,
    message: '[voice mode]: Check my calendar',
  })

  const second = await executeVoiceTool(host, 'ask_companion', { question: '[voice mode]: Check my email' })
  assert.deepEqual(sent[1], { text: '[voice mode]: Check my email', during: 'follow-up' })
  assert.equal(second.output.queued, true)
})

test('provider audio interruption preserves pending responses; explicit cancellation drops just its own id; PCM uses 500ms not frame count', async t => {
  const completions: Array<() => void> = [], signals: AbortSignal[] = []
  const h = await live({ browserRun: async (_action, _owner, signal) => { signals.push(signal!); return new Promise(resolve => completions.push(() => resolve({ ok: true, text: 'read' }))) } })
  t.after(() => h.bridge.close())
  h.callbacks.onToolCalls(['one', 'two'].map(id => ({ id, name: 'browser_control', args: { action: 'read' } })))
  h.callbacks.onAudio(Buffer.alloc(8)); h.callbacks.onInterrupted()
  assert.equal(signals.length, 2); assert.ok(signals.every(s => !s.aborted)); assert.ok(h.events.some(e => e.type === 'interrupted'))
  h.callbacks.onToolCallCancelled(['one']); assert.equal(signals[0]?.aborted, true); assert.equal(signals[1]?.aborted, false)
  for (const finish of completions) finish(); await tick(); assert.deepEqual(h.responses.map(r => r.id), ['two'])
  h.call('three', 'browser_control', { action: 'read' }); for (let i = 0; i < 8; i++) h.speech(20)
  assert.equal(signals[2]?.aborted, false); h.speech(340); assert.equal(signals[2]?.aborted, true); await tick()
  assert.equal(h.responses.at(-1)?.response.cancelled, true)
})

test('companion delegates [voice mode] message to main chat, watches the reply across barge-in, and keeps navigation responsive', async t => {
  const sent: Array<{ text: string; during?: string }> = []
  const h = await live({
    mainMessages: () => [{ id: 'old-u', role: 'user', content: '[voice mode]: Check now' }, { id: 'old-a', role: 'assistant', content: 'Stale reply' }],
    sendMainChat: async (args) => {
      sent.push(args)
      return { id: 'main-run-1', queued: false }
    },
  })
  t.after(() => h.bridge.close())
  const lookup = { id: 'comp', name: 'ask_companion', args: { question: ' Check now  ' } }
  h.callbacks.onToolCalls([lookup])
  assert.equal(h.responses[0]?.response.output?.status, 'started')
  assert.equal(h.responses[0]?.response.output?.message, '[voice mode]: Check now')
  assert.equal(sent.length, 0)
  assert.deepEqual(h.events.filter(e => e.type === 'tool').at(-1), {
    type: 'tool',
    id: 'comp',
    name: 'ask_companion',
    status: 'running',
    background: true,
    summary: 'Sent to chat…',
  })
  assert.equal(h.events.filter(e => e.type === 'phase').at(-1)?.phase, 'listening')
  h.callbacks.onToolCalls([
    { ...lookup, id: 'dup', args: { question: 'check NOW' } },
    { id: 'nav', name: 'navigate_hobkin', args: { screen: 'work' } },
  ])
  await tick()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0], { text: '[voice mode]: Check now', during: 'follow-up' })
  assert.equal(h.responses[1]?.response.output?.status, 'already_running')
  assert.equal(h.responses.at(-1)?.id, 'nav')
  // Barge-in / interrupt never drops the main chat watch.
  h.speech(600); h.callbacks.onInterrupted(); h.control({ type: 'interrupt' })
  h.bridge.observeHostState({
    busy: true,
    runs: [{ id: 'main-run-1', kind: 'main', state: 'running' }],
    messages: [
      { id: 'old-u', role: 'user', content: '[voice mode]: Check now' },
      { id: 'old-a', role: 'assistant', content: 'Stale reply' },
      { id: 'new-u', role: 'user', content: '[voice mode]: Check now' },
    ],
  })
  assert.equal(h.texts.length, 0)
  h.bridge.observeHostState({
    busy: false,
    runs: [{ id: 'main-run-1', kind: 'main', state: 'completed' }],
    messages: [
      { id: 'old-u', role: 'user', content: '[voice mode]: Check now' },
      { id: 'old-a', role: 'assistant', content: 'Stale reply' },
      { id: 'new-u', role: 'user', content: '[voice mode]: Check now' },
      { id: 'new-a', role: 'assistant', content: 'The check passed.' },
    ],
  })
  await tick(); h.speech(20); h.callbacks.onInputTranscript('just talking'); h.control({ type: 'interrupt' })
  assert.equal(h.texts.length, 0); await delay(50)
  assert.equal(h.texts.length, 1)
  assert.match(h.texts[0]!, /The check passed/)
  assert.doesNotMatch(h.texts[0]!, /Stale reply/)
  assert.ok(h.events.some(e => e.type === 'tool' && e.id === 'comp' && e.status === 'done' && e.background))
})

test('stopped, failed, send-error, and cancelled main chat watches clear the pill and scrub secrets', async t => {
  const root = mkdtempSync(join(tmpdir(), 'voice-delivery-')), transcripts = new VoiceTranscriptStore(root)
  let seq = 0
  const h = await live({
    sendMainChat: async ({ text }) => {
      if (text.includes('send-error')) throw Error('failure: fixture-personal-key')
      if (text.includes('never-sent')) return new Promise(() => {})
      return { id: `main-${++seq}`, queued: false }
    },
    readMainRun: async (runId) => {
      if (runId === 'main-2') return { status: 'failed', error: 'provider error: fixture-personal-key' }
      return null
    },
  }, { transcripts })
  t.after(async () => { h.bridge.close(); await transcripts.flush(); rmSync(root, { recursive: true, force: true }) })

  // 1. Stopped main chat turn (interrupted)
  h.call('stopped', 'ask_companion', { question: 'stopped turn' }); await tick()
  h.bridge.observeHostState({ busy: false, runs: [{ id: 'main-1', kind: 'main', state: 'interrupted' }], messages: [] })
  await tick()

  // 2. Failed main chat turn
  h.call('failed', 'ask_companion', { question: 'failed turn' }); await tick()
  h.bridge.observeHostState({ busy: false, runs: [{ id: 'main-2', kind: 'main', state: 'failed' }], messages: [] })
  await tick()

  // 3. Delegation error before main chat starts
  h.call('send-error', 'ask_companion', { question: 'send-error' }); await tick()

  // 4. The user cancels while waiting. Talking over hobkin, which makes the provider drop its calls, does not.
  h.call('cancelled', 'ask_companion', { question: 'cancelled watch' }); await tick()
  h.callbacks.onToolCallCancelled(['cancelled']); h.control({ type: 'interrupt' }); await tick()
  assert.ok(!h.events.some(e => e.type === 'tool' && e.id === 'cancelled' && e.status !== 'running'))
  h.control({ type: 'interrupt', cancel: true }); await tick()

  // 5. The user cancels while the message is still on its way to the main chat.
  h.call('sending', 'ask_companion', { question: 'never-sent' }); await tick()
  h.control({ type: 'interrupt', cancel: true }); await tick()

  for (const id of ['stopped', 'failed', 'send-error', 'cancelled', 'sending']) {
    assert.ok(h.events.some(e => e.type === 'tool' && e.id === id && e.status === 'error' && e.background), id)
  }
  await delay(40); h.bridge.close(); await transcripts.flush()
  const delivered = transcripts.read()?.events.filter(e => e.type === 'companion_delivery')
  assert.deepEqual(delivered?.map(e => e.status), ['cancelled', 'error', 'error', 'cancelled', 'cancelled'])
  assert.match(h.texts.join(' '), /stopped/i)
  assert.match(h.texts.join(' '), /Cancelled/)
  assert.doesNotMatch(JSON.stringify([h.events, h.texts, delivered]), /fixture-personal-key/)
})

test('back-to-back queued follow-up voice delegations deliver each reply independently', async t => {
  const runs: string[] = []
  const h = await live({
    sendMainChat: async () => {
      const id = `r${runs.length + 1}`
      runs.push(id)
      return { id, queued: runs.length > 1 }
    },
  })
  t.after(() => h.bridge.close())
  h.call('first', 'ask_companion', { question: 'Check calendar' }); await tick()
  h.call('second', 'ask_companion', { question: 'Check email' }); await tick()

  // First reply completes and Pi moves to the queued follow-up while turn is still busy.
  h.bridge.observeHostState({
    busy: true,
    runs: [{ id: 'r1', kind: 'main', state: 'running' }, { id: 'r2', kind: 'main', state: 'running' }],
    messages: [
      { id: 'u1', role: 'user', content: '[voice mode]: Check calendar' },
      { id: 'a1', role: 'assistant', content: 'Two meetings today.' },
      { id: 'u2', role: 'user', content: '[voice mode]: Check email' },
    ],
  })
  await delay(30)
  assert.equal(h.texts.length, 1)
  assert.match(h.texts[0]!, /Two meetings today/)

  // Now the second follow-up finishes.
  h.bridge.observeHostState({
    busy: false,
    runs: [{ id: 'r1', kind: 'main', state: 'completed' }, { id: 'r2', kind: 'main', state: 'completed' }],
    messages: [
      { id: 'u1', role: 'user', content: '[voice mode]: Check calendar' },
      { id: 'a1', role: 'assistant', content: 'Two meetings today.' },
      { id: 'u2', role: 'user', content: '[voice mode]: Check email' },
      { id: 'a2', role: 'assistant', content: 'Inbox is clear.' },
    ],
  })
  await delay(30)
  assert.equal(h.texts.length, 2)
  assert.match(h.texts[1]!, /Inbox is clear/)
})

test('proactive audio and addressee instructions keep voice silent during side conversations with someone else', async t => {
  assert.equal(supportsProactiveAudioSetup('models/gemini-4-live', 'query'), true)
  assert.equal(supportsProactiveAudioSetup('models/gemini-2.5-flash-native-audio-preview', 'query'), true)
  assert.equal(supportsProactiveAudioSetup('models/gemini-3.1-flash-live-preview', 'query'), false)
  assert.equal(supportsProactiveAudioSetup('projects/p/locations/l/publishers/google/models/gemini-4-live', 'bearer'), false)

  const instruction = buildVoiceSystemInstruction(home, { userName: 'Alex' }, 'tars')
  assert.match(instruction, /talking TO YOU or TO SOMEONE ELSE/i)
  assert.match(instruction, /STAY COMPLETELY SILENT/i)
  assert.match(instruction, /Tars/)

  // When Gemini declines to speak on overheard speech (input transcript + silent turnComplete), stay quietly listening.
  const h = await live({})
  t.after(() => h.bridge.close())
  const beforeTools = h.events.filter(e => e.type === 'tool').length
  h.callbacks.onInputTranscript('Hey, did you grab the groceries?')
  h.callbacks.onTurnComplete()
  await tick()
  assert.equal(h.events.filter(e => e.type === 'tool').length, beforeTools)
  assert.equal(h.events.filter(e => e.type === 'transcript' && e.role === 'assistant').length, 0)
  assert.equal(h.events.filter(e => e.type === 'phase').at(-1)?.phase, 'listening')
})

test('slow review discussion is not a blocking tool; ASR, orb interrupt and noise never strand queued agent updates', async t => {
  let finish!: () => void
  const h = await live({ listHobkins: async () => [{ id: 'abcd0003', state: 'working', title: 'Investigation', turns: 1 }],
    reviewDiscuss: async () => new Promise(resolve => { finish = () => resolve({ hobkin: 'abcd0003', started: true, reopened: false, sent: true }) }) })
  t.after(() => h.bridge.close())
  h.call('discuss', 'review_discuss', { review_id: 'r', question: 'Check this' }); await tick()
  assert.equal(h.events.filter(e => e.type === 'phase').at(-1)?.phase, 'listening'); h.call('nav', 'navigate_hobkin', { screen: 'home' }); await tick()
  h.bridge.observeHostState({ hobkins: [{ id: 'abcd0003', title: 'Investigation', state: 'waiting', turns: 1, last: { status: 'done', said: 'Answer ready', at: 'now' } }] })
  await tick(); h.speech(60); h.callbacks.onInputTranscript('hello'); h.control({ type: 'interrupt' }); finish(); await tick()
  assert.deepEqual(h.responses.map(r => r.id), ['nav', 'discuss']); await delay(50); assert.equal(h.texts.length, 1); assert.match(h.texts[0]!, /Answer ready/)
})

test('the latest non-merged ready notice is actionable without a list row, and a fully reviewed map has no resume target', async () => {
  const id = 'notice-only'
  const host = seat({ listReviews: async () => ({ reviews: [] }), reviewMap: async review => mapFor(review), recentChat: () => [
    { role: 'notice', review: 'older', text: 'The review is ready.' },
    { role: 'system', review: id, text: 'The review is ready.' },
    { role: 'notice', review: 'merged', text: 'A review is ready.', reviewMerged: true },
  ] })
  assert.equal((await executeVoiceTool(host, 'list_reviews', {})).output.newestUnopenedReviewId, id)
  assert.equal((await executeVoiceTool(host, 'open_review', { review_id: 'latest' })).output.id, id)
  const open = await executeVoiceTool(host, 'open_review', { review_id: id }, { ...home, reviewProgress: { [id]: {
    reviewId: id, opened: true, reviewedStepIds: ['overview', 'work', 'closing'], seenNodeCount: 1, savedNoteCount: 0,
  } } })
  const resume = open.output.readingProgress as { completedStepsCount: number; nextUnreviewedStep: unknown }
  assert.equal(resume.completedStepsCount, 3); assert.equal(resume.nextUnreviewedStep, null)
})
