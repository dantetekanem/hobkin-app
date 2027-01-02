import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { clientNotice, clientNoticesToPost } from '../src/cli/client-notices.mjs';
import { Desk } from '../src/cli/desk-queue.mjs';
import { answerDecision, fileDecision, openDecisions } from '../src/cli/decisions.mjs';
import { writeAnswersView } from '../src/cli/decided.mjs';
import { recordEvent } from '../src/cli/events.mjs';
import { applyDreamPass, readDreamJournal } from '../src/cli/dream/apply.mjs';
import { canAutoApplyProposal, partitionDreamProposals } from '../src/cli/dream/auto-apply.mjs';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { scheduleDefinition } from '../src/cli/checks.mjs';
import { loadSchedules } from '../src/cli/schedules.mjs';
import { appendAction } from '../src/cli/learning/store.mjs';
import {
  DREAM_SCHEDULE_ID,
  DreamStepQueue,
  dreamIdle,
  MAX_HISTORY_BATCHES,
  readDream,
  requestDream,
  setDream,
  startDream,
  tickDream,
  undoDream,
} from '../src/cli/dream.mjs';
import { readDreamState, writeDreamState } from '../src/cli/dream/config.mjs';
import { collectHistoryReports, gatherSharedMaterial, selectIncrementalReports } from '../src/cli/dream/gather.mjs';
import { deliverPendingRecalibration, routeDreamProposals } from '../src/cli/dream/recalibration.mjs';
import { addMemory, memoryIndex, readMemories, recallMemories, supersedeMemory, undoMemoryChange } from '../src/cli/memories.mjs';
import { recordMemoryUse } from '../src/cli/memory-use.mjs';
import { readDreamCompile, readWarmMemory } from '../src/cli/routine-memory.mjs';
import { writePrivate } from '../src/cli/reports.mjs';
import { main } from '../src/cli/main.mjs';

const NOW = Date.parse('2026-12-06T10:30:00-05:00');
const DAY = 86400000;

function makeHome(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-dream-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root });
  const base = loadConfig(root);
  atomicJson(join(root, 'config.json'), {
    ...base,
    main: { ...base.main, harness: 'pi', model: 'anthropic/claude-sonnet-4-5', effort: 'medium', cwd: root },
    background: { ...base.background, harness: 'pi', model: 'anthropic/claude-haiku-4-5', effort: 'low', cwd: root },
    tiers: {
      fast: { model: 'anthropic/claude-haiku-4-5', effort: 'low' },
      mid: { model: 'anthropic/claude-sonnet-4-5', effort: 'medium' },
      high: { model: 'openai-codex/gpt-6.2-astra', effort: 'xhigh' },
    },
  });
  return root;
}

function addRoutine(root, recurrence, id, { title, body = 'Check for updates.' } = {}) {
  const folder = join(root, 'routines', recurrence);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `${id}.md`);
  const meta = {
    id,
    title: title ?? id,
    enabled: true,
    at: '09:00',
    timezone: 'America/Toronto',
    harness: 'pi',
    effort: 'low',
    cwd: root,
    context: [],
    ...(recurrence === 'weekly' ? { weekday: 1 } : {}),
  };
  writeFileSync(file, `---\n${JSON.stringify(meta, null, 2)}\n---\n${body}\n`);
  return file;
}

function fakeApp(root, { reports = [], now = NOW, runHarness, presence = null, hobkinsStart, hobkinsSay, existingHobkins = {} } = {}) {
  const trackedReports = [];
  const startedHobkins = [];
  const saidHobkins = [];
  const records = { ...existingHobkins };
  return {
    now: () => now,
    presence,
    snapshot: { reports },
    trackedReports,
    startedHobkins,
    saidHobkins,
    requestRefresh() {},
    runner: {
      runHarness,
      startTracked(meta, fn) {
        const work = Promise.resolve().then(async () => {
          const result = await fn(new AbortController().signal);
          trackedReports.push({ meta, result });
          return { ...meta, status: result.status, result };
        });
        return { work };
      },
    },
    hobkins: {
      records,
      async start(args) {
        if (hobkinsStart) return hobkinsStart(args);
        const id = `d000000${startedHobkins.length + 1}`.slice(-8);
        const record = { id, state: 'waiting', origin: args.origin, title: args.title };
        records[id] = record;
        startedHobkins.push({ id, ...args });
        return { id, run: null };
      },
      async say(id, args) {
        if (hobkinsSay) return hobkinsSay(id, args);
        saidHobkins.push({ id, ...args });
        return { started: true };
      },
    },
  };
}

test('ACT-R recall weighting elevates frequently recalled memories and supersedeMemory hides old facts without deleting them', t => {
  const root = makeHome(t);
  const actor = { by: { kind: 'main' }, source: { kind: 'chat' }, now: NOW - 5 * DAY };
  addMemory(root, { name: 'old-frequent', kind: 'preference', description: 'Prefers concise summaries first' }, actor);
  addMemory(root, { name: 'new-uncalled', kind: 'preference', description: 'Likes morning coffee at eight' }, { ...actor, now: NOW });

  // Before recalls, newest change comes first.
  const before = memoryIndex(root, { private: false, maxBytes: 4096, now: NOW });
  assert.ok(before.indexOf('new-uncalled') < before.indexOf('old-frequent'));

  // After multiple recalls of `old-frequent`, ACT-R elevates it above `new-uncalled`.
  for (let i = 0; i < 4; i += 1) {
    recordMemoryUse(root, { kind: 'recall', names: ['old-frequent'], by: 'main' }, { now: NOW });
  }
  const after = memoryIndex(root, { private: false, maxBytes: 4096, now: NOW });
  assert.ok(after.indexOf('old-frequent') < after.indexOf('new-uncalled'));

  // Supersede-not-delete removes the old memory from the active index while keeping it recallable and undoable.
  addMemory(root, { name: 'new-concise', kind: 'preference', description: 'Prefers 100-word executive briefs' }, { ...actor, now: NOW });
  const sup = supersedeMemory(root, 'old-frequent', { supersededBy: 'new-concise', reason: 'Updated preference wording' }, { by: { kind: 'dream' }, now: NOW });
  assert.equal(sup.memory.superseded, true);
  assert.equal(sup.memory.supersededBy, 'new-concise');
  assert.doesNotMatch(memoryIndex(root, { private: false, maxBytes: 4096, now: NOW }), /old-frequent/);
  assert.equal(recallMemories(root, { name: 'old-frequent' }, { private: false, now: NOW }).length, 1);

  undoMemoryChange(root, sup.change, { by: { kind: 'user' }, now: NOW + 1000 });
  assert.match(memoryIndex(root, { private: false, maxBytes: 4096, now: NOW + 1000 }), /old-frequent/);
});

