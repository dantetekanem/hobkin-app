import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { HobkinApplication } from '../src/cli/application.mjs';
import { addMemory, changeMemory, publicMemoryLineOffers, supersedeMemory } from '../src/cli/memories.mjs';
import { memoryList, memorySave, memoryUndo } from '../src/cli/memory-window.mjs';
import { fakePi } from './helpers/pi-session.mjs';

async function open(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-memory-chat-')));
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  config.main.model = 'fixture/local';
  config.background.model = 'fixture/check';
  atomicJson(join(root, 'config.json'), config);
  const app = await HobkinApplication.open(root, { createMain: fakePi(root).createMain, intervalMs: 60000,
    runHarness: async () => ({ status: 'failed', cost: null, error: 'Not in this test.' }) });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, app };
}

const memoryLines = view => view.messages.filter(message => message.memory);

test('a memory an agent changes gets one quiet line in Chat with the change to undo, and one the user changes in the window gets none', async t => {
  const { root, app } = await open(t);
  const main = app.memoryKeeper({ kind: 'main' });
  const added = await main.remember({ action: 'add', name: 'car-insurance', kind: 'date', description: 'Car insurance renews every March 3' });
  const durable = app.memoryKeeper({ kind: 'hobkin', id: 'a1b2c3d4', title: 'Trip planner' });
  await durable.remember({ action: 'change', name: 'car-insurance', text: 'Bring it up two weeks before.' });
  let lines = memoryLines(await app.refresh());
  assert.deepEqual(lines.map(({ role, tone, content, memory }) => [role, tone, content, memory.name, memory.did]), [
    ['notice', 'quiet', 'hobkin remembered: Car insurance renews every March 3', 'car-insurance', 'added'],
    ['notice', 'quiet', 'Trip planner changed: Car insurance renews every March 3', 'car-insurance', 'changed'],
  ]);
  assert.equal(lines[0].memory.change, added.change);
  assert.equal(memoryLines(await app.refresh()).length, 2, 'each line is posted once');

  assert.deepEqual(memoryUndo(root, { change: lines[1].memory.change }), { ok: true }, "the line's change is what Undo takes");
  memorySave(root, { description: 'Prefers trains', kind: 'preference' });
  lines = memoryLines(await app.refresh());
  assert.equal(lines.length, 2, 'the window says its own changes itself');
  assert.equal(memoryList(root).memories.length, 2);
});

test("the snapshot's memoriesStamp moves when a memory or the right-now list changes", async t => {
  const { root, app } = await open(t);
  const before = (await app.refresh()).memoriesStamp;
  assert.match(before, /^[0-9a-f]{16}$/);
  assert.equal((await app.refresh()).memoriesStamp, before);
  memorySave(root, { description: 'Prefers trains', kind: 'preference' });
  const after = (await app.refresh()).memoriesStamp;
  assert.notEqual(after, before);
});

test('the main chat keeping a memory another session handed over says it was kept and that every agent reads it now, and a change still says changed', async t => {
  const { root, app } = await open(t);
  // Saved by hobkin remember from another session, not kept yet, and heard by the main chat with the user's message.
  addMemory(root, { name: 'trains', kind: 'preference', description: 'Prefers trains under 600 km' }, { by: { kind: 'outside', title: 'Claude Code' }, unconfirmed: true });
  mkdirSync(join(root, 'runtime'), { recursive: true });
  appendFileSync(join(root, 'runtime', 'inbox.jsonl'), `${JSON.stringify({ id: 'r1', kind: 'memory', text: 'Prefers trains under 600 km', from: 'Claude Code', memory: 'trains', heard: true })}\n`);
  const main = app.memoryKeeper({ kind: 'main' });

  await main.remember({ action: 'keep', name: 'trains' });
  await main.remember({ action: 'change', name: 'trains', text: 'Unless it is overnight.' });

  const lines = memoryLines(await app.refresh());
  assert.deepEqual(lines.map(({ content, memory }) => [content, memory.did]), [
    ['hobkin kept: Prefers trains under 600 km. Every agent hobkin runs reads it now.', 'changed'],
    ['hobkin changed: Prefers trains under 600 km', 'changed'],
  ]);
});

test('native memory-line offers expose only current changes positively proved public', async t => {
  const { root } = await open(t);
  let now = Date.parse('2026-01-01T00:00:00Z');
  const tick = () => (now += 1000);
  const add = (name, description, fields = {}, actor = {}) => addMemory(root, {
    name, kind: 'project', description, ...fields,
  }, { by: { kind: 'user' }, now: tick(), ...actor });
  const line = ({ name, change, did }) => ({ role: 'notice', tone: 'quiet', content: `Changed ${name}`, memory: { name, change, did } });

  const eligible = add('public-plan', 'Blue lanterns mark the Tuesday reading circle');
  const superseded = add('old-plan', 'Copper compass guides the winter packing list');
  add('replacement-plan', 'Amber notebook records the spring packing list');
  supersedeMemory(root, 'old-plan', { supersededBy: 'replacement-plan' }, { by: { kind: 'user' }, now: tick() });

  const legacy = add('legacy-note', 'Quiet observatory keeps a record of meteor showers');
  const changesPath = join(root, 'memories', 'changes.jsonl');
  const records = readFileSync(changesPath, 'utf8').trimEnd().split('\n').map(source => JSON.parse(source));
  const legacyRecord = records.find(record => record.id === legacy.change);
  delete legacyRecord.windowPublic;
  writeFileSync(changesPath, `${records.map(record => JSON.stringify(record)).join('\n')}\n`);

  const privateMemory = add('private-note', 'Violet key belongs in the locked drawer', { private: true });
  const unconfirmed = add('unconfirmed-note', 'Silver kite waits by the northern window', {}, { unconfirmed: true });

  add('public-to-private', 'Canvas map marks the west garden gate');
  const privateTransition = changeMemory(root, 'public-to-private', { private: true }, { by: { kind: 'user' }, now: tick() });
  add('private-to-public', 'Granite bowl stands beside the studio entrance', { private: true });
  const publicTransition = changeMemory(root, 'private-to-public', { private: false }, { by: { kind: 'user' }, now: tick() });

  const stamp = '0123456789abcdef';
  const input = [
    { role: 'user', content: 'A non-memory message stays unchanged.' },
    line({ name: 'public-plan', change: eligible.change, did: 'added' }),
    line({ name: 'old-plan', change: superseded.change, did: 'added' }),
    line({ name: 'legacy-note', change: legacy.change, did: 'added' }),
    line({ name: 'private-note', change: privateMemory.change, did: 'added' }),
    line({ name: 'unconfirmed-note', change: unconfirmed.change, did: 'added' }),
    line({ name: 'public-to-private', change: privateTransition.change, did: 'changed' }),
    line({ name: 'private-to-public', change: publicTransition.change, did: 'changed' }),
  ];
  const actual = publicMemoryLineOffers(root, input, stamp, now);
  assert.deepEqual(actual, [
    input[0],
    { ...input[1], memory: { ...input[1].memory, windowOffer: stamp } },
    ...input.slice(2),
  ]);
});
