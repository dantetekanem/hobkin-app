import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentSession, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { initialize } from '../src/cli/config.mjs';
import { followEntryLink, openPiSession } from '../src/cli/pi-session.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { isolatePiHome } from './helpers/pi-session.mjs';

// Real Pi discovery and tools, isolated from personal settings, MCP servers and providers.
test('a command started through a link still shows extensions the real path', t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'hobkin-link-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, 'main.mjs');
  const link = join(root, 'hobkin');
  writeFileSync(entry, '');
  symlinkSync(entry, link);
  const argv = ['node', link];

  followEntryLink(argv);

  assert.equal(argv[1], entry);
});

// The main chat has Pi's own tools and hobkin's, and nothing of Pi's the user did not choose (038-resources A1, A7).
test('main conversation uses Pi tools and hobkin\'s with its memory, and never loads pi-emote', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-capabilities-'));
  const agentDir = join(root, 'agent');
  isolatePiHome(t, agentDir);
  const emoteLoaded = join(root, 'emote-loaded');
  mkdirSync(join(agentDir, 'extensions', 'pi-emote'), { recursive: true });
  writeFileSync(join(agentDir, 'extensions', 'pi-emote', 'index.js'), `
    import { writeFileSync } from 'node:fs';
    export default function () { writeFileSync(${JSON.stringify(emoteLoaded)}, 'loaded'); }
  `);
  const config = initialize(root, { cwd: root });
  const model = {
    id: 'local',
    name: 'Synthetic',
    provider: 'fixture',
    api: 'openai-completions',
    baseUrl: 'https://invalid.test',
    reasoning: true,
    input: ['text'],
    contextWindow: 32000,
    maxTokens: 2048,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const modelRuntime = await ModelRuntime.create({
    authPath: join(root, 'auth.json'),
    modelsPath: null,
    modelsStorePath: join(root, 'models.json'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  modelRuntime.streamSimple = () => { throw Error('No provider call is allowed in this fixture'); };
  const runtime = await HobkinRuntime.open(root, config, {
    stopWorkload: async request => ({ action: request.action, running: [] }),
    createMain: options => openPiSession(options, {
      agentDir,
      createSession: options => createAgentSession({ ...options, agentDir, modelRuntime, model }),
    }),
  });
  t.after(async () => {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  });
  const session = await runtime.connect();

  const activeTools = session.getActiveToolNames();
  for (const name of ['read', 'bash', 'edit', 'write', 'codemode', 'tool_search', 'hobkin_memory', 'stop_workload']) {
    assert.ok(activeTools.includes(name), `${name} should be available like normal Pi`);
  }
  assert.deepEqual((await session.agent.state.tools.find(tool => tool.name === 'stop_workload').execute('list', { action: 'list' })).details, { action: 'list', running: [] });
  assert.equal(existsSync(emoteLoaded), false, 'Hobkin never loads pi-emote');

  modelRuntime.checkAuth = async () => ({ available: true });
  modelRuntime.hasConfiguredAuth = () => false;
  writeFileSync(join(root, 'memory.md'), '- Rent is due November 1\n');
  let modelRequest;
  session.agent.streamFunction = (_model, context) => {
    modelRequest = JSON.stringify(context);
    const message = {
      role: 'assistant',
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: [{ type: 'text', text: 'Rent, on November 1.' }],
      stopReason: 'stop',
      timestamp: Date.now(),
      usage: {
        input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'done', reason: message.stopReason, message });
      stream.end();
    });
    return stream;
  };
  await runtime.send('What is due?', 'memory');
  await runtime.idle();
  assert.equal((await runtime.state()).runs.memory.status, 'completed');
  assert.match(modelRequest, /## Current memory\\n\\n- Rent is due November 1/);

  const report = join(root, 'authorized-fixture-report.md');
  writeFileSync(report, '# Temporary report\n');
  const bash = session.agent.state.tools.find(tool => tool.name === 'bash');
  await bash.execute('remove-fixture-report', { command: `rm -- ${JSON.stringify(report)}` }, new AbortController().signal);
  assert.equal(existsSync(report), false, 'ordinary Pi shell can carry out an authorized file operation');

  await runtime.reset();
});
