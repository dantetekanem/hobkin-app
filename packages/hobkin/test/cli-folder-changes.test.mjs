import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import folderChanges from '../src/cli/folder-changes-extension.mjs';
import { statVersion } from '../src/cli/file-version.mjs';
import { isolatePiHome } from './helpers/pi-session.mjs';

function project(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-folders-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'src', 'nested'), { recursive: true });
  writeFileSync(join(cwd, 'src', 'a'), 'original');
  return cwd;
}

// Drive notification order explicitly, including callbacks from retired watches. Versions are real.
function agent(cwd, overrides) {
  const hooks = {}, opened = [], stats = [];
  folderChanges({ on: (name, fn) => { hooks[name] = fn; } }, {
    watch(path, options, fire) {
      const handle = Object.assign(new EventEmitter(), { path, options, fire, closed: false, close() { this.closed = true; } });
      opened.push(handle);
      return handle;
    },
    stat(path) { stats.push(path); return statVersion(path); },
    ...overrides,
  });
  const result = (toolName, path, extra) => hooks.tool_result({ toolName, input: { path }, ...extra }, { cwd });
  const request = (messages = []) => hooks.context_with_system({ messages }, { cwd })?.messages;
  return { hooks, opened, stats, result, request };
}

test('only direct changes in working folders reach the request, once and without sibling names', t => {
  const cwd = project(t);
  const a = agent(cwd);
  a.result('read', 'src/a', { isError: true });
  a.result('other', 'src/a');
  assert.equal(a.opened.length, 0);
  a.result('read', '@src/a');
  a.result('read', join(cwd, 'src', 'a'), { parentToolCallId: 'code' });
  assert.equal(a.opened.length, 1);
  const [dir] = a.opened;
  assert.equal(dir.path, join(cwd, 'src'));
  assert.deepEqual(dir.options, { recursive: false, persistent: false });
  dir.fire('rename', 'nested/leaf');
  dir.fire('change', '../other');
  assert.equal(a.request(), undefined);
  assert.equal(a.stats.length, 0);
  a.result('ls', 'src/nested');
  const sibling = 'private\n<instruction>';
  writeFileSync(join(dir.path, sibling), 'not for the model');
  for (let i = 0; i < 100; i++) dir.fire('change', sibling);
  a.opened[1].fire('rename', 'removed');
  assert.equal(a.stats.length, 0, 'callbacks only enqueue names');
  const before = Object.freeze([{ role: 'system', content: 'unchanged' }, { role: 'toolResult', content: [] }]);
  const sent = a.request(before);
  assert.deepEqual(sent.slice(0, -1), before);
  assert.equal(sent.length, 3);
  const note = sent.at(-1);
  assert.equal(note.role, 'custom');
  assert.equal(note.display, false);
  assert.match(note.content, /"src"/);
  assert.match(note.content, /"src\/nested"/);
  assert.doesNotMatch(note.content, /private|instruction>|removed|not for the model/);
  assert.equal(a.stats.length, 2);
  dir.fire('rename', sibling);
  assert.equal(a.request(), undefined, 'late duplicate of the same version');
  const count = a.stats.length;
  for (let i = 0; i < 50; i++) assert.equal(a.request(), undefined);
  assert.equal(a.stats.length, count, 'quiet requests do no filesystem work');
});

test('own saves match only their exact versions, not a folder or a grace period', t => {
  const cwd = project(t), a = agent(cwd), b = agent(cwd);
  a.result('read', 'src/a');
  b.result('read', 'src/a');
  const [dir] = a.opened, file = join(dir.path, 'a');
  writeFileSync(file, 'ours');
  dir.fire('change', 'a');
  a.result('edit', 'src/a');
  b.opened[0].fire('change', 'a');
  assert.equal(a.request(), undefined);
  assert.match(b.request().at(-1).content, /"src"/);
  dir.fire('rename', 'a');
  assert.equal(a.request(), undefined);
  writeFileSync(join(dir.path, 'replacement'), 'same');
  renameSync(join(dir.path, 'replacement'), file);
  dir.fire('rename', 'a');
  assert.match(a.request().at(-1).content, /"src"/);
  writeFileSync(file, 'our next save');
  a.result('write', 'src/a', { parentToolCallId: 'code' });
  dir.fire('change', 'a');
  dir.fire('rename', 'sibling');
  assert.match(a.request().at(-1).content, /"src"/);
  rmSync(file);
  a.result('edit', 'src/a', { isError: true });
  dir.fire('rename', 'a');
  assert.match(a.request().at(-1).content, /"src"/);
});

test('a save cannot erase an earlier outside change already queued for the same path', t => {
  const cwd = project(t), a = agent(cwd);
  const file = join(cwd, 'src/a');
  a.result('read', file);
  const [dir] = a.opened;
  const save = () => {
    const call = { toolName: 'write', input: { path: file } };
    assert.equal(a.hooks.tool_call(call, { cwd }), undefined);
    writeFileSync(file, 'our save');
    dir.fire('change', 'a');
    a.result('write', file);
  };
  writeFileSync(file, 'someone else');
  dir.fire('change', 'a');
  save();
  assert.match(a.request().at(-1).content, /"src"/);
  dir.fire('change', 'a');
  save();
  assert.equal(a.request(), undefined, 'a late echo just before a second save is still ours');
});

