import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import { atomicJson, initialize } from 'hobkin/src/cli/config.mjs'
import { ANTIGRAVITY_DEFAULTS } from '#shared/protocol/antigravity.ts'
import { KeptAcpSessions } from '../src/antigravity/acp-client.ts'
import { runAntigravityHarness, type AntigravityHarnessOptions, type AntigravityHarnessRequest } from '../src/antigravity/harness.ts'

function mediaSession(t: TestContext, mode = 'compact') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-agy-media-')))
  const kept = new KeptAcpSessions()
  t.after(async () => { await kept.closeAll(); rmSync(cwd, { recursive: true, force: true }) })
  const sessionId = 'native-media-session'
  const freshSessionId = 'clean-media-session'
  const brainDir = join(cwd, 'brain')
  const logs = join(brainDir, sessionId, '.system_generated', 'logs')
  const file = join(logs, 'transcript.jsonl')
  const trace = join(cwd, 'prompt.jsonl')
  const agy = join(cwd, 'fake-agy')
  const sessionFile = join(cwd, 'hobkin.jsonl')
  mkdirSync(join(logs, 'media'), { recursive: true })
  writeFileSync(file, '')
  writeFileSync(trace, '')
  let step = 0
  const record = (row: object) => appendFileSync(file, `${JSON.stringify(row)}\n`)
  function readMedia(bytes: number, count: number) {
    const last = readFileSync(file, 'utf8').trimEnd().split('\n').at(-1)
    if (last) step = JSON.parse(last).step_index
    const path = join(logs, 'media', `image-${step}.png`)
    writeFileSync(path, '')
    truncateSync(path, bytes)
    // Each read of the same file contributes to the request, not just the first one.
    for (let i = 0; i < count; i++) {
      record({ step_index: ++step, type: 'GENERIC', status: 'DONE', media: [{ uri: pathToFileURL(path).href, mime_type: 'image/png' }] })
    }
  }
  writeFileSync(agy, `#!/usr/bin/env node
const { appendFileSync, readFileSync, statSync } = require('node:fs');
const { createInterface } = require('node:readline');
const { fileURLToPath } = require('node:url');
let sessionId = ${JSON.stringify(sessionId)};
const freshSessionId = ${JSON.stringify(freshSessionId)};
const file = ${JSON.stringify(file)};
const trace = ${JSON.stringify(trace)};
const mode = ${JSON.stringify(mode)};
let compactId;
const send = (body) => console.log(JSON.stringify({ jsonrpc: '2.0', ...body }));
const reply = (id, result) => send({ id, result });
const say = (text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const rows = () => readFileSync(file, 'utf8').trim().split('\\n').filter(Boolean).map(JSON.parse);
const exceedsLimit = (prompt) => {
  const steps = rows();
  const retained = steps.slice(steps.findLastIndex(row => row.type === 'CHECKPOINT' && row.status === 'DONE') + 1);
  const earlier = retained.flatMap(row => row.media || []).reduce((total, item) =>
    total + 4 * Math.ceil(statSync(fileURLToPath(item.uri)).size / 3), 0);
  const fresh = prompt.filter(block => block.type === 'image').reduce((total, block) => total + block.data.length, 0);
  return earlier + fresh > 25165824;
};
createInterface({ input: process.stdin }).on('line', line => {
  const { method, id, params } = JSON.parse(line);
  if (method === 'initialize') return reply(id, { protocolVersion: 1 });
  if (method === 'session/resume') {
    sessionId = params.sessionId;
    return reply(id, { sessionId });
  }
  if (method === 'session/new') {
    if (mode === 'fresh-fails') return send({ id, error: { code: -32603, message: 'No fresh session.' } });
    if (mode !== 'fresh-same-id' && (mode !== 'durable' || readFileSync(trace, 'utf8').length)) sessionId = freshSessionId;
    return reply(id, { sessionId });
  }
  if (method === 'session/cancel' && compactId !== undefined) return reply(compactId, { stopReason: 'cancelled' });
  if (method !== 'session/prompt') return reply(id, {});
  appendFileSync(trace, JSON.stringify(params) + '\\n');
  const text = params.prompt[0].text;
  if (text === '/compact') {
    if (mode === 'hold') { compactId = id; return; }
    if (mode === 'fail') return send({ id, error: { code: -32603, message: 'Checkpoint failed.' } });
    const step_index = (rows().at(-1)?.step_index ?? 0) + 1;
    appendFileSync(file, JSON.stringify({ step_index, type: 'CHECKPOINT', status: 'DONE' }) + '\\n');
    say('Internal compact response');
  } else if (mode === 'fresh-first-error' && sessionId === freshSessionId && text === 'Fail after dispatch.') {
    return send({ id, error: { code: -32603, message: 'New request failed after admission.' } });
  } else if ((mode === 'provider-overflow' && sessionId !== freshSessionId && rows().length === 0) || (sessionId !== freshSessionId && exceedsLimit(params.prompt))) {
    say('I checked the page.\\n');
    say('⚠ agent executor error: generating and executing: resolving message[416] media: mediaresolve: request inline ');
    say('media budget exceeded: request media exceeds limit 25165824');
  } else say('Ready.');
  reply(id, { stopReason: 'end_turn' });
});
`)
  chmodSync(agy, 0o700)
  const run = (request: AntigravityHarnessRequest, options: AntigravityHarnessOptions) => runAntigravityHarness(request, options, {
    agy, settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', permissions: 'all' }, title: 'Media fixture', directions: '',
    ask: async () => { throw Error('Unexpected permission request') }, brainDir, durable: true, kept,
  })
  return {
    cwd, sessionId, freshSessionId, file, sessionFile, readMedia, run,
    records: () => readFileSync(trace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)),
    turn: (id: string, prompt: string, images?: AntigravityHarnessRequest['images'], stopWhenCompacting?: AbortController, resume = sessionId) =>
      run({ id, cwd, sessionFile, resume, prompt, images, signal: stopWhenCompacting?.signal }, {
        onEvent: (event) => {
          if (stopWhenCompacting && (event.context as { compacting?: boolean } | undefined)?.compacting) {
            queueMicrotask(() => stopWhenCompacting.abort())
          }
        },
      }),
  }
}

