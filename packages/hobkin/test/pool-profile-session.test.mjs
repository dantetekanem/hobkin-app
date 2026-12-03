import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId, newJobId } from '../src/cli/pool/protocol.mjs';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { runProfileSession } from '../src/cli/pool/profile-session.mjs';
import { workspaceTools } from '../src/cli/pool/profile-tools.mjs';

function scratch(t) {
  const base = mkdtempSync(join(tmpdir(), 'hobkin-pi-profile-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

// The actual SDK and its JSONL session run; only the provider's token stream is replaced. No account or network.
async function fixtureRuntime(folder, reply) {
  const runtime = await ModelRuntime.create({ authPath: join(folder, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  await runtime.setRuntimeApiKey('openai', 'fixture-only');
  runtime.streamSimple = (model, context) => {
    const stream = createAssistantMessageEventStream();
    const replyPart = reply(context), part = typeof replyPart === 'string' ? { type: 'text', text: replyPart } : replyPart;
    const stopReason = part.type === 'toolCall' ? 'toolUse' : 'stop';
    const message = { role: 'assistant', content: [part], api: model.api, provider: model.provider, model: model.id,
      usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason, timestamp: Date.now() };
    stream.push({ type: 'done', reason: stopReason, message }); stream.end(); return stream;
  };
  return runtime;
}

test('successive worker turns resume the same Pi history and workspace; an empty or lost session never creates a phantom turn', async t => {
  const folder = scratch(t), workspace = join(folder, 'workspace'), sessionFile = join(folder, 'session.jsonl');
  mkdirSync(workspace);
  mkdirSync(join(workspace, '.pi', 'extensions'), { recursive: true });
  writeFileSync(join(workspace, '.pi/extensions/unwanted.ts'), 'throw Error("unexpected project extension");');
  writeFileSync(join(workspace, 'AGENTS.md'), 'ambient_project_instructions');
  const job = { id: newJobId(), profile: { kind: 'durable-chat-v1', turn: 1, thread: newId(), relativeCwd: '.' }, model: 'openai/gpt-4.1', effort: 'off' };
  const first = await runProfileSession({ cwd: workspace, workspace, job, brief: 'first unique word: copper', sessionFile,
    modelRuntime: await fixtureRuntime(folder, ctx => { assert.doesNotMatch(JSON.stringify(ctx), /ambient_project_instructions/); return 'first answer: moss'; }) });
  assert.equal(first.text, 'first answer: moss');
  const writer = workspaceTools(workspace, workspace).find(tool => tool.name === 'workspace_write');
  await writer.execute('id', { path: 'first.txt', content: 'worker change' });
  job.profile.turn = 2;
  const next = { cwd: workspace, workspace, job, previousSessionId: first.sessionId, sessionFile, brief: 'recall previous answer',
    modelRuntime: await fixtureRuntime(folder, ctx => {
      assert.match(JSON.stringify(ctx.messages), /copper/); assert.match(JSON.stringify(ctx.messages), /first answer: moss/);
      return readFileSync(join(workspace, 'first.txt'), 'utf8');
    }) };
  const second = await runProfileSession(next);
  assert.equal(second.text, 'worker change'); assert.equal(second.sessionId, first.sessionId);
  writeFileSync(sessionFile, '');
  await assert.rejects(() => runProfileSession(next), /session/i);
  rmSync(sessionFile);
  await assert.rejects(() => runProfileSession(next), /session/i);
  assert.equal(existsSync(sessionFile), false);
});

test('only test chat adds the isolated project tool to the SDK session', async t => {
  const folder = scratch(t), workspace = join(folder, 'checks'); mkdirSync(workspace);
  const job = { id: newJobId(), profile: { kind: 'test-chat-v1', turn: 1, thread: newId(), relativeCwd: '.', workspaceName: 'checks', source: 'empty' },
    model: 'openai/gpt-4.1', effort: 'off', testImage: 'sha256:' + 'd'.repeat(64) };
  const sessionFile = join(folder, 'session.jsonl');
  await runProfileSession({ cwd: workspace, workspace, job, brief: 'What tools can you use?', sessionFile,
    authorizePrompt() {}, modelRuntime: await fixtureRuntime(folder, () => 'Listed.') });
  const lines = readFileSync(sessionFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(lines.flatMap(line => line.message?.toolsAdded?.map(tool => tool.name) ?? []).sort(), ['project_test', 'workspace_list', 'workspace_read', 'workspace_write']);
});

test('the returned chat contains the actual test exits and output even when the model omits them', async t => {
  const folder = scratch(t), workspace = join(folder, 'checks'); mkdirSync(workspace);
  const job = { profile: { kind: 'test-chat-v1', turn: 1, relativeCwd: '.', workspaceName: 'checks', source: 'empty' }, model: 'openai/gpt-4.1', effort: 'off' };
  const argv = [];
  const modelRuntime = await fixtureRuntime(folder, ({ messages }) => {
    const n = messages.filter(message => message.role === 'toolResult').length;
    return n === 2 ? 'Finished the checks.' : { type: 'toolCall', name: 'project_test', id: `test-${n}`, arguments: { argv: ['bun', 'test', n ? 'b' : 'a'] } };
  });
  const { text } = await runProfileSession({ workspace, cwd: workspace, job, modelRuntime, brief: 'Run both checks.',
    sessionFile: join(folder, 'session.jsonl'), authorizePrompt() {} }, async request => {
    argv.push(request.argv);
    return argv.length === 1 ? { exitCode: 0, stdout: 'first passed', stderr: '' } : { exitCode: 1, stdout: '', stderr: 'expected four, got three' };
  });
  assert.deepEqual(argv, [['bun', 'test', 'a'], ['bun', 'test', 'b']]);
  assert.match(text, /Finished the checks\./);
  assert.match(text, /exit 0[\s\S]*first passed[\s\S]*exit 1[\s\S]*expected four, got three/);
});

test('worker file tools reject traversal, symlink and git metadata access without offering a shell', async t => {
  const base = scratch(t), workspace = join(base, 'workspace'); mkdirSync(workspace);
  writeFileSync(join(base, 'secret'), 'private'); symlinkSync(base, join(workspace, 'outside'));
  const tools = workspaceTools(workspace, workspace);
  assert.deepEqual(tools.map(item => item.name).sort(), ['workspace_list', 'workspace_read', 'workspace_write']);
  for (const tool of tools) {
    for (const path of ['../secret', 'outside/secret', '.git/config', '/etc/passwd']) {
      await assert.rejects(async () => tool.execute('id', { path, content: 'x' }));
    }
  }
  assert.equal(readFileSync(join(base, 'secret'), 'utf8'), 'private');
  const write = workspaceTools(workspace, workspace, ['owned', '_specs/trail.md']).find(tool => tool.name === 'workspace_write');
  await write.execute('id', { path: 'owned/new.txt', content: 'packet' });
  for (const path of ['owned-other/new.txt', 'Owned/new.txt', '_specs/other.md']) {
    await assert.rejects(() => write.execute('id', { path, content: 'denied' }), /owned paths/);
  }
});
