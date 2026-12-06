import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { postClientNotice } from './client-notices.mjs';
import { atomicJson } from './config.mjs';
import { userDay } from './desk.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { loadSchedules } from './schedules.mjs';
import { readLocalView } from './view.mjs';
import { applyDreamPass, parseDreamJson, readDreamJournal, saveDreamJournal, undoDreamJournal } from './dream/apply.mjs';
import {
  DEFAULT_DREAM_SETTINGS,
  DREAM_MODES,
  DREAM_SCHEDULES,
  DREAM_TIERS,
  dreamBinding,
  dreamPaths,
  readDreamSettings,
  readDreamState,
  writeDreamSettings,
  writeDreamState,
} from './dream/config.mjs';
import { chunkHistoricalReports, collectReports, gatherPrivateMaterial, gatherSharedMaterial } from './dream/gather.mjs';
import { deliverPendingRecalibration, isInQuietWindow, routeDreamProposals } from './dream/recalibration.mjs';
import { DreamStepQueue, runDreamStep } from './dream/step-queue.mjs';

/**
 * Hobkin Dreaming Engine:
 * - Step-3 micro-dreaming on the go after routine reports (`DreamStepQueue`).
 * - Deep Dream consolidation (overnight in quiet hours, daily at a clock time, or on demand via "Start dreams now").
 * - Historical backfill (`mode: 'history'`) chunked chronologically over past reports.
 * - Strictly local execution on Pi with no tools; strict privacy partition between Shared and opt-in Private passes.
 * - Full rollback journal per dream (`undoDream`) and friction-gated Morning Recalibration routing.
 */

export const DREAM_SCHEDULE_ID = 'dream';
export { DEFAULT_DREAM_SETTINGS, DREAM_MODES, DREAM_SCHEDULES, DREAM_TIERS, DreamStepQueue, runDreamStep };

const DAY_MS = 86400000;
const TIME_LIMIT_MS = 240000;
const ALREADY_RUNNING = 'hobkin is already dreaming. Wait for this dream pass to finish.';
const NO_MODEL = 'hobkin has no local Pi model available for dreaming. Choose a model for Fast or Mid tier in Settings.';

// Single-flight promise map per resolved data root.
const runningByHome = new Map();
// Per-home tick cache so the 1s tick stays cheap.
const tickCache = new Map();

const plural = (count, singular, many = `${singular}s`) => `${count} ${count === 1 ? singular : many}`;