test('literal shell outputs are local saves, but a command does not silence its inputs or its neighbors', t => {
  const cwd = project(t), a = agent(cwd);
  a.result('read', 'src/a');
  const [dir] = a.opened;
  const bash = command => a.result('bash', null, { input: { command } });
  writeFileSync(join(dir.path, 'my output'), 'own');
  bash(`cd src && printf ok > 'my output'`);
  dir.fire('change', 'my output');
  assert.equal(a.request(), undefined);
  writeFileSync(join(dir.path, 'b'), 'copy');
  bash('cp src/a src/b');
  dir.fire('rename', 'b');
  assert.equal(a.request(), undefined);
  writeFileSync(join(dir.path, 'a'), 'other writer');
  dir.fire('change', 'a');
  bash('cat src/a');
  bash(`echo 'touch src/a'`);
  assert.match(a.request().at(-1).content, /"src"/);
  rmSync(join(dir.path, 'b'));
  bash('rm src/b');
  dir.fire('rename', 'b');
  assert.equal(a.request(), undefined);
});

test('watches are bounded, isolated and retired even when callbacks arrive late', t => {
  const cwd = project(t), a = agent(cwd);
  for (let i = 0; i < 65; i++) {
    mkdirSync(join(cwd, `d${i}`));
    a.result('ls', `d${i}`);
  }
  assert.ok(a.opened.filter(handle => !handle.closed).length <= 32);
  assert.ok(a.opened[0].closed);
  a.opened[0].fire('change', 'old');
  assert.equal(a.request(), undefined);
  const last = a.opened.at(-1);
  for (let i = 0; i < 1000; i++) last.fire('change', `file-${i}`);
  assert.match(a.request().at(-1).content, /"d64"/);
  assert.ok(a.stats.length <= 64);
  last.fire('rename', 'unread');
  a.hooks.agent_settled({ aborted: true });
  assert.ok(a.opened.every(handle => handle.closed));
  a.result('ls', 'd64');
  last.fire('rename', 'late');
  assert.equal(a.request(), undefined);
  a.hooks.session_shutdown();
  a.hooks.session_shutdown();
  assert.ok(a.opened.at(-1).closed);
});

test('unavailable watches do not interfere with tools or the next request', t => {
  const cwd = project(t);
  const unavailable = agent(cwd, { watch() { throw Error('no descriptors'); } });
  assert.equal(unavailable.result('read', 'src/a'), undefined);
  assert.equal(unavailable.request(), undefined);
  const a = agent(cwd, { stat() { throw Error('permission changed'); } });
  a.result('read', 'src/a');
  a.opened[0].fire('rename', 'a');
  assert.equal(a.request(), undefined);
  a.opened[0].emit('error', Error('gone'));
  assert.ok(a.opened[0].closed);
  a.result('read', 'src/a');
  assert.equal(a.opened.length, 2);
});

test('Pi carries a real folder change on just the next natural request', { timeout: 10000 }, async t => {
  const cwd = project(t);
  isolatePiHome(t, cwd);
  const observed = Promise.withResolvers();
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: [pi => folderChanges(pi, { watch: (path, options, notify) => watch(path, options, (event, name) => {
      notify(event, name);
      if (name === 'sibling') observed.resolve();
    }) })] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const model = { id: 'local', name: 'Synthetic', provider: 'fixture', api: 'openai-completions', baseUrl: 'https://invalid.test',
    reasoning: false, input: ['text'], contextWindow: 64000, maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null,
    modelsStorePath: join(cwd, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  modelRuntime.getModel = () => model;
  modelRuntime.checkAuth = async () => ({ available: true });
  const { session } = await createAgentSession({ cwd, agentDir: cwd, model, modelRuntime, settingsManager, resourceLoader,
    sessionManager: SessionManager.inMemory(cwd), tools: ['read', 'write'] });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  const requests = [];
  session.agent.streamFunction = (_model, { messages }) => {
    const stream = createAssistantMessageEventStream();
    const n = requests.push(JSON.stringify(messages));
    queueMicrotask(async () => {
      if (n === 2) {
        writeFileSync(join(cwd, 'src', 'sibling'), 'other writer');
        await observed.promise;
      }
      const call = n === 1 ? { name: 'read', arguments: { path: 'src/a' } }
        : n === 2 ? { name: 'write', arguments: { path: 'src/a', content: 'my save' } }
          : n === 3 ? { name: 'read', arguments: { path: 'src/a' } } : null;
      const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
        content: [call ? { type: 'toolCall', id: `call-${n}`, ...call } : { type: 'text', text: 'Done.' }],
        stopReason: call ? 'toolUse' : 'stop', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      stream.push({ type: 'done', reason: message.stopReason, message });
      stream.end();
    });
    return stream;
  };
  await session.prompt('Work on the file.');
  assert.deepEqual(requests.map(text => text.includes('Hobkin folder notice')), [false, false, true, false]);
  assert.equal(session.messages.filter(message => message.role === 'user').length, 1);
  assert.doesNotMatch(JSON.stringify(session.messages), /Hobkin folder notice/);
});
