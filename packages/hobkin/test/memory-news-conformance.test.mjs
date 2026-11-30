import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keptPrompt } from '../src/cli/prompt-parts.mjs';

const expectedNews = (current, told) => current !== told;

test('memory news stays available until acknowledged, without rewriting the prompt', () => {
  let current = 'v1';
  let told = current;
  const kept = keptPrompt({ memories: () => ({ index: current, entries: [{ name: 'reading', description: current, version: current }] }) });
  assert.equal(kept.memories(), current);
  const check = () => assert.equal(Boolean(kept.news()), expectedNews(current, told));
  check();
  current = 'v2';
  check();
  const pending = kept.news();
  assert.match(pending.text, /reading: v2/);
  assert.equal(kept.memories(), 'v1');
  check(); // no acknowledgment
  current = 'v3';
  pending.told();
  told = 'v2';
  check(); // a later edit is not acknowledged by an older receipt
  kept.news().told();
  told = current;
  check();
  kept.renew();
  assert.equal(kept.memories(), current);
  check();
});

test('news comparator rejects dropping an unacknowledged change', () => {
  assert.throws(() => assert.equal(false, expectedNews('v2', 'v1')));
});