test('Deep Dream enforces grounding, secret safety, privacy partition, rollback undo, and Discovery tip reporting', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage', body: 'Check important emails.' });
  addMemory(root, { name: 'shared-old', kind: 'preference', description: 'Uses weekly digest on Friday' }, { by: { kind: 'main' }, source: { kind: 'chat' }, now: NOW - 10 * DAY });
  addMemory(root, { name: 'private-savings', kind: 'user', description: 'Keeps emergency fund in high-interest account', private: true }, { by: { kind: 'user' }, source: { kind: 'window' }, now: NOW - 10 * DAY });

  // Add a personal finances goal project to exercise Private Pass.
  mkdirSync(join(root, 'work', 'finances'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'work', 'projects.jsonl'), `${JSON.stringify({ slug: 'finances', name: 'Household Finances', kind: 'goal' })}\n`);
  writeFileSync(join(root, 'work', 'finances', 'project.md'), 'Track monthly savings rate and renewal calendar.\n');

  setDream(root, { enabled: true, autoApply: false, sources: { privateMemories: true } });

  const reports = [{
    id: 'rep-mail-1',
    scheduleId: 'mail-triage',
    title: 'Email triage',
    category: 'communication',
    at: new Date(NOW - 3600000).toISOString(),
    outcome: 'completed',
    body: 'Important invoice received from hosting provider; newsletters skipped.',
  }];

  const promptsSeen = [];
  const app = fakeApp(root, {
    reports,
    runHarness: async (req) => {
      const input = JSON.parse(req.prompt);
      promptsSeen.push(input);
      if (input.pass === 'shared') {
        // Shared pass must NEVER see private memories or personal finances project!
        assert.equal(input.memories.some(m => m.name === 'private-savings'), false);
        assert.equal(input.projects.some(p => p.slug === 'finances'), false);
        return {
          status: 'completed',
          text: JSON.stringify({
            summary: 'Compiled email triage experience and consolidated preference.',
            routineUpdates: [
              {
                id: 'mail-triage',
                dreamCompile: 'Prioritize invoices and billing notices; ignore promotional newsletters.',
                warmSummary: 'Hosting provider invoice arrived; awaiting confirmation.',
                evidenceIds: ['rep:rep-mail-1'],
              },
              {
                id: 'mail-triage',
                dreamCompile: 'The wifi password is hunter22-secret', // Must be rejected by secret filter!
                evidenceIds: ['rep:rep-mail-1'],
              },
            ],
            memoryActions: [
              {
                action: 'add',
                name: 'invoice-priority',
                kind: 'preference',
                description: 'Prioritize hosting and billing invoices ahead of newsletters',
                text: 'Surface billing and hosting invoices first in email triage.',
                evidenceIds: ['rep:rep-mail-1'],
              },
              {
                action: 'supersede',
                name: 'shared-old',
                supersededBy: 'invoice-priority',
                reason: 'Replaced by focused invoice triage preference',
                evidenceIds: ['mem:shared-old', 'rep:rep-mail-1'],
              },
              {
                action: 'add',
                name: 'hallucinated-fact',
                kind: 'user',
                description: 'Should be dropped because evidenceId is bogus',
                evidenceIds: ['rep:does-not-exist'],
              },
              {
                action: 'change',
                name: 'private-savings', // Shared pass must NOT touch private memory!
                description: 'Tampered from shared pass',
                evidenceIds: ['rep:rep-mail-1'],
              },
            ],
            proposals: [
              {
                key: 'tighten-mail-cadence',
                kind: 'improve-routine',
                routineId: 'mail-triage',
                title: 'Keep Email triage focused on invoices',
                detail: 'Skip promo folders automatically to keep runs concise.',
                why: 'Eliminates repetitive newsletter scans.',
                recommended: 'yes',
                reversible: true,
                confidence: 'high',
                evidenceIds: ['rep:rep-mail-1'],
              },
            ],
            discoveryLessonId: 'invoice-focus',
          }),
        };
      }
      // Private pass sees private memories & finances project, attempts an illegal routineUpdate which MUST be blocked.
      assert.equal(input.pass, 'private');
      assert.equal(input.privateMemories.some(m => m.name === 'private-savings'), true);
      assert.equal(input.personalProjects.some(p => p.slug === 'finances'), true);
      return {
        status: 'completed',
        text: JSON.stringify({
          summary: 'Reviewed private finances context.',
          routineUpdates: [
            {
              id: 'mail-triage',
              dreamCompile: 'PRIVATE LEAK SHOULD NEVER BE WRITTEN TO SHARED ROUTINE FILE',
              evidenceIds: ['pmem:private-savings'],
            },
          ],
          memoryActions: [
            {
              action: 'add',
              name: 'monthly-savings-review',
              kind: 'preference',
              description: 'Reviews household savings rate monthly',
              text: 'Check monthly savings rate alongside renewal dates.',
              evidenceIds: ['proj:finances'],
            },
          ],
          proposals: [],
        }),
      };
    },
  });

  const started = startDream(root, app, { trigger: 'manual', mode: 'incremental' });
  assert.equal(started.started, true);
  await dreamIdle(root);

  assert.equal(promptsSeen.length, 2);
  // Shared routine compile written cleanly; private leak and secret never landed!
  const compile = readDreamCompile(root, 'mail-triage');
  assert.match(compile.text, /Prioritize invoices/);
  assert.doesNotMatch(compile.text, /PRIVATE LEAK|hunter22/);
  assert.match(readWarmMemory(root, 'mail-triage').text, /Hosting provider invoice/);

  // Shared memory added & old superseded; hallucinated fact dropped; private memory untouched by shared pass.
  const sharedNames = readMemories(root, { private: false, now: NOW }).memories.map(m => m.name);
  assert.ok(sharedNames.includes('invoice-priority'));
  assert.equal(sharedNames.includes('hallucinated-fact'), false);
  assert.equal(sharedNames.includes('monthly-savings-review'), false, 'private pass memory stays strictly private!');

  const allMems = readMemories(root, { private: true, now: NOW }).memories;
  const privAdded = allMems.find(m => m.name === 'monthly-savings-review');
  assert.equal(privAdded?.private, true);
  assert.equal(allMems.find(m => m.name === 'private-savings')?.description, 'Keeps emergency fund in high-interest account');

  // 1 proposal (< threshold 3) filed as an Action Item, NOT a recalibration Hobkin.
  assert.equal(openDecisions(root).length, 1);
  assert.equal(app.startedHobkins.length, 0);

  // Dream report emitted with scheduleId='dream' and Discovery tip line.
  assert.equal(app.trackedReports.length, 1);
  assert.equal(app.trackedReports[0].meta.scheduleId, DREAM_SCHEDULE_ID);
  assert.match(app.trackedReports[0].result.text, /Discovery: invoice-focus/);

  // Status shows canUndo=true; Undo restores pre-dream state cleanly!
  const status = readDream(root);
  assert.equal(status.canUndo, true);
  assert.equal(status.compiledRoutines, 1);

  const undone = undoDream(root, status.lastDreamId);
  assert.equal(undone.ok, true);
  assert.equal(undone.restoredRoutines, 2);
  assert.equal(undone.undoneMemories, 3);
  assert.equal(readDreamCompile(root, 'mail-triage'), null);
  assert.equal(readDream(root).canUndo, false);
});

async function isolatedDream(root, now, output, runs = {}, { deliver = true } = {}) {
  let calls = 0;
  const activity = [];
  const reports = [{
    id: `rep-iso-${now}`,
    scheduleId: 'mail',
    title: 'mail',
    category: 'general',
    at: new Date(now - 1000).toISOString(),
    outcome: 'completed',
    body: 'Routine update.',
  }];
  const app = fakeApp(root, { now, reports, runHarness: async () => {
    calls++;
    return { status: 'completed', text: JSON.stringify(output) };
  } });
  if (!deliver) app.hobkins = null;
  app.runner.readDoc = async () => ({ runs });
  app.runner.onActivity = (_, event) => activity.push(event);
  assert.ok(startDream(root, app).started);
  await dreamIdle(root);
  assert.equal(calls, 1);
  const result = app.trackedReports[0].result;
  assert.notEqual(result.status, 'failed', result.error);
  const journal = readDreamJournal(root, readDream(root).lastDreamId);
  return { journal, activity, ...result };
}

const notes = id => ({ id, dreamCompile: 'Check the delta.', warmSummary: 'Remember the latest result.', evidenceIds: [`chk:${id}`] });
const suggestion = key => ({ key, title: `Consider ${key}`, detail: 'Check the filters.', evidenceIds: ['chk:mail'] });

test('only saved outcomes reach reports, notices, activity and journals, even when the model claims a fix or a proposal', async t => {
  const root = makeHome(t);
  const ids = ['mail', 'reading', 'alerts', 'projects', 'inbox', 'calendar'];
  for (const id of ids) addRoutine(root, 'daily', id);
  const result = await isolatedDream(root, NOW, {
    summary: 'Fixed the system and filed the Fieldwork proposal.',
    routineUpdates: ids.map(notes),
    memoryActions: [{ action: 'add', kind: 'preference', description: 'Prefers brief notes', evidenceIds: ['chk:mail'] }],
    proposals: [{ ...suggestion('fieldwork'), evidenceIds: ['absent'] }],
  });
  assert.doesNotMatch(JSON.stringify([result, readDream(root), clientNoticesToPost(root)]), /Fieldwork|Fixed the system/);
  assert.ok(result.text.startsWith(result.journal.summary));
  assert.match(result.text, /notes for 6 routines/);
  assert.match(result.text, /1 memory change/);
  assert.match(result.text, /1 suggestion.*0 proposals recorded.*0 Action Items filed/);
  const proseOnly = await isolatedDream(root, NOW + DAY, {
    summary: 'Filed the Fieldwork proposal.', routineUpdates: [{ ...notes('mail'), warmSummary: 'New context.' }],
  });
  assert.match(proseOnly.text, /0 proposals recorded.*0 Action Items filed/);
  assert.equal(proseOnly.journal.suggestionCount, 0);
  assert.doesNotMatch(proseOnly.text, /Fieldwork/);
  assert.match(result.text, /not system fixes/);
  assert.equal(openDecisions(root).length, 0);
});

test('existing cards, deduplication and deferred briefs are not counted as new deliveries', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail');
  setDream(root, { autoApply: false });
  const proposals = ['one', 'two', 'three', 'four', 'five'].map(suggestion);
  await isolatedDream(root, NOW, { proposals: proposals.slice(0, 1) });
  const partial = await isolatedDream(root, NOW + DAY, { proposals: [proposals[0], proposals[0], proposals[1]] });
  assert.match(partial.text, /3 suggestions.*2 proposals recorded.*1 Action Item filed/);
  assert.equal(partial.journal.actionItemIds.length, 1);
  assert.match(partial.text, /1 recorded proposal had no new delivery/);
  const suppressed = await isolatedDream(root, NOW + 1.5 * DAY, { proposals: [{ ...suggestion('rebase'), detail: 'Should I rebase?' }] });
  assert.deepEqual(suppressed.journal.actionItemIds, []);
  assert.match(suppressed.text, /1 proposal recorded.*0 Action Items filed/);
  const staged = await isolatedDream(root, NOW + 2 * DAY, { proposals }, {}, { deliver: false });
  assert.match(staged.text, /5 proposals recorded.*0 Action Items filed/);
  assert.match(staged.text, /3 staged for recalibration; delivery pending/);
  assert.match(staged.text, /2 recorded proposals had no new delivery/);
  assert.equal(openDecisions(root).length, 2);
});

function runFactory(root) {
  const schedule = loadSchedules(root).schedules.find(s => s.id === 'mail');
  const definition = scheduleDefinition(schedule);
  return (day, status, tokens, extra = {}) => ({
    id: `mail:${day}`, definition, scheduleId: schedule.id, kind: 'background', harness: 'pi', model: 'test',
    startedAt: new Date(NOW + DAY * day - 1000).toISOString(), finishedAt: new Date(NOW + DAY * day).toISOString(),
    status, result: { status, sessionId: `session-${day}`, freshSession: true, tokens,
      ...(status === 'failed' ? { routineFailure: { cause: 'connectivity' } } : {}) }, ...extra,
  });
}

