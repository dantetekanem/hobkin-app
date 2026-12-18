import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quotaSignal } from '../src/cli/quota-signal.mjs';

const now = Date.parse('2026-12-18T13:38:56Z');
const warning = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 7m11s.';

test('relative provider deadlines use receipt time, never the timestamp in a warning', () => {
  for (const [message, seconds] of [
    [`01:38:56 PM ${warning}`, 431],
    ['Quota reached. Please wait 37m13s. (Enable paid fallback)', 2233],
    ['429 Monthly Google AI Ultra allowance reached (resets in 3d 2h).', 266400],
    ['You have hit your ChatGPT usage limit (pro plan). Try again in ~40 min.', 2400],
    ['Server requested 7200s retry delay (max: 60s)', 7200],
    ['Claude AI usage limit reached. Try again in 30 minutes.', 1800],
    ['429 Too many requests. Please retry in 1.5s.', 1.5],
  ]) assert.deepEqual(quotaSignal(new Error(message), now), { resetAt: now + seconds * 1000 }, message);
});

test('Claude clock resets use the named zone and roll to the next local day', () => {
  for (const [text, time] of [
    ['You’ve hit your limit · resets 2pm (America/Sao_Paulo)', '2026-12-18T17:00:00Z'],
    ["You've hit your session limit · resets 12:15 AM (America/New_York)", '2026-12-19T05:15:00Z'],
    ["You've hit your weekly limit · resets Dec 21, 9am (Europe/London)", '2026-12-21T09:00:00Z'],
  ]) assert.deepEqual(quotaSignal(text, now), { resetAt: Date.parse(time) }, text);
});

test('structured provider errors and Retry-After beat rounded advice and retain no payload', () => {
  const resetAt = now + 12000;
  const iso = new Date(resetAt).toISOString();
  for (const error of [
    { role: 'assistant', stopReason: 'error', errorMessage: warning, headers: { 'Retry-After': '12' } },
    { status: 429, headers: new Headers({ 'retry-after': new Date(resetAt).toUTCString() }) },
    { data: { error: { code: 'usage_limit_reached', resets_at: resetAt / 1000 } } },
    { errorMessage: JSON.stringify({ error: { type: 'rate_limit_error', resetAt } }) },
    { status: 'RESOURCE_EXHAUSTED', details: [{ retryDelay: '12s' }] },
    { code: 'insufficient_quota', resetAt: iso },
    { message: '429 Too many requests', retryAfterMs: 12000 },
    { message: `Rate limit reached. Resets at ${iso}.` },
    { status: 429, headers: { 'X-RateLimit-Reset': String(resetAt / 1000) } },
    { errorMessage: 'API Error: 429 Too many requests\nRetry-After: 12' },
    { message: 'Rate limit reached. Try again in 12s.', headers: { get: false } },
    { code: 'usage_limit_exceeded', retryAfterSeconds: 12 },
    { status: 429, data: { details: [{ metadata: { quotaResetTimeStamp: iso } }] } },
  ]) assert.deepEqual(quotaSignal(error, now), { resetAt });
});

test('unclear or stale deadlines never invent a retry; unrelated failures are not quotas', () => {
  for (const error of ['Codex error: The usage limit has been reached', 'subscription_sharing_usage_limit_exceeded',
    'Quota reached. Please wait 7m11secret.', 'Rate limit exceeded. Retry in 0s.',
    "You've hit your limit · resets 2pm (Bad/Zone)", { status: 429, resetAt: now - 5 },
    { status: 429, headers: { 'retry-after': { toString: 1 } } },
    { status: 429, headers: { 'retry-after': '-15' } }]) assert.deepEqual(quotaSignal(error, now), { resetAt: null });
  for (const error of [null, 'quota settings', '429 tokens used', 'invalid API key', 'Tool failed: rate limit exceeded',
    { status: 401, message: warning }, { status: 503, headers: { 'Retry-After': '12' } },
    { type: 'authentication_error', status: 429 }, { type: 'tool_execution_end', error: warning },
    { type: 'message_end', message: { role: 'user', errorMessage: warning } },
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', errorMessage: warning } },
    { role: 'assistant', stopReason: 'error', errorMessage: 'Auth failed', content: [{ text: warning }] },
    { message: 'You have reached your context limit.' }, 'Quota reachedness',
    { role: 'assistant', stopReason: 'stop', errorMessage: warning }, { role: 'toolResult', errorMessage: warning },
    { type: 'tool_execution_end', result: { message: warning } }]) assert.equal(quotaSignal(error, now), null);
});
