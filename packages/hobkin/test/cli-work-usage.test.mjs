import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import watchUsage, { watchSubscriptionUsage } from '../src/cli/work/usage-extension.mjs';
import { aheadOfPace, nextPause, openWindows, readingUsage, readSubscription, usageExtension, usageLimitIn, usageWindows, writeSubscription } from '../src/cli/work/usage.mjs';
import { writeJson } from './helpers/work-fixture.mjs';

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const now = Date.parse('2026-06-01T12:00:00Z');

function dataRoot(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-usage-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// A five-hour window that is `elapsed` old, and the week.
const fiveHours = (usedPercent, elapsed = 4 * HOUR) => ({ usedPercent, windowMinutes: 300, resetAt: now + 5 * HOUR - elapsed });
const week = (usedPercent, elapsed = 6 * 24 * HOUR) => ({ usedPercent, windowMinutes: 10080, resetAt: now + 7 * 24 * HOUR - elapsed });

test('with no reading there is nothing to say about the subscription', () => {
  assert.equal(aheadOfPace(null, now), null);
  assert.deepEqual(openWindows(null, now), []);
  assert.deepEqual(usageWindows(null, now), []);
});

test('past 70% of a window is ahead of its pace however late it is, until the window resets', () => {
  assert.equal(aheadOfPace({ primary: fiveHours(69) }, now), null);

  const ahead = aheadOfPace({ primary: fiveHours(70) }, now);

  assert.deepEqual([ahead.label, ahead.usedPercent, Math.round(ahead.elapsedPercent)], ['5h', 70, 80]);
  assert.equal(ahead.until, fiveHours(70).resetAt);
});

test('a window used more than 30 points ahead of its clock is ahead of its pace, until the clock catches up', () => {
  const monday = { secondary: week(45, 24 * HOUR) };

  const ahead = aheadOfPace(monday, now);

  assert.equal(ahead.label, 'week');
  assert.ok(ahead.until > now && ahead.until < monday.secondary.resetAt, 'the clock catches up before the reset');
  assert.equal(aheadOfPace({ secondary: week(45, 26 * HOUR) }, now), null);
});

test('a window that has reset says nothing about now, and neither does an old reading with no reset time', () => {
  assert.equal(aheadOfPace({ primary: { ...fiveHours(95), resetAt: now - 1 } }, now), null);
  assert.equal(aheadOfPace({ at: new Date(now - 2 * HOUR).toISOString(), primary: { usedPercent: 95 } }, now), null);
  assert.ok(aheadOfPace({ at: new Date(now - MINUTE).toISOString(), primary: { usedPercent: 95 } }, now));
});

test('each window says how much is used and how much of its time has gone, and a plan with no five-hour limit reports only its week', () => {
  const [weekly] = usageWindows({ secondary: week(18) }, now);

  assert.deepEqual([weekly.label, weekly.usedPercent, Math.round(weekly.elapsedPercent)], ['week', 18, 86]);
  assert.equal(usageWindows({ secondary: week(18) }, now).length, 1);
});

test('Pi\'s words for a usage limit are understood, and ordinary failures are not', () => {
  const words = [
    'You have hit your ChatGPT usage limit (pro plan). Try again in ~40 min.',
    '429: Too many requests',
    'Rate limit reached for requests',
    'subscription_sharing_usage_limit_exceeded',
    'insufficient_quota',
    'Server requested 7200s retry delay (max: 60s)',
  ];
  for (const text of words) assert.ok(usageLimitIn(text, now), text);

  for (const text of ['terminated', 'Pi did not finish a response (error).', 'The clone is gone.', '', null]) {
    assert.equal(usageLimitIn(text, now), null);
  }
});

test('a usage limit that says when it lifts is believed', () => {
  assert.equal(usageLimitIn('You have hit your ChatGPT usage limit. Try again in ~40 min.', now).retryAt, now + 40 * MINUTE);
  assert.equal(usageLimitIn('Server requested 7200s retry delay (max: 60s)', now).retryAt, now + 2 * HOUR);
  assert.equal(usageLimitIn('Rate limit reached', now).retryAt, null);
});

test('a pause that names no time gets longer each time it fails, and stays within reason', () => {
  const failure = { reason: 'Rate limit reached', retryAt: null };
  const first = nextPause(null, failure, now);
  assert.equal(Date.parse(first.until), now + HOUR / 2);

  const second = nextPause(first, failure, Date.parse(first.until) + 1);
  assert.equal(second.strikes, 2);
  assert.equal(Date.parse(second.until) - Date.parse(second.at), HOUR);

  let pause = second;
  for (let index = 0; index < 10; index++) pause = nextPause(pause, failure, Date.parse(pause.until) + 1);
  assert.equal(Date.parse(pause.until) - Date.parse(pause.at), 6 * HOUR);
});

test('a second agent failing during a pause is the same pause, so Chat hears it once', () => {
  const first = nextPause(null, { reason: 'Rate limit reached', retryAt: now + HOUR }, now);

  const again = nextPause(first, { reason: 'Rate limit reached', retryAt: now + 2 * HOUR }, now + MINUTE);

  assert.equal(again.at, first.at);
  assert.equal(again.strikes, 1);
  assert.equal(Date.parse(again.until), now + 2 * HOUR);
});

test('jobs that name their extensions read usage too, and one a launcher owns is left alone', async () => {
  const calls = [];
  const run = readingUsage(async request => calls.push(request));

  await run({ id: 'named', extensions: ['/chrome/index.ts'] });
  await run({ id: 'launcher' });

  assert.deepEqual(calls[0].extensions, ['/chrome/index.ts', usageExtension]);
  assert.equal(calls[1].extensions, undefined);
});

const piWith = sessionFile => {
  const handlers = {};
  watchUsage({ on: (event, handler) => { handlers[event] = handler; } });
  handlers.session_start({}, { sessionManager: { getSessionFile: () => sessionFile } });
  return handlers;
};

test('the extension keeps what the provider says in its headers, for the owner to read', t => {
  const root = dataRoot(t);
  mkdirSync(join(root, 'jobs'));
  const handlers = piWith(join(root, 'jobs', 'run.jsonl'));

  handlers.after_provider_response({
    status: 200,
    headers: {
      'x-codex-primary-used-percent': '42.5',
      'x-codex-primary-window-minutes': '300',
      'x-codex-primary-reset-at': '1780320000',
      'x-codex-secondary-used-percent': '18',
      'x-codex-secondary-window-minutes': '10080',
      'x-codex-secondary-reset-at': '1780700000',
    },
  });

  const { primary, secondary } = readSubscription(root);
  assert.deepEqual(primary, { usedPercent: 42.5, windowMinutes: 300, resetAt: 1780320000000 });
  assert.deepEqual(secondary, { usedPercent: 18, windowMinutes: 10080, resetAt: 1780700000000 });
});

test('the extension also reads the stream event, the only sign on a WebSocket', t => {
  const root = dataRoot(t);
  mkdirSync(join(root, 'jobs'));
  const handlers = piWith(join(root, 'jobs', 'run.jsonl'));

  handlers.provider_stream_event({
    data: {
      type: 'codex.rate_limits',
      rate_limits: { secondary: { used_percent: 61, window_minutes: 10080, reset_at: 1780700000 } },
    },
  });
  handlers.provider_stream_event({ data: { type: 'response.created' } });

  const reading = readSubscription(root);
  assert.equal(reading.primary, undefined);
  assert.equal(reading.secondary.usedPercent, 61);
  assert.ok(Date.parse(reading.at) > 0);
});

test('other providers say nothing, so an earlier reading stands', t => {
  const root = dataRoot(t);
  mkdirSync(join(root, 'jobs'));
  writeJson(join(root, 'work', 'subscription.json'), { secondary: week(18) });
  const handlers = piWith(join(root, 'jobs', 'run.jsonl'));

  handlers.after_provider_response({ status: 200, headers: { 'content-type': 'text/event-stream' } });

  assert.equal(readSubscription(root).secondary.usedPercent, 18);
});

test('outside a job the extension writes nothing, and it never fails a run', t => {
  const root = dataRoot(t);
  mkdirSync(join(root, 'elsewhere'));
  const handlers = piWith(join(root, 'elsewhere', 'run.jsonl'));
  const event = { status: 200, headers: { 'x-codex-primary-used-percent': '10' } };

  handlers.after_provider_response(event);
  assert.equal(readSubscription(root), null);

  const noFolder = piWith('/nonexistent/jobs/run.jsonl');
  assert.doesNotThrow(() => noFolder.after_provider_response(event));
  assert.throws(() => readFileSync('/nonexistent/work/subscription.json'));
});

test("the extension says what each run's first request is made of, as hashes and sizes, and never changes it", () => {
  const handlers = piWith('/nonexistent/hobkins/run.jsonl');
  const statuses = [];
  const ctx = { ui: { setStatus: (key, text) => statuses.push([key, text]) } };
  const tools = [{ type: 'function', name: 'read', description: 'PRIVATE tool words', parameters: {} }];
  const codex = { instructions: 'PRIVATE instructions', input: [{ role: 'user', content: 'PRIVATE question' }], tools };

  handlers.agent_start({});
  assert.equal(handlers.before_provider_request({ payload: codex }, ctx), undefined, 'the request goes as Pi built it');
  handlers.before_provider_request({ payload: { ...codex, instructions: 'Changed.' } }, ctx);
  handlers.agent_start({});
  handlers.before_provider_request({ payload: { system: [{ type: 'text', text: 'PRIVATE system' }], tools: [] } }, ctx);

  assert.deepEqual(statuses.map(([key]) => key), ['hobkin/prompt', 'hobkin/prompt'], 'one for each run, from its first request');
  const [first, second] = statuses.map(([, text]) => JSON.parse(text));
  assert.match(first.parts.instructions, /^[0-9a-f]{12}$/);
  assert.match(first.parts.tools, /^[0-9a-f]{12}$/);
  assert.deepEqual(first.sizes, { instructions: 'PRIVATE instructions'.length, tools: JSON.stringify(tools).length, toolCount: 1 });
  assert.deepEqual(second.sizes, { instructions: 'PRIVATE system'.length, tools: 2, toolCount: 0 });
  assert.notEqual(second.parts.instructions, first.parts.instructions);
  assert.doesNotMatch(JSON.stringify(statuses), /PRIVATE/);
  assert.doesNotThrow(() => { handlers.agent_start({}); handlers.before_provider_request({ payload: null }, {}); }, 'and it never fails a run');
});

test('usage capture records Codex windows from durable hobkins and main chat sessions, supports limit_window_seconds and mixed-case headers, and stays monotonic', t => {
  const root = dataRoot(t);
  mkdirSync(join(root, 'hobkins'));
  mkdirSync(join(root, 'sessions'));

  // Durable hobkin session captures WebSocket codex.rate_limits using primary_window + limit_window_seconds.
  const durableHandlers = piWith(join(root, 'hobkins', 'abc12345.jsonl'));
  durableHandlers.provider_stream_event({
    data: {
      type: 'codex.rate_limits',
      rate_limits: {
        primary_window: { used_percent: 3, limit_window_seconds: 604800, reset_at: 1780700000 },
      },
    },
  });
  const fromDurable = readSubscription(root);
  assert.deepEqual(fromDurable.primary, { usedPercent: 3, windowMinutes: 10080, resetAt: 1780700000000 });
  assert.equal(fromDurable.secondary, undefined);

  // Main chat session uses watchSubscriptionUsage without emitting prompt facts and parses mixed-case headers.
  const mainHandlers = {};
  watchSubscriptionUsage({ on: (event, handler) => { mainHandlers[event] = handler; } });
  mainHandlers.session_start({}, { sessionManager: { getSessionFile: () => join(root, 'sessions', 'main-1234.jsonl') } });
  mainHandlers.after_provider_response({
    status: 200,
    headers: {
      'X-Codex-Primary-Used-Percent': '15',
      'X-Codex-Primary-Window-Minutes': '300',
      'X-Codex-Primary-Reset-At': '1780320000',
      'X-Codex-Secondary-Used-Percent': '40',
      'X-Codex-Secondary-Window-Minutes': '10080',
      'X-Codex-Secondary-Reset-At': '1780700000',
    },
  });
  const fromMain = readSubscription(root);
  assert.equal(fromMain.primary.usedPercent, 15);
  assert.equal(fromMain.secondary.usedPercent, 40);

  // writeSubscription never clobbers a strictly newer reading already on disk.
  const futureAt = new Date(Date.now() + HOUR).toISOString();
  writeSubscription(root, { at: futureAt, primary: { usedPercent: 1, windowMinutes: 10080, resetAt: 1780700000000 } });
  const kept = writeSubscription(root, { at: new Date(Date.now() - HOUR).toISOString(), primary: { usedPercent: 99, windowMinutes: 10080, resetAt: 1780700000000 } });
  assert.equal(kept.at, futureAt);
  assert.equal(readSubscription(root).primary.usedPercent, 1);
});