test('Antigravity checkpoints repeated native media between turns and preserves fresh attachments', async t => {
  const fixture = mediaSession(t)
  fixture.readMedia(3_050_000, 6)
  const image = { type: 'image' as const, mimeType: 'image/png', data: 'a'.repeat(1024 * 1024) }
  const first = await fixture.turn('inspect', 'Inspect this attachment.', [image])
  assert.equal(first.status, 'completed', first.error)
  assert.equal(first.text, 'Ready.')
  fixture.readMedia(2_000_000, 7)
  const second = await fixture.turn('short', 'Still there?')
  assert.equal(second.status, 'completed', second.error)
  const third = await fixture.turn('short-again', 'And now?')
  assert.equal(third.status, 'completed', third.error)
  const prompts = fixture.records()
  assert.deepEqual(prompts.map(row => [row.sessionId, row.prompt[0].text, row.prompt.length]), [
    [fixture.sessionId, '/compact', 1],
    [fixture.sessionId, 'Inspect this attachment.', 2],
    [fixture.sessionId, '/compact', 1],
    [fixture.sessionId, 'Still there?', 1],
    [fixture.sessionId, 'And now?', 1],
  ])
  assert.deepEqual(prompts[1].prompt[1], image)
  assert.doesNotMatch(readFileSync(fixture.sessionFile, 'utf8'), /Internal compact response/)
  assert.equal(readFileSync(fixture.file, 'utf8').match(/"media"/g)?.length, 13)
})

test('Antigravity does not send ordinary turns into known overflow or retry automatically; explicit compact still works', async t => {
  const fixture = mediaSession(t)
  fixture.readMedia(3_200_000, 6)
  for (let i = 0; i < 2; i++) {
    const result = await fixture.turn(`blocked-${i}`, 'Hi')
    assert.equal(result.status, 'failed')
    assert.match(result.error ?? '', /\/compact/)
  }
  assert.deepEqual(fixture.records(), [])
  assert.equal((await fixture.turn('manual', '/compact')).status, 'completed')
  assert.equal((await fixture.turn('after', 'Still there?')).status, 'completed')
  assert.deepEqual(fixture.records().map(row => row.prompt[0].text), ['/compact', 'Still there?'])
  assert.match(readFileSync(fixture.sessionFile, 'utf8'), /"text":"Hi"/)
})

