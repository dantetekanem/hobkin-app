import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { autoFitCategory, reportCategory } from '../src/cli/routine-categories.mjs';
import {
  appendHotEpisode,
  readCursor,
  readDreamCompile,
  readHotEpisodes,
  readRoutineMemoryBundle,
  readWarmMemory,
  recordRunEpisode,
  resolveMemoryPolicy,
  updateCursor,
  writeDreamCompile,
  writeWarmMemory,
} from '../src/cli/routine-memory.mjs';
import { isQuietRun, runOutcomeText, runReport, saysNothingNew } from '../src/cli/reports.mjs';
import { logRun, openCheck, readCheckDetail, scheduleDefinition } from '../src/cli/checks.mjs';
import { formatSchedule, parseSchedule } from '../src/cli/schedules.mjs';

const tempHome = t => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-routine-memory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('smart category auto-fit disambiguates compounds, honors explicit overrides, and projects report categories', () => {
  assert.equal(autoFitCategory({ id: 'home-assistant-health', title: 'Home Assistant health', prompt: 'Check Home Assistant sensors' }).category, 'home');
  assert.equal(autoFitCategory({ id: 'health-progress', title: 'Health progress', prompt: 'Check weight and workouts' }).category, 'health');
  assert.equal(autoFitCategory({ id: 'email-follow-ups', title: 'Email follow-ups', prompt: 'Read Gmail threads' }).category, 'communication');
  assert.equal(autoFitCategory({ id: 'morning-fincol-collection', title: 'Fincol', prompt: 'Collect bank transactions' }).category, 'finances');
  assert.equal(autoFitCategory({ id: 'project-security-boundaries', title: 'Security boundaries', prompt: 'Audit repo permissions' }).category, 'code');
  assert.equal(autoFitCategory({ id: 'niw-progress', title: 'NIW progress', prompt: 'Track EB-2 NIW milestones' }).category, 'projects');
  assert.equal(autoFitCategory({ id: 'family-presents', title: 'Family presents', cadence: 'annual', prompt: 'Birthdays' }).category, 'life');

  const explicit = autoFitCategory({ id: 'email-follow-ups', title: 'Email', category: 'custom-ops', prompt: 'Gmail' });
  assert.deepEqual(explicit, { category: 'custom-ops', source: 'explicit', confidence: 'high' });

  const fromTemplate = autoFitCategory({ id: 'my-inbox', title: 'Check stuff', template: 'slack@1', prompt: 'Check messages' });
  assert.deepEqual(fromTemplate, { category: 'communication', source: 'template', confidence: 'high' });

  const schedules = new Map([['my-mail', { id: 'my-mail', title: 'Mail', category: 'communication', prompt: '' }]]);
  assert.equal(reportCategory({ scheduleId: 'my-mail', title: 'Mail' }, schedules), 'communication');
  assert.equal(reportCategory({ scheduleId: 'work.hobkin.do', title: 'Fix' }, schedules), 'work');
  assert.equal(reportCategory({ scheduleId: 'catch-up', title: 'Catch-up' }, schedules), 'catch-up');
  assert.equal(reportCategory({ scheduleId: 'dream', title: 'Dream' }, schedules), 'dream');
});

test('scheduleDefinition hash stays stable when auto-fitted category is derived without editing the file', () => {
  const src = `---\n${JSON.stringify({
    id: 'email-watch',
    title: 'Email watch',
    at: '09:00',
    timezone: 'America/Toronto',
    enabled: true,
    harness: 'pi',
    model: null,
    effort: 'medium',
    cwd: '/tmp',
    context: [],
  }, null, 2)}\n---\nCheck Gmail threads.\n`;
  const parsed = parseSchedule(src, 'daily', '/tmp/routines/daily/email-watch.md');
  assert.equal(parsed.category, 'communication');
  assert.equal(parsed.categorySource, 'auto');
  const rawWithoutDerived = { ...parsed };
  delete rawWithoutDerived.category;
  delete rawWithoutDerived.categorySource;
  assert.equal(scheduleDefinition(parsed), scheduleDefinition(rawWithoutDerived));
  assert.equal(formatSchedule(parsed).includes('"category"'), false);
});

