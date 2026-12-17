import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deepFreeze } from '../src/cli/file-version.mjs';
import { durableImages } from '../src/cli/hobkin-images.mjs';
import { Hobkins } from '../src/cli/hobkins.mjs';

const id = 'a1b2c3d4';
const at = ms => new Date(ms).toISOString();
const turn = (n, start, end) => ({
  id: `hobkin:${id}:${n}`, harness: 'pi', hobkin: { id, turn: n, asked: 'Look' },
  startedAt: at(start), ...(end === undefined ? { status: 'running' } : { status: 'completed', finishedAt: at(end) }),
});
const image = data => ({ type: 'image', mimeType: 'image/png', data });
const entry = (key, parentId, timestamp, text = 'Look') => ({
  type: 'message', id: key, parentId,
  message: { role: 'user', timestamp, content: [{ type: 'text', text }, image(key)] },
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-read-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'hobkins'));
  const save = (entries, suffix = '') => {
    const lines = [{ type: 'session', version: 3, id }, ...entries].map(row => JSON.stringify(row));
    writeFileSync(join(root, 'hobkins', `${id}${suffix}.jsonl`), lines.join('\n') + '\n');
  };
  return { root, save };
}

test('a conversation and its images read the current document, copying only the answer', async t => {
  const { root, save } = fixture(t);
  save([entry('original', null, 1)]);
  const run = turn(1, 0, 2);
  run.hobkin.from = { kind: 'user' };
  run.notes = [{ noteId: 'a', text: 'Original' }];
  const record = { id, state: 'waiting', turns: 1, title: 'First', engine: { kind: 'tier', tier: 'mid' } };
  let doc = deepFreeze({ hobkins: { [id]: record }, runs: { [run.id]: run, other: { id: 'other', kind: 'main' } } });
  const runtime = { document: async () => doc, state: async () => structuredClone(doc) };
  const copies = t.mock.method(runtime, 'state');
  const chats = new Hobkins({ root, runtime });
  const result = await chats.read(id);
  assert.equal(result.turns.length, 1);
  result.turns[0].notes[0].text = 'Edited';
  result.turns[0].from.kind = 'main';
  result.hobkin.engine.tier = 'fast';
  assert.equal(result.turns[0].images, 1);
  assert.deepEqual(await chats.image(id, run.id, 'asked', 0), image('original'));
  doc = deepFreeze({ ...doc, hobkins: { [id]: { ...record, title: 'Second' } } });
  const fresh = await chats.read(id);
  assert.equal(fresh.hobkin.title, 'Second');
  assert.equal(fresh.hobkin.engine.tier, 'mid');
  assert.equal(fresh.turns[0].notes[0].text, 'Original');
  assert.equal(fresh.turns[0].from.kind, 'user');
  assert.equal(copies.mock.callCount(), 0);
  delete runtime.document;
  assert.deepEqual(await chats.read(id), fresh, 'older runtimes still supply a private state copy');
});

test('a text-only session needs no JSON parsing, but an escaped image type still counts', t => {
  const { root, save } = fixture(t);
  const run = turn(1, 0, 2);
  const row = entry('one', null, 1);
  row.message.content.pop();
  save([row]);
  const parse = t.mock.method(JSON, 'parse');
  const rows = durableImages(root, [run]);
  assert.equal(parse.mock.callCount(), 0);
  assert.equal(rows.size, 0);
  const escaped = JSON.stringify(entry('two', null, 1)).replace('"image"', '"\\u0069mage"');
  writeFileSync(join(root, 'hobkins', `${id}.jsonl`), `{"type":"session"}\n${escaped}\n`);
  assert.deepEqual(durableImages(root, [run]).get(`${run.id}:asked`), [image('two')]);
});

test('image matching reads each turn boundary once, not once per other turn', t => {
  const { root, save } = fixture(t);
  const runs = Array.from({ length: 40 }, (_, n) => turn(n + 1, n * 10, n * 10 + 9));
  save(runs.map((run, n) => entry(run.id, runs[n - 1]?.id ?? null, n * 10)));
  const parse = t.mock.method(Date, 'parse');
  const rows = durableImages(root, runs);
  assert.equal(rows.size, runs.length);
  assert.ok(parse.mock.callCount() <= 2 * runs.length, 'one start and one end per turn');
  for (const run of runs) assert.deepEqual(rows.get(`${run.id}:asked`), [image(run.id)]);
});

test('only unique owners on the selected branch get images, in branch order and within their own session', t => {
  const { root, save } = fixture(t);
  const first = turn(1, 0, 10), next = turn(2, 10, 30), nested = turn(3, 12, 18), open = turn(4, 32);
  const project = turn(5, 0, 40);
  project.hobkin.projectSessionTurn = 5;
  open.notes = [{ noteId: 'n', text: 'More', images: 1 }];
  save([
    entry('shared', null, 10), entry('overlap', 'shared', 14), entry('abandoned', 'overlap', 19),
    entry('opening', 'overlap', 22), entry('earlier-clock', 'opening', 20),
    entry('working', 'earlier-clock', 35), entry('note', 'working', 33, '[hobkin-note:n]\nMore'),
  ]);
  save([entry('project', null, 10)], '-5');
  const rows = durableImages(root, [open, next, first, nested, project]);
  assert.deepEqual(rows, new Map([
    [`${open.id}:asked`, [image('working')]], [`${open.id}:n`, [image('note')]],
    [`${next.id}:asked`, [image('opening')]], [`${project.id}:asked`, [image('project')]],
  ]));
});