test('Antigravity does not dispatch or replay the user prompt after an uncertain compaction outcome', async t => {
  const fixture = mediaSession(t, 'fail')
  fixture.readMedia(3_000_000, 4)
  const result = await fixture.turn('inspect', 'Only once.')
  assert.equal(result.status, 'failed')
  assert.deepEqual(fixture.records().map(row => row.prompt[0].text), ['/compact'])
  // This is a new user request. There is room for text, but don't silently retry the failed maintenance on resume.
  const next = await fixture.turn('short', 'Still there?')
  assert.equal(next.status, 'completed', next.error)
  assert.deepEqual(fixture.records().map(row => row.prompt[0].text), ['/compact', 'Still there?'])
})

test('stopping Antigravity during media compaction does not send the waiting prompt', async t => {
  const fixture = mediaSession(t, 'hold')
  fixture.readMedia(3_000_000, 4)
  const result = await fixture.turn('cancel', 'Never send this.', undefined, new AbortController())
  assert.equal(result.status, 'interrupted')
  assert.deepEqual(fixture.records().map(row => row.prompt[0].text), ['/compact'])
  assert.match(readFileSync(fixture.sessionFile, 'utf8'), /Never send this/)
})

test('Antigravity handles a native streamed media error as a failed turn without retrying', async t => {
  const fixture = mediaSession(t, 'provider-overflow')
  const result = await fixture.turn('native-error', 'Hi')
  assert.equal(result.status, 'failed')
  assert.match(result.error ?? '', /\/compact/)
  for (let turn = 0; turn < 2; turn++) {
    assert.equal((await fixture.turn(`short-${turn}`, 'Hi again')).status, 'failed')
  }
  assert.equal(fixture.records().length, 1)
  assert.equal((await fixture.turn('compact', '/compact')).status, 'completed')
  assert.equal((await fixture.turn('after', 'Hi after compact')).status, 'completed')
  assert.deepEqual(fixture.records().map(row => row.prompt[0].text), ['Hi', '/compact', 'Hi after compact'])
})

test('explicit media recovery keeps the old transcript and sends only the new handoff on a clean native session', async t => {
  const fixture = mediaSession(t)
  fixture.readMedia(3_200_000, 6)
  const blocked = await fixture.turn('old', 'Do not replay this old task.')
  assert.equal(blocked.status, 'failed')
  assert.match(blocked.error ?? '', /\/recover-media/)
  const displayBefore = readFileSync(fixture.sessionFile, 'utf8')
  const providerBefore = readFileSync(fixture.file, 'utf8')
  const image = { type: 'image' as const, mimeType: 'image/png', data: 'eA==' }
  const recovery = await fixture.turn('recovery', '/recover-media Reply Ready without tools.', [image])
  assert.equal(recovery.status, 'completed', recovery.error)
  assert.equal(recovery.sessionId, fixture.freshSessionId)
  assert.ok(readFileSync(fixture.sessionFile, 'utf8').startsWith(displayBefore))
  assert.equal(readFileSync(fixture.file, 'utf8'), providerBefore)
  assert.equal((await fixture.turn('after', 'Hi', undefined, undefined, fixture.freshSessionId)).status, 'completed')
  assert.deepEqual(fixture.records(), [
    { sessionId: fixture.freshSessionId, prompt: [{ type: 'text', text: 'Reply Ready without tools.' }, image] },
    { sessionId: fixture.freshSessionId, prompt: [{ type: 'text', text: 'Hi' }] },
  ])
})