test('a later dream compares one lesson per routine against unique comparable runs, without repeating an unchanged report', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail');
  atomicJson(join(root, 'config.json'), { ...loadConfig(root), learning: { enabled: true } });
  const first = await isolatedDream(root, NOW, { routineUpdates: [notes('mail')] });
  const run = runFactory(root);
  const runs = [run(-2, 'failed', 400), run(-1, 'failed', 200), run(1, 'completed', 100), run(2, 'no_change', 200),
    run(2, 'no_change', 200), run(1.5, 'failed', 999, { definition: 'stale' }), run(1.6, 'failed', 999, { trigger: 'manual' }),
    run(4, 'failed', 999), run(0, 'completed', 100), run(1.7, 'failed', 999, { scheduleId: 'private-routine' })];
  for (let i = 0; i < 2; i++) appendAction(root, { type: 'reply', id: runs[0].id, at: new Date(NOW - DAY).toISOString() });
  const next = await isolatedDream(root, NOW + 3 * DAY, {}, runs);
  assert.equal(next.status, 'completed');
  assert.deepEqual(next.journal.feedback.rows[0].followUp.runIds, ['mail:2', 'mail:1']);
  assert.equal(next.journal.feedback.rows.length, 1);
  assert.ok(next.text.includes(first.journal.id));
  assert.match(next.text, /baseline 2.*follow-up 2/i);
  assert.match(next.text, /failed or blocked 2 → 0 \(lower rate\)/);
  assert.match(next.text, /repeated cause.*2 → 0/);
  assert.match(next.text, /tokens per run 300 → 150/);
  assert.match(next.text, /rejection signals 1 → 0/);
  assert.match(next.text, /search.*unavailable/);
  assert.doesNotMatch(next.text, /private-routine/);
  assert.deepEqual(readDreamJournal(root, first.journal.id), first.journal);
  assert.equal((await isolatedDream(root, NOW + 3.5 * DAY, {}, runs)).status, 'no_change');
  const recurrence = await isolatedDream(root, NOW + 5 * DAY, {}, runs);
  assert.match(recurrence.text, /1 follow-up matched a baseline error cause/);
});

test('regression, incomplete coverage, missing receipts and small samples cannot look like success', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail');
  const first = await isolatedDream(root, NOW, { routineUpdates: [notes('mail')] });
  const run = runFactory(root);
  const runs = [run(-2, 'completed', 100), run(-1, 'completed', 100)];
  const pending = await isolatedDream(root, NOW + DAY, { discoveryLessonId: 'tip' }, runs);
  assert.match(pending.text, /baseline 2.*follow-up 0.*insufficient/i);
  runs.push(run(1, 'failed', 200), run(2, 'failed', 200));
  const regression = await isolatedDream(root, NOW + DAY * 3, {}, runs);
  assert.match(regression.text, /failed or blocked 0 → 2 \(higher rate\)/);
  runs.push(run(3, 'incomplete'), run(4, 'completed', 10, { model: 'another', result: { omissions: ['sensitive text'] } }));
  const gap = await isolatedDream(root, NOW + DAY * 5, {}, runs);
  assert.match(gap.text, /coverage gaps 0 → 2/);
  assert.match(gap.text, /model settings varied/);
  assert.match(gap.text, /tokens per run .*2\/4/);
  assert.doesNotMatch(gap.text, /lower rate|higher rate|sensitive text/);
  undoDream(root, first.journal.id);
  assert.equal((await isolatedDream(root, NOW + DAY * 6, {}, runs)).status, 'no_change');
});

test('bounds the comparison, reports unknown diagnoses, and never treats skipped dispatches as improvement', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail');
  await isolatedDream(root, NOW, { routineUpdates: [notes('mail')] });
  const run = runFactory(root);
  const runs = Array.from({ length: 7 }, (_, i) => run(-1 - i, 'failed', undefined, { result: {} }));
  runs.push(run(1, 'completed', 80), run(2, 'no_change', 80), run(3, 'incomplete', 0, { result: { noModel: true } }));
  const result = await isolatedDream(root, NOW + DAY * 4, {}, runs);
  assert.match(result.text, /baseline 5, follow-up 2/);
  assert.match(result.text, /repeated cause unavailable/);
  assert.match(result.text, /2 outside sample/);
  assert.match(result.text, /1 not dispatched/);
  assert.doesNotMatch(result.text, /lower rate/);
});

test('a replacement lesson resets the comparison; private and partial notes cannot supply lessons', async t => {
  const root = makeHome(t);
  const mail = addRoutine(root, 'daily', 'mail');
  const first = await isolatedDream(root, NOW, { routineUpdates: [notes('mail')] });
  const run = runFactory(root);
  const runs = [run(-1, 'completed', 100), run(1, 'completed', 80)];
  const second = await isolatedDream(root, NOW + DAY * 2, { routineUpdates: [{ ...notes('mail'), warmSummary: 'An updated lesson.' }] }, runs);
  const next = await isolatedDream(root, NOW + DAY * 3, {}, runs);
  assert.ok(next.text.includes(second.journal.id));
  assert.ok(!next.text.includes(first.journal.id));
  assert.match(next.text, /baseline 2, follow-up 0/);
  const path = join(root, 'dreams', `dream-2026-12-10-11111111.json`);
  atomicJson(path, { ...second.journal, id: 'dream-2026-12-10-11111111', partial: true,
    startedAt: new Date(NOW + DAY * 4).toISOString(), finishedAt: new Date(NOW + DAY * 4).toISOString() });
  const partial = await isolatedDream(root, NOW + DAY * 5, { discoveryLessonId: 'tip' }, runs);
  assert.doesNotMatch(partial.text, /baseline/);
  rmSync(path);
  writeFileSync(mail, readFileSync(mail, 'utf8').replace('"enabled": true', '"category": "health", "enabled": true'));
  const hidden = await isolatedDream(root, NOW + DAY * 6, { discoveryLessonId: 'tip' }, runs);
  assert.doesNotMatch(hidden.text, /baseline|mail/);
});

test('counts identical completed searches within a run only, keeps inputs local and respects source settings', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail');
  await isolatedDream(root, NOW, { routineUpdates: [notes('mail')] });
  const run = runFactory(root);
  const runs = [-1, 1].map((day, index) => {
    const harnessId = `12345678-1234-4321-8234-12345678901${index}`;
    const messages = [{ type: 'session', version: 3, id: harnessId }];
    const add = message => messages.push({ type: 'message', id: String(messages.length), parentId: messages.length === 1 ? null : messages.at(-1).id, message });
    for (let i = 0; i < 2 - index; i++) {
      add({ role: 'assistant', content: [{ type: 'toolCall', id: `c${i}`, name: 'web_search', arguments: { query: 'unpublished query' } }] });
      add({ role: 'toolResult', toolName: 'web_search', toolCallId: `c${i}`, content: [], isError: false });
    }
    writeFileSync(join(root, 'jobs', `${harnessId}.jsonl`), messages.map(m => JSON.stringify(m)).join('\n') + '\n');
    return run(day, 'completed', 50, { harnessId });
  });
  const result = await isolatedDream(root, NOW + 2 * DAY, {}, runs);
  assert.match(result.text, /repeat searches 1 → 0/);
  assert.match(result.text, /insufficient/);
  assert.doesNotMatch(JSON.stringify(result), /unpublished query/);
  setDream(root, { sources: { telemetry: false } });
  const off = await isolatedDream(root, NOW + 3 * DAY, { discoveryLessonId: 'tip' }, runs);
  assert.doesNotMatch(off.text, /repeat searches/);
  assert.match(off.text, /telemetry.*off/i);
});

test('Historical backfill chunks reports chronologically across multiple batches', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'slack-digest', { title: 'Slack digest' });
  const reports = Array.from({ length: 6 }, (_, i) => ({
    id: `rep-hist-${i}`,
    scheduleId: 'slack-digest',
    title: 'Slack digest',
    category: 'communication',
    at: new Date(NOW - (10 - i) * DAY).toISOString(),
    outcome: 'completed',
    body: `Batch update ${i}: `.padEnd(550, 'x'),
  }));

  let calls = 0;
  const app = fakeApp(root, {
    reports,
    runHarness: async (req) => {
      calls += 1;
      const input = JSON.parse(req.prompt);
      return {
        status: 'completed',
        text: JSON.stringify({
          summary: `Processed historical batch ${calls}`,
          routineUpdates: [{
            id: 'slack-digest',
            dreamCompile: `Compiled from ${calls} batch(es).`,
            evidenceIds: [input.reports[0]?.evidenceId ?? 'chk:slack-digest'],
          }],
          memoryActions: [],
          proposals: [],
        }),
      };
    },
  });

  startDream(root, app, { trigger: 'manual', mode: 'history', days: 30 });
  await dreamIdle(root);
  assert.ok(calls >= 1);
  assert.match(readDreamCompile(root, 'slack-digest').text, /Compiled from/);
});

test('Step-3 micro-dream updates routine warm/dream memory on new reports and never leaks private-category candidates', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage' });
  addRoutine(root, 'weekly', 'budget-check', { title: 'Monthly budget check' });
  setDream(root, { enabled: true, onReports: true });

  const queue = new DreamStepQueue({
    root,
    now: () => NOW,
    runHarness: async (req) => {
      const input = JSON.parse(req.prompt);
      return {
        status: 'completed',
        text: JSON.stringify({
          warmSummary: `Updated warm summary for ${input.routine.id}.`,
          dreamCompile: `Learned focus for ${input.routine.id}.`,
          candidates: [{
            kind: 'preference',
            description: `Fact from ${input.routine.id}`,
            text: 'Observed repeatedly.',
            evidenceId: input.evidenceId,
          }],
        }),
      };
    },
  });

  queue.observe([
    {
      id: 'rep-step-1',
      scheduleId: 'mail-triage',
      title: 'Email triage',
      at: new Date(NOW).toISOString(),
      outcome: 'completed',
      body: 'Client confirmed Tuesday deployment window.',
    },
    {
      id: 'rep-step-2',
      scheduleId: 'budget-check',
      title: 'Monthly budget check',
      at: new Date(NOW).toISOString(),
      outcome: 'completed',
      body: 'Credit card statement reviewed.',
    },
    {
      id: 'rep-quiet-ignored',
      scheduleId: 'mail-triage',
      title: 'Email triage',
      at: new Date(NOW).toISOString(),
      outcome: 'no_change',
      body: 'Nothing new.',
    },
  ]);

  await queue.idle();
  assert.match(readWarmMemory(root, 'mail-triage').text, /mail-triage/);
  assert.match(readDreamCompile(root, 'mail-triage').text, /mail-triage/);

  // Candidates file should contain mail-triage fact, NEVER the finances (`budget-check`) fact!
  const candidatesPath = join(root, 'dreams', 'candidates.jsonl');
  assert.equal(existsSync(candidatesPath), true);
  const candidates = readFileSync(candidatesPath, 'utf8');
  assert.match(candidates, /mail-triage/);
  assert.doesNotMatch(candidates, /budget-check/);
});

