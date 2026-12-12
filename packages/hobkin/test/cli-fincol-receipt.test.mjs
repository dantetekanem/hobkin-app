import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCheck } from '../src/cli/checks.mjs';
import { ConfirmRoutines, sanitizeCommandOutput } from '../src/cli/confirm-routine.mjs';
import { buildContext } from '../src/cli/context.mjs';
import { fincolCapture } from '../src/cli/fincol-receipt.mjs';

const startedAt = '2026-12-12T13:00:00.000Z';
const at = '2026-12-12T13:01:00.000Z';
const finishedAt = '2026-12-12T13:02:00.000Z';
const window = { startedAt, finishedAt, exit: 0, timedOut: false };
const id = n => `c271e42a-2839-4782-a1f9-00000000000${n}`;
const prefix = 'FINCOL/1 ';
const wire = events => events.map(event => `${prefix}${JSON.stringify(event)}\n`).join('');
const batch = (provider, uploads) => [
  { type: 'start', attempt: 'initial', at }, { type: 'plan', expected: 2 },
  ...uploads.map(upload => ({ type: 'upload', startedAt: at, finishedAt: at, http: 200, ...upload })),
  { type: 'end', exit: 0, at },
].map(event => ({ provider, ...event }));
const scotia = batch('scotia', [1, 2].map(n => ({ outcome: 'accepted', importId: n, requestId: id(n), suffix: `${n}`.repeat(16) })));
const ws = batch('wealthsimple', [3, 4].map(n => ({ outcome: 'import_reported', requestId: id(n), created: 0,
  duplicates: 2, tfsaCreated: 0, tfsaDuplicates: 1, responseMembers: 'transactions_and_activities',
  balancesSent: n === 3 ? ['chequing', 'rrsp', 'tfsa', 'savings'] : [], observedAt: n === 3 ? at : null })));
const full = [...scotia, ...ws];
function capture(events, opts = {}, tail = '') {
  const stream = fincolCapture();
  for (const char of wire(events) + tail) stream.push(char);
  return stream.finish({ ...window, ...opts });
}

test('split frames preserve all four distinct outcomes, not a ledger confirmation', () => {
  const result = capture(full);
  assert.equal(result.status, 'reported');
  assert.equal(result.ledgerCoverage, 'unverified');
  assert.deepEqual(result.providers.scotia.uploads.map(u => u.importId), [1, 2]);
  assert.deepEqual(result.providers.wealthsimple.uploads.map(u => u.requestId), [id(3), id(4)]);
  assert.equal(result.providers.wealthsimple.uploads[0].balancesSent.length, 4);
  assert.equal(result.providers.wealthsimple.uploads[1].created, 0);
});

test('a zero exit, timeout, missing, duplicate, stale, overlong or malformed evidence cannot complete a receipt', () => {
  assert.equal(capture([]).status, 'missing');
  assert.equal(capture(scotia).providers.wealthsimple.status, 'missing');
  assert.equal(capture(full, { timedOut: true, exit: 124 }).status, 'incomplete');
  for (const tail of ['FINCOL/1 {', 'FINCOL/1 {}\n', `FINCOL/1 ${'x'.repeat(80000)}\n`, wire(full)]) {
    assert.equal(capture(full, {}, tail).status, 'incomplete');
  }
  for (const patch of [{ requestId: id(3) }, { requestId: null }, { created: -1 }, { responseMembers: 'missing' },
    { finishedAt: '2026-12-13T00:00:01.000Z' }, { startedAt: '2026-12-10T00:00:00.000Z' },
    { requestId: 'PRIVATE' }, { ledgerCoverage: 'confirmed', secret: 'PRIVATE' }, { balancesSent: ['PRIVATE'] }]) {
    const result = capture(full.map((event, i) => i === 8 ? { ...event, ...patch } : event));
    assert.equal(result.status, 'incomplete');
    assert.equal(result.ledgerCoverage, 'unverified');
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|confirmed/);
  }
});

