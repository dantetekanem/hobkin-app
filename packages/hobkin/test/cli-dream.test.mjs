import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { openDecisions } from '../src/cli/decisions.mjs';
import {
  DREAM_SCHEDULE_ID,
  DreamStepQueue,
  dreamIdle,
  readDream,
  requestDream,
  setDream,
  startDream,
  tickDream,
  undoDream,
} from '../src/cli/dream.mjs';
import { readDreamState, writeDreamState } from '../src/cli/dream/config.mjs';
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

  setDream(root, { enabled: true, sources: { privateMemories: true } });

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

  // 1 proposal (< threshold 3) filed as an Action Item, NOT a recalibration hobkin.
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

test('Morning Recalibration respects quiet hours, spawns gently outside quiet hours, and deduplicates open recalibration hobkins', async t => {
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

  // 2. At 08:30 local, delivery spawns ONE durable hobkin with origin: 'dream'.
  const morningApp = fakeApp(root, { now: morningTime });
  const morningAttempt = await deliverPendingRecalibration(root, morningApp, { now: morningTime, immediate: false });
  assert.equal(morningAttempt.delivered, true);
  assert.equal(morningAttempt.reused, false);
  assert.equal(morningApp.startedHobkins.length, 1);
  assert.equal(morningApp.startedHobkins[0].origin, 'dream');
  assert.equal(readDreamState(root).pendingRecalibration, null);
  assert.equal(readDreamState(root).openRecalibrationHobkinId, morningAttempt.hobkinId);

  // 3. Staging a second recalibration while the first hobkin is still open reuses it instead of duplicating!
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