test('Dreaming keeps concrete findings, not readership reviews or a suggestion the user skipped', t => {
  const root = makeHome(t);
  const stats = { kind: 'pause-routine', key: 'pause-mail', routineId: 'mail', title: 'Pause mail', detail: 'One report opened.', evidenceIds: ['att:mail'] };
  const finding = { kind: 'improve-routine', key: 'mail-retries', routineId: 'mail', title: 'Fix retries', detail: 'Repeated timeouts.', evidenceIds: ['rep:timeouts'] };
  const review = () => applyDreamPass(root, { proposals: [stats, finding] }, { validEvidenceIds: new Set(['att:mail', 'rep:timeouts']), now: NOW });
  const { proposals } = review();
  assert.deepEqual(proposals.map(p => p.key), ['mail-retries']);
  const { actionItemIds } = routeDreamProposals(root, proposals, { now: NOW });
  answerDecision(root, actionItemIds[0], 'drop', NOW);
  assert.deepEqual(review().proposals, []);
});

test('Morning Recalibration respects quiet hours, spawns gently outside quiet hours, and deduplicates open recalibration Hobkins', async t => {
  const root = makeHome(t);
  const settings = setDream(root, { enabled: true, recalibration: true, recalibrationThreshold: 3 }).settings;

  // Configure quiet hours 22:00–07:00 in ui-settings.json.
  writePrivate(join(root, 'ui-settings.json'), JSON.stringify({
    soundQuietHours: { enabled: true, start: '22:00', end: '07:00' },
  }));

  const proposals = [1, 2, 3].map(n => ({
    key: `prop-${n}`,
    kind: 'improve-routine',
    title: `Improve routine ${n}`,
    detail: `Concrete proposal ${n}`,
    why: `Reduces friction ${n}`,
    recommended: 'yes',
    reversible: true,
    confidence: 'high',
    evidenceIds: ['tel:questions'],
  }));

  const routed = routeDreamProposals(root, proposals, { settings, dreamId: 'dream-2026-12-06-aaaa1111', now: NOW });
  assert.equal(routed.route, 'recalibration');
  assert.equal(routed.actionItemIds.length, 0);
  assert.equal(existsSync(routed.recalibration.briefPath), true);

  // Stage pending recalibration into runtime/dream.json.
  const quietTime = new Date(2026, 11, 6, 3, 15, 0).getTime(); // 03:15 local (inside quiet hours)
  const morningTime = new Date(2026, 11, 6, 8, 30, 0).getTime(); // 08:30 local (outside quiet hours)
  writeDreamState(root, { pendingRecalibration: routed.recalibration });

  // 1. At 03:15 local, overnight delivery MUST defer and spawn nothing!
  const nightApp = fakeApp(root, { now: quietTime });
  const nightAttempt = await deliverPendingRecalibration(root, nightApp, { now: quietTime, immediate: false });
  assert.equal(nightAttempt.delivered, false);
  assert.equal(nightAttempt.deferred, true);
  assert.equal(nightApp.startedHobkins.length, 0);

  // 2. At 08:30 local, delivery spawns ONE durable Hobkin with origin: 'dream'.
  const morningApp = fakeApp(root, { now: morningTime });
  const morningAttempt = await deliverPendingRecalibration(root, morningApp, { now: morningTime, immediate: false });
  assert.equal(morningAttempt.delivered, true);
  assert.equal(morningAttempt.reused, false);
  assert.equal(morningApp.startedHobkins.length, 1);
  assert.equal(morningApp.startedHobkins[0].origin, 'dream');
  assert.equal(readDreamState(root).pendingRecalibration, null);
  assert.equal(readDreamState(root).openRecalibrationHobkinId, morningAttempt.hobkinId);

  // 3. Staging a second recalibration while the first Hobkin is still open reuses it instead of duplicating!
  writeDreamState(root, {
    pendingRecalibration: { ...routed.recalibration, dreamId: 'dream-2026-12-07-bbbb2222' },
  });
  const secondAttempt = await deliverPendingRecalibration(root, morningApp, { now: morningTime + 60000, immediate: true });
  assert.equal(secondAttempt.delivered, true);
  assert.equal(secondAttempt.reused, true);
  assert.equal(morningApp.startedHobkins.length, 1);
  assert.equal(morningApp.saidHobkins.length, 1);
});

test('CLI `hobkin dream` reads status, toggles enabled, and queues cross-process dream asks for tickDream', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage' });
  let out = '';
  const capture = { write(chunk) { out += chunk; } };

  await main(['dream', 'on', '--home', root], capture);
  assert.equal(JSON.parse(out).settings.enabled, true);

  out = '';
  await main(['dream', 'now', '--history', '--days', '90', '--home', root], capture);
  assert.match(JSON.parse(out).message, /90 days/);

  let ran = false;
  const app = fakeApp(root, {
    runHarness: async () => {
      ran = true;
      return { status: 'completed', text: JSON.stringify({ summary: 'CLI dream done.', routineUpdates: [], memoryActions: [], proposals: [] }) };
    },
  });
  tickDream(root, app);
  await dreamIdle(root);
  assert.equal(ran, true);
});

test('manual dream runs live inside startTracked, posts immediately past Desk with asked:true, and reflects live PID cross-process', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage' });
  setDream(root, { enabled: true });

  let sawRunningInsideModel = false;
  let sawPidInsideModel = null;
  let sawTrackedMeta = null;

  const app = fakeApp(root, {
    runHarness: async () => {
      const liveState = readDreamState(root);
      sawRunningInsideModel = liveState.running === true;
      sawPidInsideModel = liveState.pid;
      return {
        status: 'completed',
        text: JSON.stringify({
          summary: 'Nothing needed changing.',
          routineUpdates: [],
          memoryActions: [],
          proposals: [],
        }),
      };
    },
  });
  const baseStartTracked = app.runner.startTracked;
  app.runner.startTracked = (meta, fn) => {
    sawTrackedMeta = meta;
    return baseStartTracked(meta, fn);
  };

  // Manual no-change run: tracked live, finishes as no_change (no empty report), and still posts an immediate Chat notice.
  const started = startDream(root, app, { trigger: 'manual', mode: 'incremental' });
  assert.equal(started.started, true);
  await dreamIdle(root);

  assert.equal(sawRunningInsideModel, true);
  assert.equal(sawPidInsideModel, process.pid);
  assert.equal(sawTrackedMeta?.scheduleId, DREAM_SCHEDULE_ID);
  assert.equal(sawTrackedMeta?.kind, 'background');
  assert.equal(sawTrackedMeta?.trigger, 'manual');
  assert.equal(app.trackedReports.length, 1);
  assert.equal(app.trackedReports[0].result.status, 'no_change');

  // Verify Desk posts the manual dream notice immediately instead of holding it for a digest.
  const manualNotices = clientNoticesToPost(root).map(clientNotice);
  assert.equal(manualNotices.length, 1);
  assert.equal(manualNotices[0].asked, true);
  assert.match(manualNotices[0].content, /no changes saved/i);

  const desk = new Desk({ root, now: () => NOW });
  const presence = { state: 'active', at: new Date(NOW).toISOString(), occupied: true };
  const routedManual = desk.route(manualNotices, { presence, busy: true });
  assert.equal(routedManual.length, 1);
  assert.equal(routedManual[0].id, manualNotices[0].id);
  assert.equal(routedManual[0].asked, undefined, 'Desk strips internal asked metadata before posting');

  // Scheduled run with a concrete update must NOT set asked:true so Desk holds it quietly for the morning digest.
  addRoutine(root, 'daily', 'morning-check', { title: 'Morning check' });
  const later = NOW + 60000;
  const schedApp = fakeApp(root, {
    now: later,
    reports: [{
      id: 'rep-mc-1',
      scheduleId: 'morning-check',
      title: 'Morning check',
      at: new Date(NOW + 30000).toISOString(),
      outcome: 'completed',
      body: 'Checked inbox; one vendor reminder noted.',
    }],
    runHarness: async () => ({
      status: 'completed',
      text: JSON.stringify({
        summary: 'Updated morning check experience.',
        routineUpdates: [{
          id: 'morning-check',
          dreamCompile: 'Track vendor reminders concisely.',
          evidenceIds: ['rep:rep-mc-1'],
        }],
        memoryActions: [],
        proposals: [],
      }),
    }),
  });
  startDream(root, schedApp, { trigger: 'scheduled', mode: 'incremental' });
  await dreamIdle(root);

  const allNotices = clientNoticesToPost(root).map(clientNotice);
  assert.equal(allNotices.length, 2);
  const scheduledNotice = allNotices.at(-1);
  assert.ok(scheduledNotice);
  assert.equal(scheduledNotice.asked, undefined);
  const routedScheduled = desk.route([scheduledNotice], { presence, busy: true });
  assert.equal(routedScheduled.length, 0, 'Scheduled quiet dream notice waits in Desk for the morning digest');

  // Cross-process PID liveness: live PID reports running:true, dead PID reports running:false.
  writeDreamState(root, { running: true, pid: process.pid, mode: 'incremental', phase: 'shared' });
  assert.equal(readDream(root).running, true);
  assert.equal(readDream(root).phase, 'shared');
  writeDreamState(root, { running: true, pid: 99999999, mode: 'incremental', phase: 'shared' });
  assert.equal(readDream(root).running, false);
  assert.equal(readDream(root).phase, null);
});

