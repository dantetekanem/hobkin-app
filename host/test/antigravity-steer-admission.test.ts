import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, watch } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'
import { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import { atomicJson, initialize } from 'hobkin/src/cli/config.mjs'
import { ANTIGRAVITY_DEFAULTS } from '#shared/protocol/antigravity.ts'
import { KeptAcpSessions } from '../src/antigravity/acp-client.ts'
import { runAntigravityHarness, type AntigravityHarnessOptions, type AntigravityHarnessRequest } from '../src/antigravity/harness.ts'

type RpcLog = { type: 'request' | 'response'; method?: string; id?: number; text?: string; images?: { data?: string }[]; error?: { code?: number; message?: string }; result?: { stopReason?: string } }

function records(path: string): RpcLog[] {
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as RpcLog)
}

function waitForLog(path: string, match: (lines: RpcLog[]) => boolean): Promise<RpcLog[]> {
  return new Promise((resolve, reject) => {
    const done = (error?: Error) => {
      watcher.close()
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(records(path))
    }
    const inspect = () => {
      try {
        const lines = records(path)
        if (match(lines)) done()
      } catch (error) {
        done(error instanceof Error ? error : Error(String(error)))
      }
    }
    const watcher = watch(path, inspect)
    const timer = setTimeout(() => done(Error('Timed out waiting for fake ACP request.')), 5000)
    inspect()
  })
}

