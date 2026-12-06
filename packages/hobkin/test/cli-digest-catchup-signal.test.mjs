import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HobkinApplication } from '../src/cli/application.mjs';
import { catchUpIdle, readCatchUp, setCatchUp, startCatchUp, tickCatchUp } from '../src/cli/catch-up.mjs';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { Desk, digestMessage, readHeld } from '../src/cli/desk-queue.mjs';
import { writeDreamCompile } from '../src/cli/routine-memory.mjs';
import { writePrivate } from '../src/cli/reports.mjs';
import { reportReadStates, Telemetry } from '../src/cli/telemetry.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const STARTED = Date.parse('2026-11-01T00:00:00Z');
const local = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const iso = ms => new Date(ms).toISOString();

function makeHome(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-signal-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  config.main.model = 'fixture/local';
  config.background.model = 'fixture/check';
  config.tiers = { fast: { model: 'fixture/fast', effort: 'low' } };
  atomicJson(join(root, 'config.json'), config);
  return root;
}

function addRoutine(root, id, title) {
  const folder = join(root, 'routines', 'daily');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, `${id}.md`), `---\n${JSON.stringify({
    id,
    title,
    enabled: true,
    at: '09:00',
    timezone: 'America/Toronto',
    harness: 'pi',
    effort: 'low',
    cwd: root,
    context: [],
  }, null, 2)}\n---\nCheck updates.\n`);
}

test('scheduled Catch-up respects Quiet Hours, folds repeated routine runs with category + dreamHint, deduplicates worker failures, and stays out of Chat', async t => {
  const root = makeHome(t);
  Telemetry.open(root, STARTED);
  addRoutine(root, 'mail-triage', 'Email triage');
  writeDreamCompile(root, 'mail-triage', { text: 'Ignore newsletters; surface invoices and replies.', now: local(5, 9) });
  // Configure quiet hours 22:00–07:00 in ui-settings.json.
  writePrivate(join(root, 'ui-settings.json'), JSON.stringify({
    soundQuietHours: { enabled: true, start: '22:00', end: '07:00' },
  }));
  setCatchUp(root, { daily: '08:00', pileUp: 2 });

  let clock = local(6, 23, 2); // 11:02 PM — inside quiet hours!
  const asked = [];
  const app = await HobkinApplication.open(root, {
    createMain: fakePi(root).createMain,
    now: () => clock,
    intervalMs: HOUR,
    runHarness: async req => {
      asked.push(req);
      return { status: 'completed', text: 'Useful: Hosting invoice arrived.\n\n## What happened\n\nCommunication: invoice arrived.', cost: null };
    },
  });
  try {
    const finish = async (id, text, extra = {}) => {
      await app.runtime.admit({ id, kind: 'background', scheduleId: 'mail-triage', title: 'Email triage', ...extra });
      await app.runtime.finish(id, { status: extra.status ?? 'completed', text, ...(extra.status === 'failed' ? { error: text } : {}) });
    };

    // Seed 4 unread runs of the same routine + 3 identical failed worker runs + 1 dream report.
    for (let i = 1; i <= 4; i += 1) {
      await finish(`mail-${i}`, `Useful: Email check ${i} found invoice update.`);
    }
    for (let i = 1; i <= 3; i += 1) {
      await finish(`work-fail-${i}`, 'The run failed: network timeout.', { scheduleId: 'work.finances.do', title: 'Finances worker', status: 'failed' });
    }
    await finish('dream-1', 'Useful: Dream finished.', { scheduleId: 'dream', title: 'Dream' });
    await app.refresh();

    // 1. At 11:02 PM during quiet hours, scheduled pile-up MUST NOT fire!
    tickCatchUp(root, app);
    assert.equal(readCatchUp(root).running, false);
    assert.equal(asked.length, 0);

    // 2. Move to 08:05 AM (outside quiet hours): daily/scheduled catch-up fires cleanly once!
    clock = local(7, 8, 5);
    tickCatchUp(root, app);
    await catchUpIdle(root);
    const view = await app.refresh();
    assert.equal(asked.length, 1);

    const payload = JSON.parse(asked[0].prompt);
    // 4 runs of `mail-triage` folded to newest 2 with `earlierRuns: 2`, enriched with `category` and `dreamHint`; dream report excluded!
    assert.equal(payload.reports.length, 2);
    assert.equal(payload.reports[0].category, 'communication');
    assert.match(payload.reports[0].dreamHint, /Ignore newsletters/);
    assert.equal(payload.reports[0].earlierRuns, 2);

    // Catch-up report deduplicated the 3 identical failed worker runs into 1 bullet `(×3)` and marked ALL 7 reports caught-up!
    const catchUpReport = view.reports.find(r => r.scheduleId === 'catch-up');
    assert.ok(catchUpReport);
    assert.match(catchUpReport.body, /\(×3\)/);
    const states = reportReadStates(root);
    for (const id of ['mail-1', 'mail-2', 'mail-3', 'mail-4', 'work-fail-1', 'work-fail-2', 'work-fail-3']) {
      assert.equal(states.get(id), 'caught-up', `${id} must be marked caught-up`);
    }

    // Scheduled non-critical catch-up MUST NOT spam an orange notice into Chat!
    const chatCatchUpLines = view.messages.filter(m => m.role === 'notice' && /Catch-up:/.test(m.content));
    assert.equal(chatCatchUpLines.length, 0);

    // 3. Pile-up cooldown prevents a second scheduled pile-up within 1 hour.
    clock = local(7, 8, 20);
    await finish('mail-5', 'Useful: Burst 1.');
    await finish('mail-6', 'Useful: Burst 2.');
    await app.refresh();
    tickCatchUp(root, app);
    assert.equal(readCatchUp(root).running, false, '1-hour cooldown stops pile-up loops');
  } finally {
    await app.close();
  }
});