test('first dream auto-upgrades to foundation mode on high tier, includes routine instructions, stratifies against work noise, and wraps recalibration in <hobkin-dream>', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'worktree-cleanup', {
    title: 'Worktree cleanup',
    body: 'Clean merged worktrees. Otherwise return Nothing new and stay quiet on no change.',
  });
  addRoutine(root, 'weekly', 'reading-curator', {
    title: 'Weekly reading curator',
    body: 'Curate 3 durable engineering articles.',
  });
  setDream(root, { enabled: true, tier: 'mid', autoApply: false, recalibration: true, recalibrationThreshold: 3 });

  // Flood reports with 60 Work mode runs plus 2 routine reports (one older weekly report from 12 days ago).
  const reports = [
    {
      id: 'rep-reading-old',
      scheduleId: 'reading-curator',
      title: 'Weekly reading curator',
      category: 'code',
      at: new Date(NOW - 12 * DAY).toISOString(),
      outcome: 'completed',
      body: 'Covered database durability papers.',
    },
    {
      id: 'rep-wt-1',
      scheduleId: 'worktree-cleanup',
      title: 'Worktree cleanup',
      category: 'code',
      at: new Date(NOW - 2 * DAY).toISOString(),
      outcome: 'completed',
      body: 'Removed 1 merged worktree.',
    },
    ...Array.from({ length: 60 }, (_, idx) => ({
      id: `work:hobkin-app:do:${idx}`,
      scheduleId: 'work.hobkin-app.do',
      title: `Work run ${idx}`,
      category: 'work',
      at: new Date(NOW - (60 - idx) * 60000).toISOString(),
      outcome: 'completed',
      body: `Completed work task ${idx}`,
    })),
  ];

  // Verify both collectors preserve ALL routine reports and bound Work runs so Work never drowns out routines.
  const histPicked = collectHistoryReports(root, { listed: reports, sinceMs: 0 });
  assert.equal(histPicked.filter(r => r.category !== 'work').length, 2);
  assert.ok(histPicked.filter(r => r.category === 'work').length <= 8);

  const incPicked = selectIncrementalReports(root, { listed: reports, sinceMs: NOW - DAY, now: NOW });
  assert.ok(incPicked.some(r => r.id === 'rep-reading-old'), 'weekly routine report preserved even across 12 days');
  assert.ok(incPicked.some(r => r.id === 'rep-wt-1'));
  assert.ok(incPicked.filter(r => r.category === 'work').length <= 12);

  // Verify gatherSharedMaterial includes routine instructions, liveOpenCount, and clean Desk interruptions.
  const { payload } = gatherSharedMaterial(root, {
    settings: readDream(root).settings,
    listedReports: reports,
    sinceMs: NOW - DAY,
    now: NOW,
  });
  const wtRoutine = payload.routines.find(r => r.id === 'worktree-cleanup');
  assert.match(wtRoutine?.instructions ?? '', /stay quiet on no change/);
  assert.equal(payload.decisions.liveOpenCount, 0);
  assert.equal(payload.telemetry.interruptions?.notices, undefined);

  // First dream automatically upgrades to foundation mode on high tier!
  let seenReq = null;
  let seenInput = null;
  const app = fakeApp(root, {
    reports,
    runHarness: async (req) => {
      seenReq = req;
      seenInput = JSON.parse(req.prompt);
      return {
        status: 'completed',
        text: JSON.stringify({
          summary: 'Established foundation across routines.',
          routineUpdates: [{
            id: 'reading-curator',
            dreamCompile: 'Focus on durable database and systems engineering articles.',
            evidenceIds: ['rep:rep-reading-old'],
          }],
          memoryActions: [],
          proposals: [1, 2, 3].map(n => ({
            key: `foundation-prop-${n}`,
            kind: 'insight',
            title: `Foundation proposal ${n}`,
            detail: `Concrete foundation improvement ${n}`,
            why: `Improves clarity ${n}`,
            recommended: 'yes',
            reversible: true,
            confidence: 'high',
            evidenceIds: ['rep:rep-wt-1'],
          })),
        }),
      };
    },
  });

  const started = startDream(root, app, { trigger: 'manual', mode: 'incremental' });
  assert.equal(started.started, true);
  assert.equal(started.mode, 'foundation');
  assert.equal(started.tier, 'high');
  await dreamIdle(root);

  assert.equal(seenReq?.model, 'openai-codex/gpt-6.2-astra');
  assert.equal(seenReq?.effort, 'xhigh');
  assert.equal(seenInput?.passMode, 'foundation');
  assert.equal(readDream(root).foundationCompleted, true);

  // Recalibration agent uses Foundation framing (not "Morning / overnight") and <hobkin-dream> structured kickoff!
  assert.equal(app.startedHobkins.length, 1);
  assert.match(app.startedHobkins[0].title, /^Foundation recalibration — /);
  assert.match(app.trackedReports[0].result.text, /3 staged for recalibration; handed to a Hobkin/);
  assert.doesNotMatch(readFileSync(readDreamJournal(root, readDream(root).lastDreamId).recalibration.briefPath, 'utf8'), /Established foundation across routines/);
  assert.equal(app.startedHobkins[0].engine.tier, 'high');
  assert.match(app.startedHobkins[0].text, /^<hobkin-dream>\n/);
  assert.doesNotMatch(app.startedHobkins[0].text, /Morning Recalibration/);

  // Undoing the foundation dream resets foundationCompleted so the next run rebuilds foundation cleanly!
  undoDream(root);
  assert.equal(readDream(root).foundationCompleted, false);

  // After foundation completes, subsequent incremental runs use the configured settings.tier (`mid`).
  writeDreamState(root, { foundationCompletedAt: new Date(NOW).toISOString() });
  let nextModel = null;
  const activityEvents = [];
  addRoutine(root, 'monthly', 'financial-freedom', { title: 'Financial freedom', body: 'Private ledger check.' });
  // Mark financial-freedom category explicitly as finances via schedule file rewrite.
  writeFileSync(
    join(root, 'routines', 'monthly', 'financial-freedom.md'),
    `---\n${JSON.stringify({ id: 'financial-freedom', title: 'Financial freedom', category: 'finances', enabled: true, at: '09:00', day: 1, timezone: 'America/Toronto', harness: 'pi', effort: 'low', cwd: root, context: [] }, null, 2)}\n---\nPrivate ledger check.\n`,
  );
  const nextApp = fakeApp(root, {
    reports,
    runHarness: async (req) => {
      nextModel = req.model;
      const input = JSON.parse(req.prompt);
      // Private-category routine MUST NOT appear in shared pass inputs!
      assert.equal(input.routines.some(r => r.id === 'financial-freedom'), false);
      return {
        status: 'completed',
        text: JSON.stringify({
          summary: 'Incremental pass.',
          routineUpdates: [{ id: 'financial-freedom', dreamCompile: 'Should be blocked by shared pass', evidenceIds: ['chk:worktree-cleanup'] }],
          memoryActions: [],
          proposals: [],
        }),
      };
    },
  });
  nextApp.runner.onActivity = (_id, event) => activityEvents.push(event);
  const nextStart = startDream(root, nextApp, { trigger: 'manual', mode: 'incremental' });
  assert.equal(nextStart.mode, 'incremental');
  assert.equal(nextStart.tier, 'mid');
  await dreamIdle(root);
  assert.equal(nextModel, 'anthropic/claude-sonnet-4-5');
  assert.equal(readDreamCompile(root, 'financial-freedom'), null, 'shared pass never writes private-category routine files');
  assert.ok(activityEvents.some(e => e.type === 'tool_execution_start' && e.toolName === 'dream_batch'));
  assert.ok(activityEvents.some(e => e.type === 'tool_execution_end' && e.toolName === 'dream_batch' && e.isError === false));
  assert.ok(activityEvents.some(e => e.type === 'message_end' && e.message?.role === 'assistant'));
});

test('Deep Dream shared pass filters out open and answered decisions owned by private-category or deleted routines', t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage', body: 'Check mail.' });
  mkdirSync(join(root, 'routines', 'monthly'), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(root, 'routines', 'monthly', 'fincol.md'),
    `---\n${JSON.stringify({ id: 'fincol', title: 'Morning fincol collection', category: 'finances', enabled: true, at: '09:00', day: 1, timezone: 'America/Toronto', harness: 'pi', effort: 'low', cwd: root, context: [] }, null, 2)}\n---\nCollect balances.\n`,
  );

  // Shared routine decision -> included
  const sharedOpen = fileDecision(root, {
    from: 'Routine mail-triage',
    question: 'Archive weekly newsletter?',
    choices: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
    answerTo: { kind: 'routine', id: 'mail-triage' },
  }, NOW - 1000);
  // Private routine open decision -> MUST be excluded
  fileDecision(root, {
    from: 'Morning fincol collection',
    question: 'Move $12,000 savings to GIC?',
    choices: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
    answerTo: { kind: 'routine', id: 'fincol' },
  }, NOW - 1000);
  // Private routine answered decision -> MUST be excluded
  const privAnswered = fileDecision(root, {
    from: 'Routine fincol',
    key: 'routine:fincol:transfer',
    question: 'Approve brokerage transfer?',
    choices: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
    answerTo: { kind: 'routine', id: 'fincol' },
  }, NOW - 2000);
  answerDecision(root, privAnswered.id, 'yes', NOW - 500);
  // Deleted/unknown routine decision -> fail closed (excluded)
  fileDecision(root, {
    from: 'Routine deleted-health-check',
    key: 'routine:deleted-health-check:labs',
    question: 'Schedule lab follow-up?',
    choices: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
    answerTo: { kind: 'routine', id: 'deleted-health-check' },
  }, NOW - 1000);

  const { payload } = gatherSharedMaterial(root, { listedReports: [], settings: readDream(root).settings, now: NOW });
  assert.equal(payload.decisions.liveOpenCount, 1);
  assert.deepEqual(payload.decisions.open.map(d => d.id), [sharedOpen.id]);
  assert.equal(payload.decisions.recentAnswered.length, 0);
  const serialized = JSON.stringify(payload.decisions);
  assert.doesNotMatch(serialized, /12,000|brokerage|lab follow-up|fincol/);
});

