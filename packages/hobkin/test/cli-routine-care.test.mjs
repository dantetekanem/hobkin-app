import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerDecision, fileActionItem, openDecisions } from '../src/cli/decisions.mjs';
import { lookAfterRoutines, tickRoutineCare } from '../src/cli/routine-care.mjs';

const MINUTE_MS = 60000;
const NOW = Date.parse('2026-11-10T12:00:00Z');

function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-routine-care-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const routine = (id, details = {}) => ({ id, title: 'News digest', cadence: 'daily', enabled: true, at: '07:00', timezone: 'UTC', harness: 'pi', effort: 'low', model: null, cwd: '/tmp', context: [], prompt: 'Look.', path: `/home/routines/daily/${id}.md`, ...details });
const seen = (scheduleId, details = {}) => ({ scheduleId, title: scheduleId, reports: 10, read: 1, critical: 0, nothingNew: 2, usd: 1.2, lastReadAt: null, ignored: true, ...details });
const routineItems = root => openDecisions(root).filter(({ answerTo }) => answerTo?.kind === 'routines');

test('the tick looks after routines once an hour, from the routines as loaded and the attention rollup', t => {
  const root = home(t);
  const loaded = { schedules: [routine('news')], errors: [] };

  assert.equal(tickRoutineCare(root, { loaded, attention: [seen('news')], now: NOW }).filed.length, 1);
  assert.equal(routineItems(root).length, 1);

  const wanted = [seen('news', { ignored: false })];
  assert.equal(tickRoutineCare(root, { loaded, attention: wanted, now: NOW + 59 * MINUTE_MS }), null, 'within the hour it does not look');
  assert.equal(routineItems(root).length, 1);
  assert.equal(tickRoutineCare(root, { loaded, attention: wanted, now: NOW + 60 * MINUTE_MS }).settled.length, 1);
  assert.deepEqual(routineItems(root), []);
});

test('with no rollup yet it does not look, so the next tick does', t => {
  const root = home(t);
  const loaded = { schedules: [routine('news')], errors: [] };

  assert.equal(tickRoutineCare(root, { loaded, attention: undefined, now: NOW }), null);
  assert.equal(tickRoutineCare(root, { loaded, attention: [seen('news')], now: NOW + 1000 }).filed.length, 1);
});

test('a routine file that did not load keeps its item, and a loaded routine that failed to start does not count as one', t => {
  const root = home(t);
  tickRoutineCare(root, { loaded: { schedules: [routine('news')], errors: [] }, attention: [seen('news')], now: NOW });

  const unreadable = { schedules: [], errors: [{ path: routine('news').path, message: 'unreadable' }] };
  assert.deepEqual(tickRoutineCare(root, { loaded: unreadable, attention: [seen('news')], now: NOW + 60 * MINUTE_MS }).settled, []);
  assert.equal(routineItems(root).length, 1);

  const startFailed = { schedules: [routine('disk')], errors: [{ path: routine('disk').path, message: 'could not start' }] };
  assert.equal(tickRoutineCare(root, { loaded: startFailed, attention: [], now: NOW + 120 * MINUTE_MS }).settled.length, 1);
});

test('a problem looking costs this look and never reaches the tick', t => {
  const missing = join(home(t), 'gone');

  assert.equal(tickRoutineCare(missing, { loaded: { schedules: [routine('news')], errors: [] }, attention: [seen('news')], now: NOW }), null);
  for (const errors of [[null], 'unreadable']) {
    assert.equal(tickRoutineCare(home(t), { loaded: { schedules: [routine('news')], errors }, attention: [seen('news')], now: NOW }), null, String(errors));
  }
});