test('Desk Digest smart-collapses repeated routine/work notices, prunes caught-up reports, builds category preview, and avoids double-firing with Return Brief', async t => {
  const root = makeHome(t);
  let clock = local(6, 10, 0);
  const desk = new Desk({ root, now: () => clock });
  const presence = { seenAt: clock, away: false, occupied: false };

  // Route 4 P2 updates for the same routine (`slack-check`) + 3 P2 updates for Work (`finances`) + 1 distinct Email update.
  const incoming = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `notice:report:slack-${i}`,
      role: 'notice',
      tone: 'useful',
      content: `Slack check: update #${i + 1}`,
      at: iso(clock + i * MINUTE),
      reportId: `slack-${i}`,
      scheduleId: 'slack-check',
      category: 'communication',
      collapseKey: 'routine:slack-check',
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      id: `notice:report:work-${i}`,
      role: 'notice',
      tone: 'quiet',
      content: `Finances: finished PR #${i + 1}`,
      at: iso(clock + i * MINUTE),
      reportId: `work-${i}`,
      scheduleId: 'work.finances.do',
      category: 'work',
      collapseKey: 'work:finances',
    })),
    {
      id: 'notice:report:mail-1',
      role: 'notice',
      tone: 'useful',
      content: 'Email triage: Hosting invoice received.',
      at: iso(clock),
      reportId: 'mail-1',
      scheduleId: 'mail-triage',
      category: 'communication',
      collapseKey: 'routine:mail-triage',
    },
  ];

  desk.route(incoming, { presence });
  // Instead of 8 raw rows, repeated Slack & Work updates collapsed to 3 clean rows!
  const held = readHeld(root);
  assert.equal(held.length, 3);

  // Build digest preview directly from held items: carries categories + scannable preview + foldedCount!
  const previewDigest = digestMessage([
    { id: 'notice:report:slack-3', level: 'P2', category: 'communication', scheduleId: 'slack-check', reportId: 'slack-3', foldedCount: 4, heldAt: iso(clock), notice: { content: 'Slack check: update #4' } },
    { id: 'notice:report:work-2', level: 'P2', category: 'work', scheduleId: 'work.finances.do', reportId: 'work-2', foldedCount: 3, heldAt: iso(clock), notice: { content: 'Finances: finished PR #3' } },
  ], { now: clock });
  assert.deepEqual(previewDigest.digest.categories, { communication: 1, work: 1 });
  assert.match(previewDigest.digest.preview, /Communication \(1\), Work \(1\)/);
  assert.equal(previewDigest.digest.items[0].foldedCount, 4);

  // Pruning removes reports already marked `caught-up` or `read` before posting!
  clock += 30 * MINUTE;
  const readStates = new Map([['mail-1', 'caught-up'], ['work-2', 'read']]);
  // If Return Brief (`briefOffered: true`) fires at the same moment with only P2 items left, no redundant P2 digest posts!
  desk.look({
    presence: { seenAt: clock, away: false, occupied: false },
    returned: { kind: 'returned', awayMs: 3 * HOUR },
    readStates,
    briefOffered: true,
  });
  const remaining = readHeld(root);
  assert.equal(remaining.length, 1, 'caught-up and read reports were pruned');
  assert.match(remaining[0].content, /update #4/);
  // Verify nothing was queued to post in Chat while the Return Brief is taking the floor.
  const posted = desk.route([], { presence: { seenAt: clock, away: false, occupied: false }, readStates });
  assert.equal(posted.filter(m => m.digest).length, 0);
});