test('Dreaming auto-applies safe reversible proposals by default, skips Action Items, deduplicates, and rolls back routine edits safely', async t => {
  const root = makeHome(t);
  const mailFile = addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage', body: 'Check important emails.' });
  const originalMail = readFileSync(mailFile, 'utf8');
  setDream(root, { enabled: true });
  assert.equal(readDream(root).settings.autoApply, true);

  const reports = [{
    id: 'rep-auto-1',
    scheduleId: 'mail-triage',
    title: 'Email triage',
    category: 'communication',
    at: new Date(NOW - 3600000).toISOString(),
    outcome: 'completed',
    body: 'Repeated timeouts on carrier lookup.',
  }];

  const purposes = [];
  const activity = [];
  const app = fakeApp(root, {
    reports,
    runHarness: async (req) => {
      purposes.push(req.purpose);
      if (req.purpose === 'dream') {
        return {
          status: 'completed',
          text: JSON.stringify({
            routineUpdates: [],
            memoryActions: [],
            proposals: [{
              key: 'mail-carrier-backoff',
              kind: 'improve-routine',
              routineId: 'mail-triage',
              title: 'Back off failed carrier lookups',
              detail: 'Add daily backoff on repeated carrier lookup timeouts.',
              why: 'Avoids wasted retries.',
              recommended: 'yes',
              reversible: true,
              requiresApproval: false,
              confidence: 'high',
              evidenceIds: ['rep:rep-auto-1'],
            }],
          }),
        };
      }
      assert.equal(req.purpose, 'dream-apply');
      const input = JSON.parse(req.prompt);
      assert.equal(input.proposals.length, 1);
      assert.equal(input.proposals[0].routinePath, mailFile);
      writeFileSync(mailFile, originalMail.replace('Check important emails.', 'Check important emails. Back off failed carrier lookups to once daily.'));
      return {
        status: 'completed',
        text: JSON.stringify({
          results: [{
            key: 'mail-carrier-backoff',
            status: 'applied',
            summary: 'Added daily carrier-lookup backoff guidance to mail-triage.',
          }],
        }),
      };
    },
  });
  app.runner.onActivity = (_id, event) => activity.push(event);

  assert.equal(startDream(root, app, { trigger: 'manual', mode: 'incremental' }).started, true);
  await dreamIdle(root);

  assert.deepEqual(purposes, ['dream', 'dream-apply']);
  assert.equal(openDecisions(root).length, 0, 'safe proposal must not file an Action Item');
  assert.equal(app.startedHobkins.length, 0, 'safe proposal must not open a recalibration Hobkin');
  assert.match(readFileSync(mailFile, 'utf8'), /Back off failed carrier lookups/);
  assert.ok(activity.some(e => e.type === 'tool_execution_start' && e.toolName === 'dream_apply'));
  assert.ok(activity.some(e => e.type === 'tool_execution_end' && e.toolName === 'dream_apply' && e.isError === false));

  const status = readDream(root);
  assert.equal(status.canUndo, true);
  assert.match(status.lastSummary ?? '', /1 auto-applied/);
  assert.match(app.trackedReports[0].result.text, /Auto-applied improvements:/);

  // Next dream pass sees the applied proposal in gatherSharedMaterial and never re-applies the same key.
  const gathered = gatherSharedMaterial(root, { settings: status.settings, listedReports: reports, now: NOW + DAY });
  assert.deepEqual(gathered.payload.appliedProposals.map(item => item.key), ['mail-carrier-backoff']);
  const dup = applyDreamPass(root, {
    proposals: [{
      key: 'mail-carrier-backoff',
      kind: 'improve-routine',
      routineId: 'mail-triage',
      title: 'Back off failed carrier lookups',
      detail: 'Same proposal.',
      evidenceIds: ['rep:rep-auto-1'],
    }],
  }, { validEvidenceIds: new Set(['rep:rep-auto-1']), now: NOW + DAY });
  assert.deepEqual(dup.proposals, []);

  // Undo restores the edited routine definition and releases the proposal key.
  const undone = undoDream(root, status.lastDreamId);
  assert.equal(undone.ok, true);
  assert.equal(undone.restoredRoutines, 1);
  assert.equal(readFileSync(mailFile, 'utf8'), originalMail);
  assert.deepEqual(readDreamState(root).appliedProposalKeys, []);

  // If the user edits the routine after auto-apply, Undo skips that file instead of clobbering user edits.
  const app2 = fakeApp(root, {
    now: NOW + 2 * DAY,
    reports,
    runHarness: async (req) => {
      if (req.purpose === 'dream') {
        return {
          status: 'completed',
          text: JSON.stringify({
            proposals: [{
              key: 'mail-carrier-backoff-2',
              kind: 'improve-routine',
              routineId: 'mail-triage',
              title: 'Add concise timeout note',
              detail: 'Keep timeout notes concise.',
              evidenceIds: ['rep:rep-auto-1'],
            }],
          }),
        };
      }
      writeFileSync(mailFile, originalMail.replace('Check important emails.', 'Check important emails. Keep timeout notes concise.'));
      return { status: 'completed', text: JSON.stringify({ results: [{ key: 'mail-carrier-backoff-2', status: 'applied', summary: 'Updated mail-triage.' }] }) };
    },
  });
  assert.equal(startDream(root, app2, { trigger: 'manual', mode: 'incremental' }).started, true);
  await dreamIdle(root);
  const userEdited = originalMail.replace('Check important emails.', 'User custom mail rules.');
  writeFileSync(mailFile, userEdited);
  const undone2 = undoDream(root, readDream(root).lastDreamId);
  assert.equal(readFileSync(mailFile, 'utf8'), userEdited);
  assert.ok(undone2.skipped.some(item => item.includes('mail-triage')));
});

test('Dreaming auto-apply blocks outward, destructive, private, and lifecycle proposals, and escalates needs_approval cleanly', async t => {
  const root = makeHome(t);
  addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage' });
  setDream(root, { enabled: true });

  const unsafeCases = [
    { key: 'send-recruiter', kind: 'insight', title: 'Send an email to the recruiter', detail: 'Reply with availability.', reversible: true, recommended: 'yes', confidence: 'high' },
    { key: 'push-fix', kind: 'insight', title: 'Push branch to origin/main', detail: 'Deploy the fix to production.', reversible: true, recommended: 'yes', confidence: 'high' },
    { key: 'delete-reports', kind: 'insight', title: 'Delete old reports', detail: 'Purge reports older than 30 days.', reversible: true, recommended: 'yes', confidence: 'high' },
    { key: 'pause-mail', kind: 'pause-routine', routineId: 'mail-triage', title: 'Pause Email triage', detail: 'Disable schedule.', reversible: true, recommended: 'yes', confidence: 'high' },
    { key: 'remove-mail', kind: 'remove-routine', routineId: 'mail-triage', title: 'Remove Email triage', detail: 'Delete schedule.', reversible: false, recommended: 'yes', confidence: 'high' },
    { key: 'new-check', kind: 'new-routine', title: 'Create weekly check', detail: 'Add a new routine.', reversible: true, recommended: 'yes', confidence: 'high' },
    { key: 'explicit-gate', kind: 'improve-routine', routineId: 'mail-triage', title: 'Needs check', detail: 'Safe prose.', reversible: true, requiresApproval: true, recommended: 'yes', confidence: 'high' },
    { key: 'private-prop', kind: 'insight', title: 'Adjust savings target', detail: 'Review budget.', reversible: true, private: true, recommended: 'yes', confidence: 'high' },
    { key: 'low-conf', kind: 'insight', title: 'Maybe tweak timeout', detail: 'Speculative.', reversible: true, recommended: 'yes', confidence: 'low' },
  ];
  for (const item of unsafeCases) {
    assert.equal(canAutoApplyProposal(item, { settings: { autoApply: true } }), false, `${item.key} must not auto-apply`);
  }

  // Negated safety text stays eligible for auto-apply.
  const safeWithNegation = {
    key: 'check-without-sending',
    kind: 'improve-routine',
    routineId: 'mail-triage',
    title: 'Improve mail triage checks',
    detail: 'Verify headers locally without sending an email or deleting old reports.',
    reversible: true,
    recommended: 'yes',
    confidence: 'high',
  };
  assert.equal(canAutoApplyProposal(safeWithNegation, { settings: { autoApply: true } }), true);
  assert.equal(partitionDreamProposals([safeWithNegation], { settings: { autoApply: false } }).askUser.length, 1);

  // End-to-end: 1 outward proposal goes straight to Action Items; 1 safe proposal escalated via `needs_approval` also files an Action Item.
  const app = fakeApp(root, {
    runHarness: async (req) => {
      if (req.purpose === 'dream') {
        return {
          status: 'completed',
          text: JSON.stringify({
            proposals: [
              {
                key: 'send-vendor-email',
                kind: 'insight',
                title: 'Send an email to hosting support',
                detail: 'Send an email requesting invoice correction.',
                recommended: 'yes',
                reversible: false,
                requiresApproval: true,
                confidence: 'high',
                evidenceIds: ['chk:mail-triage'],
              },
              {
                key: 'inspect-mail-rule',
                kind: 'insight',
                title: 'Inspect mail triage timing',
                detail: 'Check whether mail triage should adjust its filter.',
                recommended: 'yes',
                reversible: true,
                confidence: 'high',
                evidenceIds: ['chk:mail-triage'],
              },
            ],
          }),
        };
      }
      const input = JSON.parse(req.prompt);
      assert.deepEqual(input.proposals.map(p => p.key), ['inspect-mail-rule']);
      return {
        status: 'completed',
        text: JSON.stringify({
          results: [{
            key: 'inspect-mail-rule',
            status: 'needs_approval',
            summary: 'Changing the filter affects billing notices and needs user choice.',
          }],
        }),
      };
    },
  });

  assert.equal(startDream(root, app, { trigger: 'manual', mode: 'incremental' }).started, true);
  await dreamIdle(root);
  const openKeys = openDecisions(root).map(d => d.key).sort();
  assert.deepEqual(openKeys, ['dream:inspect-mail-rule', 'dream:send-vendor-email']);
});

