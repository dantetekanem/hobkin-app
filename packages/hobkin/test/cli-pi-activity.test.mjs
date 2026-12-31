import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { handshakeRetryExtension, HANDSHAKE_FAILURE } from '../src/cli/handshake-retry-extension.mjs';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { activityEvent, resolvePiUndici, rewriteUndiciImport } from '../src/cli/pi-activity.mjs';
import { piSdkEntry } from '../src/cli/pi-installation.mjs';
import { startRpcProcess } from '../src/cli/rpc-process.mjs';
import { png } from './helpers/png.mjs';

test('activity omits only tool images, keeping text, errors, original messages and control records intact', () => {
  const picture = Object.freeze({ type: 'image', data: 'AA==', mimeType: 'image/png' });
  const text = { type: 'text', text: 'caption' };
  const content = Object.freeze([picture, text, picture]);
  const result = Object.freeze({ content, structuredContent: picture, details: { calls: [{ name: 'read' }] } });
  const tool = Object.freeze({ role: 'toolResult', content, toolCallId: 'nested', isError: true });
  const user = { role: 'user', content };
  const assistant = { role: 'assistant', content: [text], stopReason: 'stop' };
  const update = { type: 'tool_execution_update', toolCallId: 'nested', partialResult: result };
  assert.deepEqual(activityEvent(update), { ...update, partialResult: { content: [text], details: result.details } });
  const end = { type: 'agent_end', messages: [user, tool, assistant], willRetry: false };
  assert.deepEqual(activityEvent(end), { ...end, messages: [user, { ...tool, content: [text] }, assistant] });
  const turn = { type: 'turn_end', message: assistant, toolResults: [tool] };
  assert.deepEqual(activityEvent(turn), { ...turn, toolResults: [{ ...tool, content: [text] }] });
  for (const event of [{ type: 'message_end', message: user }, { type: 'message_end', message: assistant },
    { type: 'response', data: result }, { type: 'agent_settled', aborted: true }]) assert.equal(activityEvent(event), event);
});

// Real Pi, real nested read and codemode. The local provider asks for the image once,
// then reports what it saw on the next request without sending anything off this machine.
const provider = expected => `
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
export default function(pi) {
  let calls = 0;
  pi.registerProvider('fixture', {
    api: 'fixture', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
    models: [{ id: 'local', name: 'Local', reasoning: false, input: ['text', 'image'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const image = context.messages.findLast(m => m.role === 'toolResult')?.content.find(p => p.type === 'image');
      const part = ++calls === 1
        ? { type: 'toolCall', id: 'outer', name: 'codemode', arguments: { code: 'image(await tools.read({ path: "sample.png" }))' } }
        : { type: 'text', text: calls + ':' + (image?.data === ${JSON.stringify(expected)} ? 'original' : 'changed') };
      const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: [part], timestamp: Date.now(), stopReason: calls === 1 ? 'toolUse' : 'stop',
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      stream.push({ type: 'done', reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });
}`;

test('Pi keeps the tool image for the model and session, not the seven copies in activity JSONL', { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-pi-activity-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const sessionFile = join(cwd, 'session.jsonl');
  const extension = join(cwd, 'provider.mjs');
  const bytes = png(4, 4);
  const data = bytes.toString('base64');
  writeFileSync(extension, provider(data));
  writeFileSync(join(cwd, 'sample.png'), bytes);
  const invocation = buildInvocation({ harness: 'pi', purpose: 'durable', id: 'f094b0ba-036c-4abc-9198-745fd1226765',
    cwd, sessionFile, extensions: [extension, 'builtin:codemode'], model: 'fixture/local', effort: 'off', prompt: 'Test' });
  const records = [];
  const settled = Promise.withResolvers();
  const child = startRpcProcess({ ...invocation, args: [...invocation.args, '--tools', 'read,codemode'], cwd, utility: false,
    env: { HOME: cwd, TMPDIR: cwd, PATH: process.env.PATH, PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: '1', PI_TELEMETRY: '0' },
    onRecord: record => { records.push(record); if (record.type === 'agent_settled') settled.resolve(); },
  });
  try {
    await child.request('prompt', { message: 'Test' });
    await Promise.race([settled.promise, child.closed.then(({ error }) => { throw error; })]);
    const saved = readFileSync(sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line).message);
    assert.equal(saved.find(m => m?.role === 'toolResult')?.content.find(p => p.type === 'image')?.data, data);
    assert.equal(records.findLast(r => r.type === 'message_end').message.content[0].text, '2:original');
    assert.deepEqual(records.filter(r => r.message?.role === 'toolResult').map(r => r.type), ['message_start', 'message_end']);
    assert.deepEqual(records.filter(r => ['turn_end', 'agent_end', 'agent_settled'].includes(r.type)).map(r => r.type),
      ['turn_end', 'turn_end', 'agent_end', 'agent_settled']);
    assert.deepEqual(records.filter(r => r.type === 'tool_execution_end').map(r => [r.toolName, r.isError]), [['read', false], ['codemode', false]]);
    assert.equal(JSON.stringify(records).split(data).length - 1, 0);
    const { messages } = await child.request('get_messages');
    assert.equal(messages.find(m => m.role === 'toolResult').content.find(p => p.type === 'image').data, data);
  } finally {
    await child.shutdown();
  }
});