for (const mode of ['fresh-fails', 'fresh-same-id']) {
  test(`failed recovery setup (${mode}) never forwards the handoff or changes the old binding`, async t => {
    const fixture = mediaSession(t, mode)
    fixture.readMedia(3_200_000, 6)
    const result = await fixture.turn('recovery', '/recover-media Do not send this.')
    assert.equal(result.status, 'failed')
    assert.equal(result.sessionId, fixture.sessionId)
    assert.deepEqual(fixture.records(), [])
  })
}

test('a response error after handoff dispatch keeps the new binding without replaying the request', async t => {
  const fixture = mediaSession(t, 'fresh-first-error')
  const result = await fixture.turn('recover-failure', '/recover-media Fail after dispatch.')
  assert.equal(result.status, 'failed')
  assert.equal(result.sessionId, fixture.freshSessionId)
  assert.equal((await fixture.turn('after', 'Hi', undefined, undefined, fixture.freshSessionId)).status, 'completed')
  assert.deepEqual(fixture.records().map(row => [row.sessionId, row.prompt[0].text]), [
    [fixture.freshSessionId, 'Fail after dispatch.'], [fixture.freshSessionId, 'Hi'],
  ])
})

test('a bare recovery command or a native slash command as the handoff does not reach ACP', async t => {
  const fixture = mediaSession(t)
  for (const words of ['/recover-media', '/recover-media /clear']) {
    const result = await fixture.turn('invalid', words)
    assert.equal(result.status, 'failed')
    assert.equal(result.sessionId, fixture.sessionId)
  }
  assert.deepEqual(fixture.records(), [])
})

test('the durable runtime saves the new provider binding for the same chat after explicit media recovery', async t => {
  const fixture = mediaSession(t, 'durable')
  const root = fixture.cwd
  const project = join(root, 'project')
  mkdirSync(project)
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' })
  config.main.model = 'fixture/local'
  atomicJson(join(root, 'config.json'), config)
  const app = await HobkinApplication.open(root, {
    createMain: async () => ({
      sessionId: 'main-session', sessionFile: join(root, 'main.jsonl'), model: { provider: 'fixture', id: 'local' },
      thinkingLevel: 'medium', isStreaming: false, messages: [], getSessionStats: () => ({ sessionId: 'main-session', cost: 0 }),
      subscribe: () => () => {}, prompt: async () => {}, abort: async () => {}, dispose: () => {},
    }),
    intervalMs: 60_000,
    runHarness: (request, options) => fixture.run(request as unknown as AntigravityHarnessRequest, options as AntigravityHarnessOptions),
  })
  try {
    const hobkins = app.hobkins!
    const { id } = await hobkins.start({ text: 'Original request', cwd: project, title: 'Fixture', engine: { kind: 'antigravity' } })
    const settled = async () => {
      const deadline = Date.now() + 5_000
      while ((await hobkins.read(id)).hobkin.state !== 'waiting') {
        if (Date.now() > deadline) throw Error('Antigravity test turn did not settle')
        await delay(15)
      }
      const persisted = (await app.runtime.state()).hobkins?.[id]
      if (!persisted || !('engineSession' in persisted) || !('sessionFile' in persisted)) {
        throw Error('Expected the stored native binding and transcript file')
      }
      return persisted
    }
    const original = await settled()
    assert.equal(original.engineSession, fixture.sessionId)
    fixture.readMedia(3_200_000, 6)
    await hobkins.say(id, { text: 'Do not replay this old attempt.' })
    assert.equal((await settled()).engineSession, fixture.sessionId)
    await hobkins.say(id, { text: '/recover-media Reply Ready without tools.' })
    const recovered = await settled()
    assert.equal(recovered.engineSession, fixture.freshSessionId)
    assert.equal(recovered.sessionFile, original.sessionFile)
    await hobkins.say(id, { text: 'Hi' })
    assert.equal((await settled()).engineSession, fixture.freshSessionId)
    const prompts = fixture.records()
    assert.deepEqual(prompts.map(row => row.sessionId), [fixture.sessionId, fixture.freshSessionId, fixture.freshSessionId])
    assert.equal(prompts[1].prompt[0].text, 'Reply Ready without tools.')
    assert.doesNotMatch(JSON.stringify(prompts), /Do not replay this old attempt/)
  } finally {
    await app.close()
  }
})