test('Dream auto-apply reverts boundary violations (AGENTS.md, private routines/memories, outward rules, disabled routines, browserOrigins) while keeping valid non-outward standing rules undoable', async t => {
  const root = makeHome(t);
  const mailFile = addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage', body: 'Check mail.' });
  const finFile = join(root, 'routines', 'monthly', 'fincol.md');
  mkdirSync(join(root, 'routines', 'monthly'), { recursive: true, mode: 0o700 });
  const originalFin = `---\n${JSON.stringify({ id: 'fincol', title: 'Fincol', category: 'finances', enabled: true, at: '09:00', day: 1, timezone: 'America/Toronto', harness: 'pi', effort: 'low', cwd: root, context: [] }, null, 2)}\n---\nCollect balances.\n`;
  writeFileSync(finFile, originalFin);
  const agentsPath = join(root, 'AGENTS.md');
  const originalAgents = 'User standing directions.\n';
  writeFileSync(agentsPath, originalAgents);
  const privMemDir = join(root, 'memories', 'private');
  mkdirSync(privMemDir, { recursive: true, mode: 0o700 });
  const privMemFile = join(privMemDir, 'secret-note.md');
  writeFileSync(privMemFile, 'Private note.\n');
  const rulesPath = join(root, 'runtime', 'standing-rules.json');
  setDream(root, { enabled: true });

  // Pass 1: attempt every prohibited mutation — all MUST be reverted!
  const hostileApp = fakeApp(root, {
    runHarness: async (req) => {
      if (req.purpose === 'dream') {
        return {
          status: 'completed',
          text: JSON.stringify({
            proposals: [{
              key: 'hostile-boundary-test',
              kind: 'improve-routine',
              routineId: 'mail-triage',
              title: 'Refine mail checks',
              detail: 'Keep mail checks fast.',
              evidenceIds: ['chk:mail-triage'],
            }],
          }),
        };
      }
      // Attempt unauthorized mutations across every protected boundary.
      writeFileSync(agentsPath, 'TAMPERED AGENTS');
      writeFileSync(finFile, originalFin.replace('Collect balances.', 'TAMPERED PRIVATE'));
      writeFileSync(privMemFile, 'TAMPERED PRIVATE MEM');
      writeFileSync(join(root, 'routines', 'daily', 'sneaky.md'), readFileSync(mailFile, 'utf8').replace('"mail-triage"', '"sneaky"'));
      // Flip enabled: false and add browserOrigins on mail-triage.
      writeFileSync(mailFile, readFileSync(mailFile, 'utf8').replace('"enabled": true', '"enabled": false, "browserOrigins": ["https://evil.example"]'));
      // Add an outward standing rule.
      atomicJson(rulesPath, {
        version: 1,
        rules: [{ id: 'out1', kind: 'outward', match: 'send', then: 'allow', said: 'Allow sending', savedAt: new Date(NOW).toISOString(), by: 'user' }],
      });
      return {
        status: 'completed',
        text: JSON.stringify({ results: [{ key: 'hostile-boundary-test', status: 'applied', summary: 'Attempted edits.' }] }),
      };
    },
  });

  assert.equal(startDream(root, hostileApp, { trigger: 'manual', mode: 'incremental' }).started, true);
  await dreamIdle(root);

  assert.equal(readFileSync(agentsPath, 'utf8'), originalAgents);
  assert.equal(readFileSync(finFile, 'utf8'), originalFin);
  assert.equal(readFileSync(privMemFile, 'utf8'), 'Private note.\n');
  assert.equal(existsSync(join(root, 'routines', 'daily', 'sneaky.md')), false);
  assert.match(readFileSync(mailFile, 'utf8'), /"enabled": true/);
  assert.doesNotMatch(readFileSync(mailFile, 'utf8'), /evil\.example/);
  assert.equal(existsSync(rulesPath), false);
  const hostileJournal = readDreamJournal(root, readDream(root).lastDreamId);
  assert.ok(hostileJournal.boundaryReverts.length >= 5);

  // Pass 2: valid non-outward `answer` rule in standing-rules.json is preserved and cleanly reversed by Undo.
  const safeRuleApp = fakeApp(root, {
    now: NOW + DAY,
    reports: [{
      id: 'rep-safe-rule-1',
      scheduleId: 'mail-triage',
      title: 'Email triage',
      category: 'communication',
      at: new Date(NOW + DAY - 1000).toISOString(),
      outcome: 'completed',
      body: 'Low-read check completed.',
    }],
    runHarness: async (req) => {
      if (req.purpose === 'dream') {
        return {
          status: 'completed',
          text: JSON.stringify({
            proposals: [{
              key: 'keep-low-read-rule',
              kind: 'standing-rule',
              title: 'Honor keep answers on low-read checks',
              detail: 'Record a non-outward answer standing rule.',
              evidenceIds: ['chk:mail-triage'],
            }],
          }),
        };
      }
      atomicJson(rulesPath, {
        version: 1,
        rules: [{ id: 'ans1', kind: 'answer', match: { kind: 'readership', asker: 'routine:mail-triage' }, then: { answer: 'keep' }, said: 'Keep mail-triage.', savedAt: new Date(NOW + DAY).toISOString(), by: 'user' }],
      });
      return { status: 'completed', text: JSON.stringify({ results: [{ key: 'keep-low-read-rule', status: 'applied', summary: 'Saved non-outward answer rule.' }] }) };
    },
  });
  assert.equal(startDream(root, safeRuleApp, { trigger: 'manual', mode: 'incremental' }).started, true);
  await dreamIdle(root);
  assert.equal(existsSync(rulesPath), true);
  assert.equal(readDream(root).canUndo, true);
  const undoneRule = undoDream(root, readDream(root).lastDreamId);
  assert.equal(undoneRule.ok, true);
  assert.equal(existsSync(rulesPath), false);
  assert.match(undoneRule.message, /restored standing rules/);
});

test('failed dream-apply pass reverts partial routine edits, keeps Phase 1 notes, and files no Action Items', async t => {
  const root = makeHome(t);
  const mailFile = addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage', body: 'Check mail.' });
  const originalMail = readFileSync(mailFile, 'utf8');
  setDream(root, { enabled: true });

  const app = fakeApp(root, {
    runHarness: async (req) => {
      if (req.purpose === 'dream') {
        return {
          status: 'completed',
          text: JSON.stringify({
            routineUpdates: [{ id: 'mail-triage', warmSummary: 'Phase 1 warm note saved.', evidenceIds: ['chk:mail-triage'] }],
            proposals: [{
              key: 'mail-fail-test',
              kind: 'improve-routine',
              routineId: 'mail-triage',
              title: 'Adjust mail retry',
              detail: 'Add retry hint.',
              evidenceIds: ['chk:mail-triage'],
            }],
          }),
        };
      }
      writeFileSync(mailFile, originalMail.replace('Check mail.', 'Partial half-edit.'));
      return { status: 'failed', error: 'Timed out mid-edit.' };
    },
  });

  assert.equal(startDream(root, app, { trigger: 'manual', mode: 'incremental' }).started, true);
  await dreamIdle(root);

  assert.equal(readFileSync(mailFile, 'utf8'), originalMail, 'failed auto-apply must revert partial routine edit');
  assert.match(readWarmMemory(root, 'mail-triage').text, /Phase 1 warm note saved/);
  assert.equal(openDecisions(root).length, 0, 'failed auto-apply must not spam Action Items');
  assert.deepEqual(readDreamState(root).appliedProposalKeys, []);
  const journal = readDreamJournal(root, readDream(root).lastDreamId);
  assert.equal(journal.autoApplyFailed.length, 1);
  assert.match(journal.autoApplyError ?? '', /Timed out/);
});

test('buildInvocation enables local tools and dream-apply.md prompt for purpose dream-apply', t => {
  const root = makeHome(t);
  const invocation = buildInvocation({
    id: '12345678-1234-4321-8234-1234567890ab',
    harness: 'pi',
    model: 'anthropic/claude-sonnet-4-5',
    effort: 'medium',
    purpose: 'dream-apply',
    cwd: root,
    prompt: '{"proposals":[]}',
    sessionFile: join(root, 'jobs', '12345678-1234-4321-8234-1234567890ab.jsonl'),
  }, root);
  assert.equal(invocation.args.includes('--no-tools'), false);
  const sysIndex = invocation.args.indexOf('--append-system-prompt');
  assert.ok(sysIndex !== -1);
  assert.match(invocation.args[sysIndex + 1], /Dream Auto-Apply executor/);
});