test('saysNothingNew and isQuietRun eliminate empty, no_change, and paraphrased no-news reports while preserving failures and gaps', () => {
  assert.equal(saysNothingNew({ outcome: 'completed', body: '' }), true);
  assert.equal(saysNothingNew({ outcome: 'completed', body: '   \n  ' }), true);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'No result text.' }), true);
  assert.equal(saysNothingNew({ outcome: 'no_change', body: 'Checked 5 threads.' }), true);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'Nothing new.' }), true);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'No new emails since the last check.\n\nEverything is up to date.' }), true);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'All clear — nothing requires attention today.' }), true);

  // Failures, blocked runs, Next calls, and gaps must NEVER be swallowed as quiet.
  assert.equal(saysNothingNew({ outcome: 'failed', body: 'Nothing new.' }), false);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'Critical: No new backups completed in 48 hours.' }), false);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'Blocked: Could not read mail.' }), false);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'Useful: All clear.\nNext: Approve the pending invoice.' }), false);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'Useful: No new emails, though calendar could not be verified.' }), false);
  assert.equal(saysNothingNew({ outcome: 'completed', body: 'Useful: Two invoices are due Friday.' }), false);

  assert.equal(isQuietRun({ status: 'completed', result: { quiet: { summary: 'Checked inbox.' }, text: 'Anything' } }), true);
});

test('failed checks report the same evidence to the reader and next run without moving verified coverage', t => {
  const root = tempHome(t), id = 'email-watch';
  const previous = { receivedThrough: '09:00', sentThrough: '09:00' };
  updateCursor(root, id, { state: previous, lastQuietAt: '09:00' });
  for (const status of ['failed', 'interrupted', 'incomplete']) {
    const result = { status, error: 'Execution ended.', text: 'Received search completed; sent search did not finish.',
      routineFailure: { stage: 'after_tools', cause: 'unknown', tools: { succeeded: 1, failed: 0, unconfirmed: 1 } },
      quiet: { summary: 'All checked.', cursor: { receivedThrough: '11:00', sentThrough: '11:00' } } };
    const run = { id: `${id}-${status}`, scheduleId: id, startedAt: '2026-12-09T10:00:00Z', finishedAt: '2026-12-09T11:00:00Z', status, result };
    assert.equal(isQuietRun(run), false);
    const report = runReport(result, run), [headline] = report.split('\n');
    assert.match(headline, /tool/i);
    assert.match(headline, /cause unknown/i);
    assert.match(report, /1 (?:unconfirmed|without a confirmed result)/i);
    assert.ok(report.includes(result.text));
    assert.equal(runOutcomeText(run).split('\n')[0], headline);
    logRun(root, run);
    const episode = recordRunEpisode(root, run, { quiet: true });
    assert.equal(episode.quiet, false);
    assert.equal(episode.summary, headline);
    assert.ok(openCheck(root, id).log.at(-1).endsWith(headline));
    const cursor = readCursor(root, id);
    assert.deepEqual(cursor.state, previous);
    assert.equal(cursor.lastQuietAt, '09:00');
    assert.equal(cursor.lastStatus, status);
  }
});