function localDay(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function canUndoDream(home, dreamId) {
  if (!dreamId) return false;
  const journal = readDreamJournal(home, dreamId);
  if (!journal || journal.undoneAt) return false;
  return (journal.routineFiles?.length ?? 0) > 0 || (journal.memoryChanges?.length ?? 0) > 0;
}

/** Reads complete dreaming settings + live runtime state for Settings UI and CLI. */
export function readDream(root) {
  const home = resolveDataRoot(root);
  const settings = readDreamSettings(home);
  const state = readDreamState(home);
  const running = runningByHome.has(home);
  return {
    settings,
    running,
    mode: running ? state.mode : null,
    phase: running ? state.phase : null,
    progress: running ? state.progress : null,
    lastDreamAt: state.lastDreamAt,
    lastDreamId: state.lastDreamId,
    lastSummary: state.lastSummary,
    canUndo: canUndoDream(home, state.lastDreamId),
    compiledRoutines: state.compiledRoutines ?? 0,
    pendingRecalibration: state.pendingRecalibration,
    openRecalibrationHobkinId: state.openRecalibrationHobkinId,
    lastError: state.lastError,
  };
}

/** Updates dreaming settings in `config.json` and returns the full `DreamStatus`. */
export function setDream(root, patch = {}) {
  const home = resolveDataRoot(root);
  writeDreamSettings(home, patch);
  return readDream(home);
}

/** Undoes a completed dream journal (defaults to the most recent dream). */
export function undoDream(root, dreamId) {
  const home = resolveDataRoot(root);
  if (runningByHome.has(home)) throw Error('Wait for the active dream to finish before undoing.');
  const target = dreamId ?? readDreamState(home).lastDreamId;
  if (!target) throw Error('No completed dream is available to undo.');
  const result = undoDreamJournal(home, target);
  if (readDreamState(home).lastDreamId === target) {
    writeDreamState(home, { lastSummary: result.message });
  }
  return result;
}

/** Leaves a cross-process request for the running hobkin to start dreaming on its next tick (CLI `hobkin dream now`). */
export function requestDream(root, { mode = 'incremental', days = 30 } = {}) {
  if (!DREAM_MODES.includes(mode)) throw Error(`Dream mode must be one of ${DREAM_MODES.join(', ')}.`);
  const home = resolveDataRoot(root);
  const { asked } = dreamPaths(home);
  const span = days === null ? null : (Number.isInteger(days) && days > 0 ? Math.min(days, 3650) : 30);
  atomicJson(asked, { version: 1, mode, days: span, at: new Date().toISOString() });
  return {
    message: mode === 'history'
      ? `Asked hobkin to rebuild memories and routine compiles from ${span ? `the last ${span} days of ` : 'all '}history. It starts within a second while hobkin runs.`
      : 'Asked hobkin to start dreaming now. It starts within a second while hobkin runs.',
  };
}

async function callDreamModel(home, app, binding, payload, signal) {
  const jobs = join(home, 'jobs');
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const limit = AbortSignal.timeout(TIME_LIMIT_MS);
  const answer = await app.runner.runHarness({
    ...binding,
    id,
    harness: 'pi',
    purpose: 'dream',
    cwd: home,
    prompt: JSON.stringify(payload),
    sessionFile: join(jobs, `${id}.jsonl`),
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
  });
  if (answer?.status !== 'completed') {
    throw Error(answer?.error ?? 'Dream model pass did not complete.');
  }
  const parsed = parseDreamJson(answer.text);
  if (!parsed) throw Error('Dream model returned invalid JSON.');
  return { parsed, cost: answer.cost ?? null };
}

function buildDreamSummaryLine({ compiledCount, memoryCount, proposalRoute, proposalCount, mode }) {
  const parts = [];
  if (compiledCount) parts.push(`updated ${plural(compiledCount, 'routine experience')}`);
  if (memoryCount) parts.push(`consolidated ${plural(memoryCount, 'memory', 'memories')}`);
  if (proposalRoute === 'recalibration') parts.push(`staged Morning Recalibration (${plural(proposalCount, 'proposal')})`);
  else if (proposalRoute === 'actions') parts.push(`filed ${plural(proposalCount, 'action item')}`);
  const prefix = mode === 'history' ? 'Historical dream finished' : 'Dream finished';
  return parts.length ? `${prefix}: ${parts.join(', ')}.` : `${prefix}: everything is already up to date.`;
}

function formatDreamReport({ summary, compiledRoutines, memoryChanges, proposalRoute, proposals, discoveryLessonId, mode, dreamId }) {
  const lines = [
    summary || (mode === 'history' ? 'Historical dream consolidation completed.' : 'Dream consolidation completed.'),
    '',
    `- **Dream ID:** \`${dreamId}\``,
    `- **Routines updated:** ${compiledRoutines.length ? compiledRoutines.join(', ') : 'none'}`,
    `- **Memory changes:** ${memoryChanges.length}`,
    `- **Proposals:** ${proposals.length}${proposalRoute === 'recalibration' ? ' (staged for Morning Recalibration)' : proposalRoute === 'actions' ? ' (filed in Action Items)' : ''}`,
  ];
  if (discoveryLessonId) {
    lines.push('', `Discovery: ${discoveryLessonId}`);
  }
  return lines.join('\n');
}

async function executeDream(home, app, { trigger, mode, days, binding }) {
  const now = () => (typeof app.now === 'function' ? app.now() : Date.now());
  const startedAt = now();
  const dreamId = `dream-${new Date(startedAt).toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
  const settings = readDreamSettings(home);
  const state = readDreamState(home);
  const listedReports = app.snapshot?.reports ?? readLocalView(home).reports ?? [];
  const loadedSchedules = loadSchedules(home).schedules;
  const knownRoutineIds = new Set(loadedSchedules.map(s => s.id));

  const updateProgress = (phase, progress = null) => {
    writeDreamState(home, { running: true, mode, phase, progress, lastError: null });
    app.requestRefresh?.();
  };

  updateProgress('gathering', null);

  const allRoutineFiles = [];
  const allMemoryChanges = [];
  const allCompiled = new Set();
  const proposalMap = new Map();
  const summaries = [];
  let discoveryLessonId = null;
  let rejectedSecrets = 0;
  let rejectedUngrounded = 0;

  const mergeApplied = applied => {
    allRoutineFiles.push(...applied.routineFiles);
    allMemoryChanges.push(...applied.memoryChanges);
    for (const id of applied.compiledRoutines) allCompiled.add(id);
    for (const prop of applied.proposals) {
      if (!proposalMap.has(prop.key)) proposalMap.set(prop.key, prop);
    }
    if (applied.summary) summaries.push(applied.summary);
    if (!discoveryLessonId && applied.discoveryLessonId) discoveryLessonId = applied.discoveryLessonId;
    rejectedSecrets += applied.rejectedSecrets;
    rejectedUngrounded += applied.rejectedUngrounded;
  };

  const controller = new AbortController();

  try {
    if (mode === 'history') {
      const sinceMs = days ? startedAt - days * DAY_MS : 0;
      const reports = collectReports(home, { listed: listedReports, sinceMs });
      const chunks = chunkHistoricalReports(home, reports);
      const totalSteps = Math.max(1, chunks.length) + (settings.sources.privateMemories ? 1 : 0);

      if (!chunks.length) {
        updateProgress('consolidating', { done: 0, total: totalSteps, label: 'Consolidating routines and memories' });
        const { payload, validEvidenceIds } = gatherSharedMaterial(home, {
          settings,
          listedReports,
          reportsOverride: [],
          days: days ?? 30,
          now: startedAt,
        });
        const { parsed } = await callDreamModel(home, app, binding, payload, controller.signal);
        mergeApplied(applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, now: now() }));
      } else {
        for (let index = 0; index < chunks.length; index += 1) {
          const chunk = chunks[index];
          updateProgress('history', {
            done: index,
            total: totalSteps,
            label: `Rebuilding history batch ${index + 1} of ${chunks.length} (${chunk.length} reports)`,
          });
          const { payload, validEvidenceIds } = gatherSharedMaterial(home, {
            settings,
            listedReports,
            reportsOverride: chunk,
            days: days ?? 30,
            now: startedAt,
          });
          const { parsed } = await callDreamModel(home, app, binding, payload, controller.signal);
          mergeApplied(applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, now: now() }));
        }
      }

      if (settings.sources.privateMemories) {
        updateProgress('private', { done: totalSteps - 1, total: totalSteps, label: 'Private local consolidation' });
        const privateMat = gatherPrivateMaterial(home, { settings, listedReports, sinceMs, now: startedAt });
        if (privateMat) {
          const { parsed } = await callDreamModel(home, app, binding, privateMat.payload, controller.signal);
          mergeApplied(applyDreamPass(home, parsed, { pass: 'private', validEvidenceIds: privateMat.validEvidenceIds, knownRoutineIds, now: now() }));
        }
      }
    } else {
      const sinceMs = state.cursorAt && Number.isFinite(Date.parse(state.cursorAt))
        ? Date.parse(state.cursorAt)
        : startedAt - 7 * DAY_MS;
      const totalSteps = settings.sources.privateMemories ? 2 : 1;
      updateProgress('shared', { done: 0, total: totalSteps, label: 'Consolidating routines, telemetry, and shared memories' });
      const { payload, validEvidenceIds } = gatherSharedMaterial(home, {
        settings,
        listedReports,
        sinceMs,
        days: 14,
        now: startedAt,
      });
      const { parsed } = await callDreamModel(home, app, binding, payload, controller.signal);
      mergeApplied(applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, now: now() }));

      if (settings.sources.privateMemories) {
        updateProgress('private', { done: 1, total: totalSteps, label: 'Private local consolidation' });
        const privateMat = gatherPrivateMaterial(home, { settings, listedReports, sinceMs, now: startedAt });
        if (privateMat) {
          const { parsed: privParsed } = await callDreamModel(home, app, binding, privateMat.payload, controller.signal);
          mergeApplied(applyDreamPass(home, privParsed, { pass: 'private', validEvidenceIds: privateMat.validEvidenceIds, knownRoutineIds, now: now() }));
        }
      }
    }

    const finishedAt = now();
    const proposals = [...proposalMap.values()];
    const routed = routeDreamProposals(home, proposals, {
      settings,
      dreamId,
      summary: summaries.at(-1) ?? '',
      now: finishedAt,
    });

    const summaryLine = buildDreamSummaryLine({
      compiledCount: allCompiled.size,
      memoryCount: allMemoryChanges.length,
      proposalRoute: routed.route,
      proposalCount: proposals.length,
      mode,
    });

    const journal = {
      version: 1,
      id: dreamId,
      mode,
      trigger,
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date(finishedAt).toISOString(),
      summary: summaryLine,
      modelSummary: summaries.at(-1) ?? null,
      compiledRoutines: [...allCompiled],
      routineFiles: allRoutineFiles,
      memoryChanges: allMemoryChanges,
      proposals,
      route: routed.route,
      actionItemIds: routed.actionItemIds,
      recalibration: routed.recalibration,
      discoveryLessonId,
      rejectedSecrets,
      rejectedUngrounded,
    };
    saveDreamJournal(home, journal);

    // Clear micro-dream candidates once consolidated into the journal.
    const { candidates } = dreamPaths(home);
    if (existsSync(candidates)) {
      try { rmSync(candidates, { force: true }); } catch { /* ignore */ }
    }

    // Emit one Dream Report (only when something concrete changed or a Discovery tip surfaced).
    const shouldWriteReport = allCompiled.size > 0 || allMemoryChanges.length > 0 || proposals.length > 0 || Boolean(discoveryLessonId);
    if (shouldWriteReport && typeof app.runner?.startTracked === 'function') {
      const reportText = formatDreamReport({
        summary: summaries.at(-1) || summaryLine,
        compiledRoutines: [...allCompiled],
        memoryChanges: allMemoryChanges,
        proposalRoute: routed.route,
        proposals,
        discoveryLessonId,
        mode,
        dreamId,
      });
      const { work } = app.runner.startTracked({
        id: `${DREAM_SCHEDULE_ID}:${randomUUID()}`,
        kind: 'background',
        scheduleId: DREAM_SCHEDULE_ID,
        title: mode === 'history' ? 'Dream backfill' : 'Dream',
        ...(trigger === 'manual' ? { trigger } : {}),
        requestedAt: new Date(finishedAt).toISOString(),
      }, async () => ({ status: 'completed', text: reportText, cost: null }));
      await work.catch(() => {});
    }

    // Post one quiet Chat notice (never revealing private memory text).
    if (allCompiled.size > 0 || allMemoryChanges.length > 0 || routed.route !== 'silent') {
      try {
        postClientNotice(home, {
          key: `dream:${dreamId}`,
          line: `${summaryLine} Undo from Settings → Dreaming if needed.`,
          tone: 'quiet',
        }, finishedAt);
      } catch {
        // Notice failure never fails a completed dream.
      }
    }

    const totalCompiledRoutines = loadedSchedules.filter(s => existsSync(join(home, 'checks', s.id, 'dream.md'))).length;
    writeDreamState(home, {
      running: false,
      mode: null,
      phase: null,
      progress: null,
      lastDreamAt: new Date(finishedAt).toISOString(),
      lastDreamId: dreamId,
      lastSummary: summaryLine,
      cursorAt: new Date(finishedAt).toISOString(),
      compiledRoutines: totalCompiledRoutines,
      ...(routed.recalibration ? { pendingRecalibration: routed.recalibration } : {}),
      lastError: null,
    });

    // Deliver Morning Recalibration immediately on manual run, or defer until outside quiet hours on overnight runs.
    if (routed.recalibration) {
      await deliverPendingRecalibration(home, app, { now: finishedAt, immediate: trigger === 'manual' });
    }

    app.requestRefresh?.();
    return journal;
  } catch (error) {
    writeDreamState(home, {
      running: false,
      mode: null,
      phase: null,
      progress: null,
      lastError: String(error?.message ?? error),
    });
    app.requestRefresh?.();
    throw error;
  }
}

/**
 * Starts a Deep Dream pass (incremental or historical backfill) with a single-flight lock per home.
 */
export function startDream(root, app, { trigger = 'manual', mode = 'incremental', days = 30 } = {}) {
  if (!DREAM_MODES.includes(mode)) throw Error(`Dream mode must be one of ${DREAM_MODES.join(', ')}.`);
  const home = resolveDataRoot(root);
  if (runningByHome.has(home)) return { started: false, message: ALREADY_RUNNING };

  const settings = readDreamSettings(home);
  const binding = dreamBinding(home, settings.tier);
  if (!binding) return { started: false, message: NO_MODEL };

  const span = days === null ? null : (Number.isInteger(days) && days > 0 ? Math.min(days, 3650) : 30);
  const run = executeDream(home, app, { trigger, mode, days: span, binding })
    .catch(() => {})
    .finally(() => {
      runningByHome.delete(home);
      app.requestRefresh?.();
    });
  runningByHome.set(home, run);

  return {
    started: true,
    message: mode === 'history'
      ? `Dreaming started over ${span ? `the last ${span} days of ` : 'all '}history. Progress appears here as each batch finishes.`
      : 'Dreaming started. Routine compiles and memory consolidation will finish shortly.',
  };
}

/** Resolves once any in-flight Deep Dream pass for this home settles. */
export const dreamIdle = root => runningByHome.get(resolveDataRoot(root)) ?? Promise.resolve();

function takeAsk(home) {
  const { asked } = dreamPaths(home);
  if (!lstatSync(asked, { throwIfNoEntry: false })) return null;
  try {
    const data = JSON.parse(readFileSync(asked, 'utf8'));
    rmSync(asked, { force: true });
    return data && typeof data === 'object' ? data : { mode: 'incremental', days: 30 };
  } catch {
    rmSync(asked, { force: true });
    return null;
  }
}

function shouldRunScheduledDream(home, settings, now) {
  if (!settings.enabled || settings.schedule === 'manual') return false;
  const state = readDreamState(home);
  const today = settings.schedule === 'quiet' ? userDay(now).date : localDay(now);
  if (state.lastDailyOn === today) return false;

  if (settings.schedule === 'daily') {
    const [hours, minutes] = settings.dailyAt.split(':').map(Number);
    const clock = new Date(now);
    const minuteNow = clock.getHours() * 60 + clock.getMinutes();
    return minuteNow >= hours * 60 + minutes;
  }

  // `schedule === 'quiet'`: run once per user day inside quiet window, falling back to `dailyAt` if no quiet window exists.
  if (isInQuietWindow(home, now)) return true;
  const [hours, minutes] = settings.dailyAt.split(':').map(Number);
  const clock = new Date(now);
  const minuteNow = clock.getHours() * 60 + clock.getMinutes();
  return minuteNow >= hours * 60 + minutes && minuteNow < hours * 60 + minutes + 30;
}

/**
 * Called on hobkin's 1s tick right beside `tickCatchUp`:
 * 1. Handles cross-process CLI asks (`hobkin dream now`).
 * 2. Delivers staged Morning Recalibration once outside quiet hours.
 * 3. Runs scheduled overnight/daily Deep Dream when enabled and due.
 */
export function tickDream(root, app) {
  const home = resolveDataRoot(root);
  const now = typeof app?.now === 'function' ? app.now() : Date.now();
  try {
    const asked = takeAsk(home);
    if (asked) {
      startDream(home, app, { trigger: 'manual', mode: asked.mode ?? 'incremental', days: asked.days ?? 30 });
      return;
    }

    // Throttle periodic schedule & recalibration checks to once every 15 seconds.
    const lastCheck = tickCache.get(home) ?? 0;
    if (now - lastCheck < 15000) return;
    tickCache.set(home, now);

    const state = readDreamState(home);
    if (state.pendingRecalibration) {
      void deliverPendingRecalibration(home, app, { now, immediate: false });
    }

    if (runningByHome.has(home)) return;
    const settings = readDreamSettings(home);
    if (!shouldRunScheduledDream(home, settings, now)) return;

    const today = settings.schedule === 'quiet' ? userDay(now).date : localDay(now);
    writeDreamState(home, { lastDailyOn: today });
    startDream(home, app, { trigger: 'scheduled', mode: 'incremental' });
  } catch {
    // Never fail the main tick.
  }
}
