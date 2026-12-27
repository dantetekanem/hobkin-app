import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { activityEvent } from '../src/cli/pi-activity.mjs';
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