/** Minimal fake ACP peer: one handoff may be pending, and a successful replacement releases its predecessor. */
function makeAdmissionAgy(dir: string, logFile: string, brainDir: string): string {
  const script = join(dir, 'fake-agy-admission')
  const sessionId = 'agy-admission-session'
  const transcriptFile = join(brainDir, sessionId, '.system_generated', 'logs', 'transcript.jsonl')
  const js = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const logFile = ${JSON.stringify(logFile)};
const transcriptFile = ${JSON.stringify(transcriptFile)};
const sessionId = ${JSON.stringify(sessionId)};
const log = (entry) => fs.appendFileSync(logFile, JSON.stringify(entry) + '\\n');
const send = (msg) => { if (msg.id !== undefined) log({ type: 'response', ...msg }); process.stdout.write(JSON.stringify(msg) + '\\n'); };
let active = null;
let pending = null;
let stepIndex = 0;
let toolFinished = false;
const transcript = (content) => fs.appendFileSync(transcriptFile, JSON.stringify({ step_index: stepIndex++, type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>\\n' + content + '\\n</USER_REQUEST>' }) + '\\n');
const update = (kind, fields = {}) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: kind, ...fields } } });
const finishLater = (prompt) => setTimeout(() => {
  if (active?.id !== prompt.id) return;
  active = null;
  update('agent_message_chunk', { content: { type: 'text', text: 'Completed latest correction.' } });
  send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 10 } } });
}, 350);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } });
    return;
  }
  if (msg.method === 'session/new') {
    fs.mkdirSync(require('node:path').dirname(transcriptFile), { recursive: true });
    fs.writeFileSync(transcriptFile, '');
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId, configOptions: [
      { id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: 'high' },
    ] } });
    return;
  }
  if (msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [
      { id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: 'high' },
    ] } });
    return;
  }
  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/cancel') {
    if (pending) {
      const canceled = pending;
      pending = null;
      send({ jsonrpc: '2.0', id: canceled.id, error: { code: -32800, message: 'Canceled' } });
    }
    if (active) {
      const canceled = active;
      active = null;
      send({ jsonrpc: '2.0', id: canceled.id, result: { stopReason: 'cancelled' } });
    }
    return;
  }
  if (msg.method !== 'session/prompt') return;
  const blocks = msg.params.prompt || [];
  const text = blocks.map((block) => block.text || '').join('');
  log({ type: 'request', method: msg.method, id: msg.id, text, images: blocks.filter((block) => block.type === 'image') });

  // Explicit failure must leave the original request open and active.
  if (text.includes('REJECT_STEER')) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params: steering rejected' } });
    return;
  }
  if (!active) {
    active = { id: msg.id, text };
    transcript(text);
    update('tool_call', { toolCallId: 'tc-initial', name: 'run_command', args: { CommandLine: 'long task' }, status: 'in_progress' });
    return;
  }
  if (pending) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'A handoff is already pending' } });
    return;
  }

  pending = { id: msg.id, text };
  const next = pending;
  setTimeout(() => {
    if (pending?.id !== next.id) return;
    pending = null;
    const previous = active;
    active = next;
    transcript(next.text);
    if (!toolFinished) {
      toolFinished = true;
      update('tool_call_update', { toolCallId: 'tc-initial', status: 'completed', rawOutput: 'done' });
    } else {
      update('agent_thought_chunk', { content: { type: 'text', text: 'Correction admitted.' } });
    }
    if (previous) send({ jsonrpc: '2.0', id: previous.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 1 } } });
    finishLater(next);
  }, 120);
});
`
  writeFileSync(script, js)
  chmodSync(script, 0o755)
  return script
}

test('Hobkins.say surfaces rejected Antigravity steers and serializes rapid corrections until handoff', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-agy-steer-admission-'))
  const folder = join(root, 'project')
  mkdirSync(folder)
  const logFile = join(root, 'rpc.jsonl')
  writeFileSync(logFile, '')
  const brainDir = join(root, 'brain')
  const fakeAgy = makeAdmissionAgy(root, logFile, brainDir)
  const kept = new KeptAcpSessions()
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' })
  config.main.model = 'fixture/local'
  if (config.background) config.background.model = 'fixture/check'
  atomicJson(join(root, 'config.json'), config)

  let resolveToolStarted!: () => void
  const toolStarted = new Promise<void>((resolve) => { resolveToolStarted = resolve })
  const events: Record<string, unknown>[] = []
  const fakeMain = {
    sessionId: 'main-session',
    sessionFile: join(root, 'main.jsonl'),
    model: { provider: 'fixture', id: 'local' },
    thinkingLevel: 'medium',
    isStreaming: false,
    messages: [] as unknown[],
    getSessionStats: () => ({ sessionId: 'main-session', cost: 0 }),
    subscribe: () => () => {},
    prompt: async () => {},
    abort: async () => {},
    dispose: () => {},
  }
  const app = await HobkinApplication.open(root, {
    createMain: async () => fakeMain,
    intervalMs: 60_000,
    runHarness: (request, options) => {
      const opts = (options ?? {}) as AntigravityHarnessOptions
      return runAntigravityHarness(
        request as unknown as AntigravityHarnessRequest,
        {
          ...opts,
          onEvent: (event) => {
            events.push(event)
            if (event.type === 'tool_execution_start') resolveToolStarted()
            opts.onEvent?.(event)
          },
        },
        {
          agy: fakeAgy,
          brainDir,
          settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
          title: 'Steer Admission Test',
          directions: '',
          ask: async () => null,
          durable: true,
          kept,
        },
      )
    },
  })

  try {
    const hobkins = app.hobkins!
    const { id, run } = await hobkins.start({
      text: 'WAIT_FOR_STEER original task',
      cwd: folder,
      engine: { kind: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
      title: 'Agy Admission Worker',
    })
    await toolStarted

    const rejectedId = '11111111-1111-4111-8111-111111111111'
    const rejectedBody = 'REJECT_STEER keep original active'
    const rejected = await hobkins.say(id, { text: rejectedBody, noteId: rejectedId }).then(
      (value: unknown) => ({ value }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
    )
    assert.equal('error' in rejected, true, 'the explicit JSON-RPC -32602 rejection reaches hobkins.say')
    if ('error' in rejected) assert.match(rejected.error, /-32602|Invalid params/i)
    assert.equal((await hobkins.read(id)).hobkin.state, 'working', 'the original turn remains active after the rejected steer')

    const rejectedText = `[hobkin-note:${rejectedId}]\n${rejectedBody}`
    const userReceipts = () => events
      .filter((event) => event.type === 'message_end' && (event.message as { role?: string } | undefined)?.role === 'user')
      .map((event) => (event.message as { content?: { type?: string; text?: string; data?: string; mimeType?: string }[] }).content ?? [])
    assert.equal(userReceipts().some((content) => content[0]?.text === rejectedText), false, 'a rejected steer gets no forged checkmark receipt')

    const image = { type: 'image' as const, data: 'AAECAwQ=', mimeType: 'image/png' as const }
    const firstId = '22222222-2222-4222-8222-222222222222'
    const firstBody = 'Correct the screenshot detail.'
    let firstSettled = false
    const first = hobkins.say(id, { text: firstBody, noteId: firstId, images: [image] }).then(
      (value: unknown) => { firstSettled = true; return { value } },
      (error: unknown) => { firstSettled = true; return { error: error instanceof Error ? error.message : String(error) } },
    )
    const firstText = `[hobkin-note:${firstId}]\n${firstBody}`
    const firstRpc = await waitForLog(logFile, (lines) => lines.some((entry) => entry.type === 'request' && entry.images?.some((block) => block.data === image.data)))
    assert.equal(firstSettled, false, 'say stays pending until the preceding prompt releases')
    assert.equal(userReceipts().some((content) => content[0]?.text === firstText), false, 'no checkmark before the CLI positively accepts the correction')

    const secondId = '33333333-3333-4333-8333-333333333333'
    const secondBody = 'Use this latest correction.'
    let secondSettled = false
    const second = hobkins.say(id, { text: secondBody, noteId: secondId }).then(
      (value: unknown) => { secondSettled = true; return { value } },
      (error: unknown) => { secondSettled = true; return { error: error instanceof Error ? error.message : String(error) } },
    )
    await wait(20)
    assert.equal(secondSettled, false, 'a second rapid correction waits behind the one pending CLI handoff')
    assert.equal(userReceipts().some((content) => content[0]?.text === `[hobkin-note:${secondId}]\n${secondBody}`), false)

    const [firstResult, secondResult] = await Promise.all([first, second])
    assert.equal('error' in firstResult, false)
    assert.equal('error' in secondResult, false, 'the CLI must not reject the second correction as a concurrent handoff')
    assert.ok(firstRpc.some((entry) => entry.type === 'request' && entry.images?.some((block) => block.data === image.data)))

    const secondText = `[hobkin-note:${secondId}]\n${secondBody}`
    const receipts = userReceipts()
    const firstReceipt = receipts.find((content) => content[0]?.text === firstText)
    const secondReceipt = receipts.find((content) => content[0]?.text === secondText)
    assert.deepEqual(firstReceipt, [
      { type: 'text', text: firstText },
      { type: 'image', data: image.data, mimeType: image.mimeType },
    ], 'receipt keeps the original marked body and attached image')
    assert.deepEqual(secondReceipt, [{ type: 'text', text: secondText }])
    assert.equal(receipts.some((content) => content[0]?.text === rejectedText), false)

    const promptRequests = records(logFile).filter((entry) => entry.type === 'request' && entry.method === 'session/prompt')
    const firstPrompt = promptRequests.find((entry) => entry.images?.some((block) => block.data === image.data))
    const latestRequest = promptRequests.at(-1)
    assert.ok(firstPrompt?.id !== undefined)
    assert.ok(latestRequest?.id !== undefined)
    const responsesAfterHandoffs = records(logFile).filter((entry) => entry.type === 'response')
    assert.ok(responsesAfterHandoffs.some((entry) => entry.id === firstPrompt?.id && entry.result?.stopReason === 'end_turn'), 'the next prompt releases its predecessor with end_turn')
    assert.equal(responsesAfterHandoffs.some((entry) => entry.id === latestRequest?.id), false, 'the latest prompt remains open until completed or superseded')
    assert.equal(responsesAfterHandoffs.filter((entry) => entry.error?.code === -32602).length, 1, 'only the explicit rejected correction errors; rapid accepted corrections do not race')

    await wait(400)
    const state = (await app.runtime.state()) as { runs: Record<string, { status?: string; notes?: { noteId: string; receivedAt?: number }[] }> }
    assert.equal(state.runs[run!]?.status, 'completed')
    assert.equal(state.runs[run!]?.notes?.find((note) => note.noteId === rejectedId)?.receivedAt, undefined)
  } finally {
    await app.close()
    kept.closeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a bound chat steer rechecks the exact owner at delayed ACP submission, not just queue entry', async () => {
  const root=mkdtempSync(join(tmpdir(),'hobkin-bound-acp-admission-')), logFile=join(root,'rpc.jsonl'), brainDir=join(root,'brain')
  writeFileSync(logFile,'')
  const agy=makeAdmissionAgy(root,logFile,brainDir), kept=new KeptAcpSessions()
  let send!:Parameters<NonNullable<AntigravityHarnessOptions['onReady']>>[0]
  let started!:()=>void
  const began=new Promise<void>(resolve=>{started=resolve})
  const work=runAntigravityHarness({id:'bound-guard',cwd:root,prompt:'WAIT_FOR_STEER initial task',sessionFile:join(root,'session.jsonl')}, {
    onReady: value=>{send=value},onEvent:event=>{if(event.type==='tool_execution_start')started()},
  }, {agy,brainDir,settings:{...ANTIGRAVITY_DEFAULTS,model:'gemini-4-neon',effort:'high',permissions:'all'},title:'Fixture only',directions:'',ask:async()=>null,durable:true,kept})
  try {
    await began
    const first=send('FIRST accepted steering',undefined,'steer')
    await waitForLog(logFile,lines=>lines.some(row=>row.type==='request'&&row.text?.includes('FIRST accepted steering')===true))
    let current=true,checks=0
    const late=send('STALE never submit this',undefined,'steer',()=>{checks++;if(!current)throw Object.assign(Error('Selected dispatch was replaced.'),{code:'CHAT_STALE'})})
    // The first request is still awaiting its fake ACP handoff. The second entered the adapter, but cannot write yet.
    current=false
    await assert.rejects(late,(error:unknown)=>Boolean(error&&typeof error==='object'&&'code' in error&&error.code==='CHAT_STALE'))
    assert.equal(checks,2)
    assert.deepEqual(await first,{disposition:'queued'})
    assert.equal((await work).status,'completed')
    assert.equal(records(logFile).some(row=>row.type==='request'&&row.text?.includes('STALE never submit this')),false)
  } finally {
    await work.catch(()=>{});kept.closeAll();rmSync(root,{recursive:true,force:true})
  }
})
