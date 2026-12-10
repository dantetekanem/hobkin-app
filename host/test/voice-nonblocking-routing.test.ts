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
import { VoiceCompanionTimeoutError } from '../src/voice/companion.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import type { GeminiLiveCallbacks, GeminiLiveClient, GeminiToolCall } from '../src/voice/gemini-live.ts'
import { buildVoiceSystemInstruction, executeVoiceTool, gatherVoiceBrainSnapshot, voiceRecentChat, voiceRuns, type VoiceHostSeat, type VoiceToolSessionState } from '../src/voice/tools.ts'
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

test('companion sees fresh context and honors explicit depth, scope, working folder and time budget', async () => {
  let latest = 'before startup'
  let received!: Parameters<NonNullable<VoiceHostSeat['askCompanion']>>[0]
  const cwd = tmpdir()
  const host = seat({ listHobkins: async () => [{ id: 'abcd0001', title: 'Current agent', state: 'waiting', cwd, last: { status: 'done', at: 'just now', said: latest } }],
    recentChat: () => [{ role: 'system', text: latest, review: 'r1', at: 'today' }], listReviews: async () => ({ reviews: [row('r1', new Date().toISOString())] }),
    userName: () => 'Tester', askCompanion: async req => { received = req; return 'Verified' } })
  const state: VoiceToolSessionState = {}
  const brain = await gatherVoiceBrainSnapshot(host)
  latest = 'after startup'
  await executeVoiceTool(host, 'ask_companion', { question: 'Check', depth: 'fast' }, { screen: 'agent', openAgent: 'hobkin:abcd0001' }, { sessionState: state, brain, thinking: 'high' })
  assert.equal(received.timeoutMs, 90_000); assert.equal(received.cwd, cwd); assert.equal(received.allowActions, false)
  assert.match(received.contextText!, /after startup/); assert.doesNotMatch(received.contextText!, /before startup/)
  assert.match(received.contextText!, /Current agent/); assert.match(received.contextText!, /newestUnopenedReviewId/); assert.match(received.contextText!, /Tester/)
  await executeVoiceTool(host, 'ask_companion', { question: 'Do it', depth: 'smart', project_or_folder: cwd, allow_actions: true })
  assert.equal(received.allowActions, true); assert.equal(received.timeoutMs, 120_000); assert.equal(received.cwd, cwd)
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

test('companion acknowledgment precedes any lookup I/O; navigation stays responsive and interruption cannot strand a result', async t => {
  let finish!: (answer: string) => void, calls = 0, signal!: AbortSignal
  const h = await live({ askCompanion: req => { calls++; signal = req.signal!; return new Promise(resolve => { finish = resolve }) } })
  t.after(() => h.bridge.close())
  const lookup = { id: 'comp', name: 'ask_companion', args: { question: ' Check now  ', depth: 'fast' } }
  h.callbacks.onToolCalls([lookup]); assert.equal(h.responses[0]?.response.output?.status, 'started'); assert.equal(calls, 0)
  assert.deepEqual(h.events.filter(e => e.type === 'tool').at(-1), { type: 'tool', id: 'comp', name: 'ask_companion', status: 'running', background: true, summary: 'Verifying with companion…' })
  assert.equal(h.events.filter(e => e.type === 'phase').at(-1)?.phase, 'listening')
  h.callbacks.onToolCalls([{ ...lookup, id: 'dup', args: { ...lookup.args, question: 'check NOW' } }, { id: 'nav', name: 'navigate_hobkin', args: { screen: 'work' } }]); await tick()
  assert.equal(calls, 1); assert.equal(h.responses[1]?.response.output?.status, 'already_running'); assert.equal(h.responses.at(-1)?.id, 'nav')
  h.speech(600); h.callbacks.onInterrupted(); h.control({ type: 'interrupt' }); assert.equal(signal.aborted, false)
  finish('The check passed.'); await tick(); h.speech(20); h.callbacks.onInputTranscript('just talking'); h.control({ type: 'interrupt' })
  assert.equal(h.texts.length, 0); await delay(50); assert.equal(h.texts.length, 1); assert.match(h.texts[0]!, /The check passed/)
  assert.ok(h.events.some(e => e.type === 'tool' && e.id === 'comp' && e.status === 'done' && e.background))
})

test('timeout, failure and explicit cancellation clear the background pill and produce an honest, scrubbed spoken delivery and transcript', async t => {
  const root = mkdtempSync(join(tmpdir(), 'voice-delivery-')), transcripts = new VoiceTranscriptStore(root)
  const h = await live({ askCompanion: async req => {
    if (req.question === 'timeout') throw new VoiceCompanionTimeoutError(90_000)
    if (req.question === 'error') throw Error('failure: fixture-personal-key')
    return new Promise(() => {})
  } }, { transcripts })
  t.after(async () => { h.bridge.close(); await transcripts.flush(); rmSync(root, { recursive: true, force: true }) })
  for (const id of ['timeout', 'error', 'cancelled']) {
    h.call(id, 'ask_companion', { question: id }); await tick()
    if (id === 'cancelled') h.callbacks.onToolCallCancelled([id]); await tick()
    assert.ok(h.events.some(e => e.type === 'tool' && e.id === id && e.status === 'error' && e.background))
  }
  await delay(30); h.bridge.close(); await transcripts.flush()
  const delivered = transcripts.read()?.events.filter(e => e.type === 'companion_delivery')
  assert.deepEqual(delivered?.map(e => e.status), ['timeout', 'error', 'cancelled'])
  assert.match(h.texts.join(' '), /timed out/); assert.match(h.texts.join(' '), /Cancelled/)
  assert.doesNotMatch(JSON.stringify([h.events, h.texts, delivered]), /fixture-personal-key/)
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