test('Keep answer persists across restart, harmless definition/count changes, and pre-existing hashed keys while isolating separate reasons, routines, and explicit user-requested reviews', t => {
  const root = home(t);
  const worktree = routine('worktree-cleanup', { title: 'Clean up Git worktrees', prompt: 'Original prompt.' });
  const calendar = routine('calendar-deadlines', { title: 'Calendar deadlines', prompt: 'Check calendar.' });

  // Simulate historical hashed Keep receipt already persisted on disk before this fix.
  const historic = fileActionItem(root, {
    key: 'care:routine:worktree-cleanup:7add1f22c81b:unread',
    from: 'hobkin',
    title: 'You opened 2 of the last 10 reports from Clean up Git worktrees',
    detail: 'Each run costs about $0.25.',
    answerTo: { kind: 'routines', subject: 'routine', id: 'worktree-cleanup', file: worktree.path, seen: '10|2|4|' },
  }, NOW - 86400000);
  answerDecision(root, historic.id, 'keep', NOW - 86400000);

  // 1. After harmless definition change, count change, and restart (fresh lookAfterRoutines call): worktree-cleanup unread stays suppressed; calendar-deadlines unread still files!
  const editedWorktree = { ...worktree, prompt: 'Updated prompt wording.', effort: 'medium' };
  const first = lookAfterRoutines(root, {
    schedules: [editedWorktree, calendar],
    attention: [
      seen('worktree-cleanup', { reports: 12, read: 2, nothingNew: 5 }),
      seen('calendar-deadlines', { reports: 10, read: 0, nothingNew: 6 }),
    ],
    now: NOW,
  });
  assert.equal(first.filed.length, 1);
  assert.match(first.filed[0], /^care:routine:calendar-deadlines:[a-f0-9]{12}:unread$/);

  // 2. Answering keep on calendar-deadlines unread holds across definition/count changes too.
  answerDecision(root, routineItems(root)[0].id, 'keep', NOW);
  const afterCalendarKeep = lookAfterRoutines(root, {
    schedules: [editedWorktree, { ...calendar, prompt: 'Refined calendar prompt.' }],
    attention: [
      seen('worktree-cleanup', { reports: 14, read: 1, nothingNew: 4 }),
      seen('calendar-deadlines', { reports: 11, read: 0, nothingNew: 7 }),
    ],
    now: NOW + 60 * MINUTE_MS,
  });
  assert.deepEqual(afterCalendarKeep.filed, []);

  // 3. Separate reason (`quiet` >= 80% nothingNew) on the SAME kept routine IS still surfaced!
  const separateReason = lookAfterRoutines(root, {
    schedules: [editedWorktree],
    attention: [seen('worktree-cleanup', { reports: 10, read: 0, nothingNew: 9 })],
    now: NOW + 120 * MINUTE_MS,
  });
  assert.equal(separateReason.filed.length, 1);
  assert.match(separateReason.filed[0], /^care:routine:worktree-cleanup:[a-f0-9]{12}:quiet$/);

  // 4. Explicit user-requested review (`reopen`) reopens `worktree-cleanup` unread even after Keep;
  // choosing `rework` supersedes Keep so an edit afterwards re-evaluates cleanly.
  const reopened = lookAfterRoutines(root, {
    schedules: [editedWorktree],
    attention: [seen('worktree-cleanup', { reports: 10, read: 1, nothingNew: 3 })],
    reopen: ['worktree-cleanup'],
    now: NOW + 180 * MINUTE_MS,
  });
  assert.equal(reopened.filed.length, 1);
  assert.match(reopened.filed[0], /^care:routine:worktree-cleanup:[a-f0-9]{12}:unread$/);

  answerDecision(root, routineItems(root).find(item => item.key.endsWith(':unread')).id, 'rework', NOW + 180 * MINUTE_MS);
  const afterReworkEdit = lookAfterRoutines(root, {
    schedules: [{ ...editedWorktree, prompt: 'Reworked version.' }],
    attention: [seen('worktree-cleanup', { reports: 10, read: 1, nothingNew: 3 })],
    now: NOW + 240 * MINUTE_MS,
  });
  assert.equal(afterReworkEdit.filed.length, 1, 'rework supersedes keep once the routine is edited');
});