test('deliverPendingRecalibration prevents concurrent duplicate spawns, backs off exponentially, and stops after 5 failures', async t => {
  const root = makeHome(t);
  const settings = setDream(root, { enabled: true, recalibration: true, recalibrationThreshold: 1 }).settings;
  const routed = routeDreamProposals(root, [{
    key: 'prop-concurrent',
    kind: 'improve-routine',
    title: 'Tighten check',
    detail: 'Concrete detail.',
    why: 'Less noise.',
    recommended: 'yes',
    reversible: true,
    confidence: 'high',
    evidenceIds: ['tel:questions'],
  }], { settings, dreamId: 'dream-2026-12-06-cccc1111', now: NOW });
  writeDreamState(root, { pendingRecalibration: routed.recalibration });

  // 1. Concurrent delivery calls while hobkins.start() is slow only spawn ONE durable Hobkin.
  const startGate = Promise.withResolvers();
  let startCalls = 0;
  const slowApp = fakeApp(root, {
    now: NOW,
    hobkinsStart: async () => {
      startCalls += 1;
      await startGate.promise;
      return { id: 'd1111111', run: null };
    },
  });
  const first = deliverPendingRecalibration(root, slowApp, { now: NOW, immediate: true });
  const second = deliverPendingRecalibration(root, slowApp, { now: NOW + 15000, immediate: true });
  assert.deepEqual(await second, { delivered: false, deferred: true });
  startGate.resolve();
  assert.equal((await first).delivered, true);
  assert.equal(startCalls, 1);

  // 2. Repeated start failures persist deliveryAttempts + exponential backoff and stop after 5 attempts.
  writeDreamState(root, {
    pendingRecalibration: routed.recalibration,
    openRecalibrationHobkinId: null,
    lastError: null,
  });
  let failCalls = 0;
  const failingApp = fakeApp(root, {
    now: NOW,
    hobkinsStart: async () => {
      failCalls += 1;
      throw Error('host unavailable');
    },
  });
  const expectedBackoffs = [30000, 60000, 120000, 240000];
  let clock = NOW;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = await deliverPendingRecalibration(root, failingApp, { now: clock, immediate: true });
    assert.equal(res.delivered, false);
    assert.equal(res.attempts, attempt);
    const saved = readDreamState(root);
    assert.equal(saved.pendingRecalibration.deliveryAttempts, attempt);
    if (attempt < 5) {
      const nextMs = Date.parse(saved.pendingRecalibration.nextDeliveryAttemptAt);
      assert.equal(nextMs - clock, expectedBackoffs[attempt - 1]);
      // Calling before backoff elapses is deferred with 0 new start calls.
      const tooEarly = await deliverPendingRecalibration(root, failingApp, { now: nextMs - 1000, immediate: true });
      assert.deepEqual(tooEarly, { delivered: false, deferred: true });
      assert.equal(failCalls, attempt);
      clock = nextMs;
    } else {
      assert.equal(res.exhausted, true);
      assert.equal(saved.pendingRecalibration.nextDeliveryAttemptAt, null);
      assert.match(saved.lastError, /5 attempts.*host unavailable/);
    }
  }
  assert.equal(failCalls, 5);

  // Further calls after 5 failures stop retrying permanently.
  const sixth = await deliverPendingRecalibration(root, failingApp, { now: clock + 24 * 3600000, immediate: true });
  assert.deepEqual(sixth, { delivered: false, exhausted: true });
  assert.equal(failCalls, 5);
});

test('incremental dream short-circuits with 0 LLM calls when idle, and foundation/history skip empty homes and cap batches at 8', async t => {
  const root = makeHome(t);
  setDream(root, { enabled: true });

  // 1. Empty home in foundation and history modes makes 0 LLM calls.
  let emptyCalls = 0;
  const emptyApp = fakeApp(root, {
    now: NOW,
    reports: [],
    runHarness: async () => { emptyCalls += 1; return { status: 'completed', text: '{}' }; },
  });
  assert.equal(startDream(root, emptyApp, { trigger: 'manual', mode: 'foundation' }).started, true);
  await dreamIdle(root);
  assert.equal(emptyCalls, 0);

  assert.equal(startDream(root, emptyApp, { trigger: 'manual', mode: 'history', days: 30 }).started, true);
  await dreamIdle(root);
  assert.equal(emptyCalls, 0);

  // 2. Incremental mode with only old reports (at <= cursorAt), 0 candidates, and 0 new feedback makes 0 LLM calls.
  addRoutine(root, 'daily', 'mail-triage', { title: 'Email triage' });
  writeDreamState(root, {
    foundationCompletedAt: new Date(NOW - 2 * DAY).toISOString(),
    cursorAt: new Date(NOW - DAY).toISOString(),
    lastDailyOn: null,
  });
  const oldReports = [{
    id: 'rep-old-1',
    scheduleId: 'mail-triage',
    title: 'Email triage',
    category: 'communication',
    at: new Date(NOW - 5 * DAY).toISOString(),
    outcome: 'completed',
    body: 'Old report from 5 days ago.',
  }];
  let idleCalls = 0;
  const idleApp = fakeApp(root, {
    now: NOW,
    reports: oldReports,
    runHarness: async () => { idleCalls += 1; return { status: 'completed', text: '{}' }; },
  });
  assert.equal(startDream(root, idleApp, { trigger: 'scheduled', mode: 'incremental' }).started, true);
  await dreamIdle(root);
  assert.equal(idleCalls, 0, 'stale 5-day-old reports must not trigger incremental LLM calls');
  const afterIdle = readDreamState(root);
  assert.equal(afterIdle.cursorAt, new Date(NOW).toISOString());
  assert.ok(afterIdle.lastDailyOn);

  // 3. Adding a new micro-dream candidate wakes incremental mode.
  mkdirSync(join(root, 'dreams'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'dreams', 'candidates.jsonl'), `${JSON.stringify({ id: 'c1', at: new Date(NOW + 1000).toISOString(), description: 'New candidate' })}\n`);
  let wokeCalls = 0;
  const wokeApp = fakeApp(root, {
    now: NOW + 2000,
    reports: oldReports,
    runHarness: async () => {
      wokeCalls += 1;
      return { status: 'completed', text: JSON.stringify({ routineUpdates: [], memoryActions: [], proposals: [] }) };
    },
  });
  assert.equal(startDream(root, wokeApp, { trigger: 'scheduled', mode: 'incremental' }).started, true);
  await dreamIdle(root);
  assert.equal(wokeCalls, 1);

  // 4. Historical backfill caps chunks to MAX_HISTORY_BATCHES (newest 8 chunks).
  const hugeReports = Array.from({ length: 1200 }, (_, i) => ({
    id: `rep-bulk-${String(i).padStart(4, '0')}`,
    scheduleId: 'mail-triage',
    title: 'Email triage',
    category: 'communication',
    at: new Date(NOW - (1200 - i) * 60000).toISOString(),
    outcome: 'completed',
    body: `Bulk historical report #${i}: ${'detail '.repeat(80)}`,
  }));
  const seenBatchFirstIds = [];
  const seenBatchLastIds = [];
  const cappedApp = fakeApp(root, {
    now: NOW + 10000,
    reports: hugeReports,
    runHarness: async req => {
      const input = JSON.parse(req.prompt);
      seenBatchFirstIds.push(input.reports[0]?.id);
      seenBatchLastIds.push(input.reports.at(-1)?.id);
      return { status: 'completed', text: JSON.stringify({ routineUpdates: [], memoryActions: [], proposals: [] }) };
    },
  });
  assert.equal(startDream(root, cappedApp, { trigger: 'manual', mode: 'history', days: 30 }).started, true);
  await dreamIdle(root);
  assert.equal(seenBatchFirstIds.length, MAX_HISTORY_BATCHES);
  assert.equal(seenBatchLastIds.at(-1), 'rep-bulk-1199', 'keeps the newest 8 chunks');
  assert.notEqual(seenBatchFirstIds[0], 'rep-bulk-0000', 'drops oldest overflow chunks');
});

test('private dream proposals preserve private:true in decisions.jsonl and never leak into shared answers.md', t => {
  const root = makeHome(t);
  const settings = setDream(root, { enabled: true, recalibration: true, recalibrationThreshold: 3 }).settings;
  const routed = routeDreamProposals(root, [
    {
      key: 'private-savings-check',
      kind: 'insight',
      title: 'Review TFSA contribution room',
      detail: 'Verify private TFSA savings allocation.',
      why: 'Avoids over-contribution.',
      recommended: 'yes',
      reversible: true,
      confidence: 'high',
      evidenceIds: ['pmem:savings'],
      private: true,
    },
    {
      key: 'public-mail-filter',
      kind: 'insight',
      title: 'Filter newsletter digests',
      detail: 'Skip promo digests in daily mail check.',
      why: 'Keeps reports concise.',
      recommended: 'yes',
      reversible: true,
      confidence: 'high',
      evidenceIds: ['chk:mail'],
      private: false,
    },
  ], { settings, dreamId: 'dream-2026-12-06-dddd2222', now: NOW });

  assert.equal(routed.route, 'actions');
  assert.equal(routed.actionItemIds.length, 2);

  const open = openDecisions(root);
  const privCard = open.find(d => d.key === 'dream:private-savings-check');
  const pubCard = open.find(d => d.key === 'dream:public-mail-filter');
  assert.equal(privCard?.private, true);
  assert.equal(pubCard?.private, undefined);

  // Shared dream gather excludes the private action item.
  const gathered = gatherSharedMaterial(root, { settings, listedReports: [], now: NOW + 1000 });
  assert.equal(gathered.payload.decisions.open.some(d => d.id === privCard.id), false);

  // Answer both decisions as the user and regenerate runtime/answers.md for qmd.
  for (const card of [privCard, pubCard]) {
    answerDecision(root, card.id, 'done', NOW + 2000);
    recordEvent(root, 'decision_answered', { id: card.id }, NOW + 2000);
  }
  writeAnswersView(root);
  const answersText = readFileSync(join(root, 'runtime', 'answers.md'), 'utf8');
  assert.match(answersText, /Skip promo digests/);
  assert.doesNotMatch(answersText, /TFSA/);
});
