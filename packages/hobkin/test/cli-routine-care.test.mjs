import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carryOutAnswer } from '../src/cli/answer.mjs';
import { openDecisions, recordedDecision } from '../src/cli/decisions.mjs';
import { readActionDecisions } from '../src/cli/pending-read.mjs';

test('old routine reviews retire once without answering, alongside real actions and prior choices', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-routine-care-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'decisions.jsonl');
  const at = '2026-11-10T12:00:00.000Z';
  const review = {
    at, from: 'hobkin', shown: true, question: 'Keep this routine?', tldr: 'Keep this routine?',
    choices: [{ value: 'keep', label: 'Keep' }, { value: 'off', label: 'Turn it off' }],
    answerTo: { kind: 'routines', subject: 'routine', id: 'news' },
  };
  const entries = [
    { ...review, id: 'read', key: 'care:routine:news:7add1f22c81b:unread' },
    { ...review, id: 'quiet', key: 'care:routine:news:quiet' },
    { ...review, id: 'kept', key: 'care:routine:news:old:unread', answer: 'keep', answeredAt: at },
    { ...review, id: 'task', key: 'action:news:quote', answerTo: { kind: 'action', id: 'news' } },
    { ...review, id: 'template', key: 'care:template:news:1', answerTo: { kind: 'routines', subject: 'template', id: 'news' } },
    { ...review, id: 'other', key: 'care:routine:news:approval' },
  ];
  writeFileSync(log, entries.map(entry => JSON.stringify(entry) + '\n').join(''));

  assert.deepEqual(readActionDecisions(root).map(item => item.id), ['task', 'template', 'other']);
  const firstRead = readFileSync(log, 'utf8');
  for (const id of ['read', 'quiet']) {
    const item = recordedDecision(root, id);
    assert.ok(item.retiredAt);
    assert.equal(item.answer, undefined);
    await assert.rejects(carryOutAnswer(root, id, { value: 'off' }), /already answered/);
  }
  assert.deepEqual(recordedDecision(root, 'kept'), entries[2]);
  assert.deepEqual(openDecisions(root).map(item => item.id), ['task', 'template', 'other']);
  assert.equal(readFileSync(log, 'utf8'), firstRead, 'later reads leave the history alone');
});