test('an explicit empty period is different from lost uploads, failed uploads and skipped retries', () => {
  const empty = [scotia[0], { ...scotia[1], expected: 0 }, scotia[4]];
  assert.equal(capture([...empty, ...ws]).providers.scotia.status, 'no_uploads');
  assert.equal(capture([...scotia, ...ws.slice(0, 3), ws[4]]).status, 'incomplete');
  const partial = capture([...scotia, ...ws.slice(0, 3), { provider: 'wealthsimple', type: 'upload',
    startedAt: at, finishedAt: at, outcome: 'http_error', http: 422, requestId: id(4) },
    { provider: 'wealthsimple', type: 'failure', stage: 'upload' }, { ...ws[4], exit: 1 }], { exit: 1 });
  assert.equal(partial.status, 'partial_failure');
  assert.equal(partial.providers.wealthsimple.stage, 'upload');
  assert.equal(partial.providers.wealthsimple.uploads[1].http, 422);
  assert.equal(partial.providers.scotia.status, 'reported');
  const retry = capture([{ provider: 'scotia', type: 'skipped', at }, { ...ws[0], attempt: 'retry' }, ...ws.slice(1)]);
  assert.equal(retry.status, 'needs_prior_proof');
  assert.equal(retry.providers.scotia.status, 'skipped');
  assert.equal(retry.providers.wealthsimple.attempt, 'retry');
});

test('a long noisy shell command reaches both check memory and the verifier without the raw streams', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'confirm-fixture-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const schedule = { id: 'morning-fincol-collection', cwd: root, context: [], prompt: 'Verify',
    confirm: { question: 'Run?', runCommand: `"${process.execPath}" --no-env-file synthetic.mjs` } };
  mkdirSync(join(root, 'checks', schedule.id), { recursive: true });
  writeFileSync(join(root, 'checks', schedule.id, 'memory.md'), 'prior\n'.repeat(2200));
  const noise = `https://signin.invalid/path?code=PRIVATE\nBearer PRIVATE\n${'long'.repeat(30000)}\n`;
  writeFileSync(join(root, 'synthetic.mjs'), `
    console.error('authorization: PRIVATE');
    console.log(${JSON.stringify(noise + wire(scotia) + noise + wire(ws) + noise)});
  `);
  let input, clock = Date.parse(startedAt);
  const confirm = new ConfirmRoutines({ root, now: () => { const now = clock; clock = Date.parse(finishedAt); return now; },
    runner: { startConfirmed: async (_, __, options) => { input = options.input; } } });
  await confirm.launchApproved(schedule, { id: 'fixture' });
  await confirm.close();
  const check = openCheck(root, schedule.id, schedule);
  const prompt = JSON.parse(await buildContext(schedule, null, [], { ...check, input }));
  assert.equal(prompt.input.collection.status, 'reported');
  assert.equal(prompt.input.startedAt, startedAt);
  assert.equal(prompt.input.finishedAt, finishedAt);
  assert.equal(prompt.input.exit, 0);
  assert.equal(prompt.checkMemory.truncated, true);
  assert.ok(prompt.checkMemory.text.includes(JSON.stringify(prompt.input.collection)));
  assert.doesNotMatch(JSON.stringify(prompt), /PRIVATE|signin.invalid|longlong/);
  assert.ok(JSON.stringify(input).length < 4096);
});

test('readiness cards and plain command summaries also strip sign-in URLs and credentials before clipping', () => {
  const text = 'Ready\n\x1b[31mhttps://signin.invalid/a?code=PRIVATE\x1b[0m\nAuthorization: Bearer PRIVATE\ntoken=PRIVATE\npassword: PRIVATE\nCookie: PRIVATE';
  const cleaned = sanitizeCommandOutput(text);
  assert.match(cleaned, /Ready/);
  assert.doesNotMatch(cleaned, /signin.invalid|PRIVATE/);
});