test('resolvePiUndici resolves the nearest installed undici package and rejects manifest path traversal', t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-pi-undici-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const piIndex = join(root, 'packages/hobkin/node_modules/@earendil-works/pi-coding-agent/dist/index.js');
  const outerUndici = join(root, 'node_modules/undici');
  const innerUndici = join(root, 'packages/hobkin/node_modules/undici');
  mkdirSync(join(root, 'packages/hobkin/node_modules/@earendil-works/pi-coding-agent/dist'), { recursive: true });
  mkdirSync(outerUndici, { recursive: true });
  mkdirSync(innerUndici, { recursive: true });
  writeFileSync(piIndex, '');
  writeFileSync(join(outerUndici, 'package.json'), JSON.stringify({ main: 'index.js' }));
  writeFileSync(join(outerUndici, 'index.js'), 'export const v = "outer";');
  // A traversal main inside the closer package is rejected and falls back cleanly to the valid ancestor.
  writeFileSync(join(innerUndici, 'package.json'), JSON.stringify({ main: '../escape.js' }));
  writeFileSync(join(root, 'packages/hobkin/node_modules/escape.js'), '');
  assert.equal(resolvePiUndici(piIndex), join(outerUndici, 'index.js'));

  writeFileSync(join(innerUndici, 'package.json'), JSON.stringify({ main: 'index.js' }));
  writeFileSync(join(innerUndici, 'index.js'), 'export const v = "inner";');
  assert.equal(resolvePiUndici(piIndex), join(innerUndici, 'index.js'));

  const rewritten = rewriteUndiciImport('import * as undici from "undici";\nexport const x = 1;', join(innerUndici, 'index.js'));
  assert.match(rewritten, /import \* as undici from "file:\/\/.*packages\/hobkin\/node_modules\/undici\/index\.js";/);
  assert.equal(resolvePiUndici(join(tmpdir(), 'nonexistent-pi/dist/index.js')), null);
});