test('cadence-adaptive memory policy separates Slack hourly hot window from Email last-3 runs and enforces secret safety', t => {
  const root = tempHome(t);
  const now = Date.parse('2026-12-06T12:00:00Z');

  // High-frequency Slack routine: 2-hour hot window, 7-day warm window
  const slackSchedule = { id: 'slack-watch', cadence: 'daily', window: { start: '09:00', end: '18:00', everyMinutes: 30 } };
  const slackPolicy = resolveMemoryPolicy(slackSchedule);
  assert.equal(slackPolicy.mode, 'hours');
  assert.equal(slackPolicy.hot.hours, 2);
  assert.equal(slackPolicy.warm.days, 7);

  appendHotEpisode(root, 'slack-watch', { runId: 'r1', at: '2026-12-06T08:00:00Z', summary: 'Old morning check', quiet: true });
  appendHotEpisode(root, 'slack-watch', { runId: 'r2', at: '2026-12-06T11:00:00Z', summary: 'Recent ping from Alex', quiet: false });
  appendHotEpisode(root, 'slack-watch', { runId: 'r3', at: '2026-12-06T11:45:00Z', summary: 'Alex replied', quiet: true });
  const slackHot = readHotEpisodes(root, 'slack-watch', slackPolicy, now);
  assert.deepEqual(slackHot.map(e => e.runId), ['r2', 'r3']);

  // Intraday Email routine: previous 3 runs
  const emailSchedule = { id: 'email-watch', cadence: 'daily', window: { start: '08:00', end: '18:00', everyMinutes: 120 } };
  const emailPolicy = resolveMemoryPolicy(emailSchedule);
  assert.equal(emailPolicy.mode, 'runs');
  assert.equal(emailPolicy.hot.runs, 3);
  for (let i = 1; i <= 5; i++) {
    appendHotEpisode(root, 'email-watch', { runId: `e${i}`, at: `2026-12-06T0${i}:00:00Z`, summary: `Mail cycle ${i}`, quiet: i % 2 === 0 });
  }
  assert.deepEqual(readHotEpisodes(root, 'email-watch', emailPolicy, now).map(e => e.runId), ['e3', 'e4', 'e5']);

  // Tier 0 cursor + Tier 2 warm + Tier 3 dream compile round-trip
  updateCursor(root, 'email-watch', { state: { lastThreadId: 'thr_42' } }, now);
  assert.equal(readCursor(root, 'email-watch')?.state?.lastThreadId, 'thr_42');
  writeWarmMemory(root, 'email-watch', { text: 'Rolling 14-day email summary: vendor thread open.', meta: { windowDays: 14 }, now });
  writeDreamCompile(root, 'email-watch', { text: 'Prioritize billing and client threads; skip marketing receipts.', meta: { basedOnRuns: 12 }, now });

  const bundle = readRoutineMemoryBundle(root, emailSchedule, now);
  assert.match(bundle.dream.text, /Prioritize billing/);
  assert.match(bundle.warm.text, /Rolling 14-day/);
  assert.equal(bundle.hot.length, 3);

  // Secret rejection across every tier
  assert.throws(() => updateCursor(root, 'email-watch', { state: { key: 'sk-ant-api03-1234567890abcdef1234567890abcdef' } }), /Refused/);
  assert.throws(() => appendHotEpisode(root, 'email-watch', { runId: 'bad', summary: 'My password is supersecret123' }), /Refused/);
  assert.throws(() => writeWarmMemory(root, 'email-watch', { text: 'Token ghp_abcdefghijklmnopqrstuvwxyz123456' }), /Refused/);
  assert.throws(() => writeDreamCompile(root, 'email-watch', { text: 'Door PIN is 4829' }), /Refused/);

  // Quiet run records episode & cursor cleanly
  recordRunEpisode(root, {
    id: 'run-q1',
    scheduleId: 'email-watch',
    status: 'no_change',
    trigger: 'manual',
    finishedAt: '2026-12-06T12:00:00Z',
    result: { quiet: { summary: 'Checked 3 threads; none awaiting reply.', cursor: { lastThreadId: 'thr_99' }, observed: ['Newsletter'] } },
  }, { quiet: true, now });
  assert.equal(readCursor(root, 'email-watch')?.state?.lastThreadId, 'thr_99');
  assert.equal(readCursor(root, 'email-watch')?.lastQuiet, true);

  // Manual once:<64-hex> run IDs must not trip secret detection while real secrets in content remain blocked
  const manualRunId = `once:${'a'.repeat(64)}`;
  const recorded = recordRunEpisode(root, {
    id: manualRunId,
    scheduleId: 'enjoyable-nearby',
    status: 'completed',
    trigger: 'manual',
    finishedAt: '2026-12-06T20:00:25Z',
    result: { text: 'Useful: London Collectibles Expo on December 12.' },
  }, { quiet: false, now });
  assert.equal(recorded?.runId, manualRunId);
  assert.equal(readCursor(root, 'enjoyable-nearby')?.lastRunId, manualRunId);
  assert.equal(readHotEpisodes(root, 'enjoyable-nearby', resolveMemoryPolicy({ id: 'enjoyable-nearby', cadence: 'weekly' }), now).at(-1)?.runId, manualRunId);
  assert.throws(() => updateCursor(root, 'enjoyable-nearby', { lastRunId: manualRunId, lastSummary: 'Token ghp_abcdefghijklmnopqrstuvwxyz123456' }), /Refused/);
  assert.throws(() => appendHotEpisode(root, 'enjoyable-nearby', { runId: manualRunId, summary: 'Token ghp_abcdefghijklmnopqrstuvwxyz123456' }), /Refused/);

  // openCheck & readCheckDetail surface dreamt experience and stratified memory
  const opened = openCheck(root, 'email-watch', emailSchedule, now);
  assert.match(opened.routineExperience, /Prioritize billing/);
  assert.equal(opened.memoryContext.hot.length, 3);
  const detail = readCheckDetail(root, emailSchedule, now);
  assert.match(detail.dream.text, /Prioritize billing/);
  assert.match(detail.warm.text, /Rolling 14-day/);
  assert.equal(detail.hot.length, 3);
});
