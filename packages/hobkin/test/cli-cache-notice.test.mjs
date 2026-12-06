import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { cacheNoticeExtension } from '../src/cli/cache-notice-extension.mjs';
import { JobActivity } from '../src/cli/job-activity.mjs';
import { runSteps } from '../src/cli/run-steps.mjs';
import { isolatePiHome } from './helpers/pi-session.mjs';

const model = {
  id: 'local', name: 'Synthetic', provider: 'fixture', api: 'openai-completions', baseUrl: 'https://invalid.test',
  reasoning: false, input: ['text'], contextWindow: 64000, maxTokens: 2048,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

for (const enabled of [true, false]) test(`Pi cache miss in live and saved activity, notices enabled=${enabled}`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-notice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  isolatePiHome(t, dir);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ notices: { cacheMisses: enabled } }));
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalExtensionPaths: [cacheNoticeExtension] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null,
    modelsStorePath: join(dir, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  modelRuntime.getModel = () => model;
  modelRuntime.checkAuth = async () => ({ available: true });
  const sessionManager = SessionManager.create(dir, dir);
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, model, modelRuntime, sessionManager, settingsManager, resourceLoader });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  const feed = new JobActivity();
  session.subscribe(event => feed.accept(event));

  for (const cacheRead of [25_000, 24_000, 0]) {
    session.agent.streamFunction = () => {
      const stream = createAssistantMessageEventStream();
      const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
        content: [{ type: 'text', text: 'Done.' }], stopReason: 'stop', usage: { input: 25_000 - cacheRead, output: 1,
          cacheRead, cacheWrite: 0, totalTokens: 25_001, cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 } } };
      queueMicrotask(() => { stream.push({ type: 'done', reason: 'stop', message }); stream.end(); });
      return stream;
    };
    await session.prompt('Test response.');
  }
  const notices = entries => entries.filter(entry => entry.kind === 'notice').map(entry => entry.text);
  const expected = enabled ? ['Cache miss: 25,000 tokens re-billed.'] : [];
  assert.deepEqual(notices(feed.snapshot()), expected);
  assert.deepEqual(notices(runSteps(sessionManager.getSessionFile())), expected);
});