test('pi-activity installs real npm undici for fetch and WebSocket and retries Codex EPROTO once without replaying tools', { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-pi-undici-live-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const sessionFile = join(cwd, 'session.jsonl');
  const extension = join(cwd, 'probe.mjs');
  writeFileSync(join(cwd, 'settings.json'), JSON.stringify({ retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 } }));
  writeFileSync(extension, `
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
export default function(pi) {
  let calls = 0;
  let toolRuns = 0;
  pi.registerTool({
    name: 'probe_once',
    label: 'Probe once',
    description: 'Counts executions and checks undici installation',
    parameters: { type: 'object', properties: {} },
    async execute() {
      toolRuns++;
      const fetchNative = Function.prototype.toString.call(globalThis.fetch).includes('[native code]');
      const wsNative = Function.prototype.toString.call(globalThis.WebSocket).includes('[native code]');
      return { content: [{ type: 'text', text: JSON.stringify({ toolRuns, fetchNative, wsNative }) }], details: {} };
    },
  });
  pi.registerProvider('openai-codex', {
    api: 'openai-codex-responses', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
    models: [{ id: 'local-codex', name: 'Local Codex', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream();
      calls++;
      const base = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      queueMicrotask(() => {
        if (calls === 1) {
          stream.push({ type: 'done', reason: 'toolUse', message: { ...base, stopReason: 'toolUse',
            content: [{ type: 'toolCall', id: 'c1', name: 'probe_once', arguments: {} }] } });
        } else if (calls === 2) {
          stream.push({ type: 'error', reason: 'error', message: undefined,
            error: { ...base, stopReason: 'error', content: [], errorMessage: ${JSON.stringify(HANDSHAKE_FAILURE)} } });
        } else {
          stream.push({ type: 'done', reason: 'stop', message: { ...base, stopReason: 'stop',
            content: [{ type: 'text', text: JSON.stringify({ calls, toolRuns }) }] } });
        }
        stream.end();
      });
      return stream;
    },
  });
}
`);
  const invocation = buildInvocation({
    harness: 'pi', purpose: 'durable', id: '2b56171a-d124-4ef0-991a-45e00cb90001',
    cwd, sessionFile, extensions: [extension, handshakeRetryExtension],
    model: 'openai-codex/local-codex', effort: 'off', prompt: 'Probe',
  });
  const records = [];
  const settled = Promise.withResolvers();
  const child = startRpcProcess({
    ...invocation, cwd, utility: false,
    env: { HOME: cwd, TMPDIR: cwd, PATH: process.env.PATH, PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: '1', PI_TELEMETRY: '0' },
    onRecord: record => { records.push(record); if (record.type === 'agent_settled') settled.resolve(); },
  });
  try {
    await child.request('prompt', { message: 'Probe' });
    await Promise.race([settled.promise, child.closed.then(({ error }) => { throw error; })]);
    const toolOut = JSON.parse(records.find(r => r.type === 'tool_execution_end' && r.toolName === 'probe_once').result.content[0].text);
    assert.deepEqual(toolOut, { toolRuns: 1, fetchNative: false, wsNative: false });
    const finalMsg = records.findLast(r => r.type === 'message_end' && r.message?.role === 'assistant').message;
    assert.equal(finalMsg.stopReason, 'stop');
    assert.deepEqual(JSON.parse(finalMsg.content[0].text), { calls: 3, toolRuns: 1 });
    assert.deepEqual(records.filter(r => r.type === 'auto_retry_start').map(r => r.attempt), [1]);
  } finally {
    await child.shutdown();
  }
});

test('pi-activity starts cleanly and strips tool images when Pi is installed through a symlinked node_modules tree', { timeout: 15000 }, async t => {
  const realPiDir = dirname(dirname(piSdkEntry()));
  const realRuntime = dirname(dirname(dirname(realPiDir)));
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-pi-symlink-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const linkedRuntime = join(cwd, 'runtime');
  mkdirSync(join(linkedRuntime, 'node_modules', '@earendil-works'), { recursive: true });
  symlinkSync(join(realRuntime, 'package.json'), join(linkedRuntime, 'package.json'));
  cpSync(join(realRuntime, 'src'), join(linkedRuntime, 'src'), { recursive: true });
  symlinkSync(realPiDir, join(linkedRuntime, 'node_modules', '@earendil-works', 'pi-coding-agent'), 'dir');
  const sessionFile = join(cwd, 'session.jsonl');
  const extension = join(cwd, 'provider.mjs');
  const bytes = png(4, 4);
  const data = bytes.toString('base64');
  writeFileSync(extension, provider(data));
  writeFileSync(join(cwd, 'sample.png'), bytes);
  const invocation = buildInvocation({
    harness: 'pi', purpose: 'durable', id: 'f094b0ba-036c-4abc-9198-745fd1226766',
    cwd, sessionFile, extensions: [extension, 'builtin:codemode'], model: 'fixture/local', effort: 'off', prompt: 'Test',
  });
  const records = [];
  const settled = Promise.withResolvers();
  const child = startRpcProcess({
    command: invocation.command,
    args: [join(linkedRuntime, 'src/cli/pi-activity.mjs'), ...invocation.args.slice(1), '--tools', 'read,codemode'],
    cwd, utility: false,
    env: { HOME: cwd, TMPDIR: cwd, PATH: process.env.PATH, PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: '1', PI_TELEMETRY: '0' },
    onRecord: record => { records.push(record); if (record.type === 'agent_settled') settled.resolve(); },
  });
  try {
    await child.request('prompt', { message: 'Test' });
    await Promise.race([settled.promise, child.closed.then(({ error }) => { throw error; })]);
    assert.equal(records.findLast(r => r.type === 'message_end').message.content[0].text, '2:original');
    assert.equal(JSON.stringify(records).split(data).length - 1, 0);
  } finally {
    await child.shutdown();
  }
});
