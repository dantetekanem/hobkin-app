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
import { chunkHistoricalReports, collectHistoryReports, gatherPrivateMaterial, gatherSharedMaterial, isPrivateCategory } from './dream/gather.mjs';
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
const FOUNDATION_TIME_LIMIT_MS = 600000;
const ALREADY_RUNNING = 'hobkin is already dreaming. Wait for this dream pass to finish.';
const NO_MODEL = 'hobkin has no local Pi model available for dreaming. Choose a model for Fast, Mid, or High tier in Settings.';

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

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function isDreamRunning(home, state = readDreamState(home)) {
  return runningByHome.has(home) || (state.running === true && pidAlive(state.pid));
}

/** Reads complete dreaming settings + live runtime state for Settings UI and CLI. */
export function readDream(root) {
  const home = resolveDataRoot(root);
  const settings = readDreamSettings(home);
  const state = readDreamState(home);
  const running = isDreamRunning(home, state);
  return {
    settings,
    running,
    mode: running ? state.mode : null,
    phase: running ? state.phase : null,
    progress: running ? state.progress : null,
    foundationCompleted: Boolean(state.foundationCompletedAt),
    foundationCompletedAt: state.foundationCompletedAt ?? null,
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
  if (isDreamRunning(home)) throw Error('Wait for the active dream to finish before undoing.');
  const state = readDreamState(home);
  const target = dreamId ?? state.lastDreamId;
  if (!target) throw Error('No completed dream is available to undo.');
  const journal = readDreamJournal(home, target);
  const result = undoDreamJournal(home, target);
  const patch = {};
  if (state.lastDreamId === target) patch.lastSummary = result.message;
  if (journal?.mode === 'foundation' || (state.lastDreamId === target && journal?.establishedFoundation)) {
    patch.foundationCompletedAt = null;
    patch.cursorAt = null;
  }
  if (Object.keys(patch).length) writeDreamState(home, patch);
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
    queued: true,
    mode,
    days: span,
    message: mode === 'foundation'
      ? 'Asked hobkin for a foundation dream across all routine history. It starts within a second while hobkin runs.'
      : mode === 'history'
      ? `Asked hobkin to rebuild memories and routine compiles from ${span ? `the last ${span} days of ` : 'all '}history. It starts within a second while hobkin runs.`
      : 'Asked hobkin to start dreaming now. It starts within a second while hobkin runs.',
  };
}

async function callDreamModel(home, app, binding, payload, signal, timeoutMs = TIME_LIMIT_MS) {
  const jobs = join(home, 'jobs');
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const limit = AbortSignal.timeout(timeoutMs);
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

function buildDreamSummaryLine({ compiledCount, memoryCount, proposalRoute, proposalCount, mode, trigger }) {
  const parts = [];
  if (compiledCount) parts.push(`updated ${plural(compiledCount, 'routine experience')}`);
  if (memoryCount) parts.push(`consolidated ${plural(memoryCount, 'memory', 'memories')}`);
  if (proposalRoute === 'recalibration') {
    const label = mode === 'foundation' ? 'Foundation recalibration' : trigger === 'manual' ? 'Dream recalibration' : 'Morning recalibration';
    parts.push(`staged ${label} (${plural(proposalCount, 'proposal')})`);
  } else if (proposalRoute === 'actions') {
    parts.push(`filed ${plural(proposalCount, 'action item')}`);
  }
  const prefix = mode === 'foundation'
    ? 'Foundation dream finished'
    : mode === 'history'
      ? 'Historical dream finished'
      : 'Dream finished';
  return parts.length ? `${prefix}: ${parts.join(', ')}.` : `${prefix}: everything is already up to date.`;
}

function formatDreamReport({ summary, compiledRoutines, memoryChanges, proposalRoute, proposals, discoveryLessonId, mode, trigger, dreamId, tier, batches }) {
  const recalLabel = mode === 'foundation' ? 'Foundation recalibration' : trigger === 'manual' ? 'Dream recalibration' : 'Morning recalibration';
  const lines = [
    summary || (mode === 'foundation' ? 'Foundation dream consolidation completed.' : mode === 'history' ? 'Historical dream consolidation completed.' : 'Dream consolidation completed.'),
    '',
    `- **Dream ID:** \`${dreamId}\``,
    `- **Mode:** ${mode}${tier ? ` (${tier} tier)` : ''}${batches > 1 ? ` · ${batches} chronological batches` : ''}`,
    `- **Routines updated:** ${compiledRoutines.length ? compiledRoutines.join(', ') : 'none'}`,
    `- **Memory changes:** ${memoryChanges.length}`,
    `- **Proposals:** ${proposals.length}${proposalRoute === 'recalibration' ? ` (staged for ${recalLabel})` : proposalRoute === 'actions' ? ' (filed in Action Items)' : ''}`,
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
  const runId = `${DREAM_SCHEDULE_ID}:${randomUUID()}`;
  const settings = readDreamSettings(home);
  const state = readDreamState(home);
  const listedReports = app.snapshot?.reports ?? readLocalView(home).reports ?? [];
  const loadedSchedules = loadSchedules(home).schedules;
  const knownRoutineIds = new Set(loadedSchedules.filter(s => !isPrivateCategory(s.category)).map(s => s.id));

  const updateProgress = (phase, progress = null) => {
    writeDreamState(home, { running: true, pid: process.pid, mode, phase, progress, lastError: null });
    app.requestRefresh?.();
  };

  updateProgress('gathering', null);

  let completedJournal = null;
  let runError = null;
  const emitActivity = event => {
    try {
      app.runner?.onActivity?.(runId, event);
    } catch {
      // Activity previews never fail dreaming.
    }
  };

  const runBody = async (signal) => {
    const allRoutineFiles = [];
    const allMemoryChanges = [];
    const allCompiled = new Set();
    const proposalMap = new Map();
    const summaries = [];
    let discoveryLessonId = null;
    let rejectedSecrets = 0;
    let rejectedUngrounded = 0;
    let lastCost = null;

    const mergeApplied = (applied, { keepProposals = true } = {}) => {
      allRoutineFiles.push(...applied.routineFiles);
      allMemoryChanges.push(...applied.memoryChanges);
      for (const id of applied.compiledRoutines) allCompiled.add(id);
      if (keepProposals) {
        for (const prop of applied.proposals) {
          if (!proposalMap.has(prop.key)) proposalMap.set(prop.key, prop);
        }
        if (!discoveryLessonId && applied.discoveryLessonId) discoveryLessonId = applied.discoveryLessonId;
      }
      if (applied.summary) summaries.push(applied.summary);
      rejectedSecrets += applied.rejectedSecrets;
      rejectedUngrounded += applied.rejectedUngrounded;
    };

    const deepPass = mode === 'foundation' || mode === 'history';
    const timeoutMs = deepPass ? FOUNDATION_TIME_LIMIT_MS : TIME_LIMIT_MS;
    let batchesRun = 1;

    const runPass = async (payload, { stepId, label, reportsCount } = {}) => {
      const startedStepAt = now();
      if (stepId) {
        emitActivity({
          type: 'tool_execution_start',
          toolCallId: stepId,
          toolName: 'dream_batch',
          args: { phase: label, reports: reportsCount ?? payload.reports?.length ?? 0, tier: binding.tier, model: binding.model },
        });
      }
      try {
        const { parsed, cost } = await callDreamModel(home, app, binding, payload, signal, timeoutMs);
        if (cost !== null && cost !== undefined) lastCost = cost;
        return { parsed, elapsedSec: Math.max(1, Math.round((now() - startedStepAt) / 1000)) };
      } catch (error) {
        if (stepId) {
          emitActivity({
            type: 'tool_execution_end',
            toolCallId: stepId,
            toolName: 'dream_batch',
            isError: true,
            result: { content: [{ type: 'text', text: String(error?.message ?? error) }] },
          });
        }
        throw error;
      }
    };

    const finishBatchStep = (stepId, applied, elapsedSec) => {
      if (!stepId) return;
      const parts = [];
      if (applied.compiledRoutines.length) {
        parts.push(`updated ${plural(applied.compiledRoutines.length, 'routine')} (${applied.compiledRoutines.slice(0, 6).join(', ')}${applied.compiledRoutines.length > 6 ? '…' : ''})`);
      }
      if (applied.memoryChanges.length) {
        parts.push(`${plural(applied.memoryChanges.length, 'memory change')}`);
      }
      if (applied.proposals.length) {
        parts.push(`${plural(applied.proposals.length, 'proposal')}`);
      }
      const text = `${parts.length ? parts.join(', ') : 'no changes needed'} (${elapsedSec}s).${applied.summary ? `\n${applied.summary}` : ''}`;
      emitActivity({
        type: 'tool_execution_end',
        toolCallId: stepId,
        toolName: 'dream_batch',
        isError: false,
        result: { content: [{ type: 'text', text }] },
      });
    };

    try {
      if (deepPass) {
        const sinceMs = mode === 'foundation' || !days ? 0 : startedAt - days * DAY_MS;
        const reports = collectHistoryReports(home, { listed: listedReports, sinceMs });
        const chunks = chunkHistoricalReports(home, reports);
        batchesRun = Math.max(1, chunks.length);
        const totalSteps = batchesRun + (settings.sources.privateMemories ? 1 : 0);

        if (!chunks.length) {
          const label = mode === 'foundation' ? 'Building foundation on High tier' : 'Consolidating routines and memories';
          updateProgress(mode === 'foundation' ? 'foundation' : 'consolidating', { done: 0, total: totalSteps, label });
          const { payload, validEvidenceIds } = gatherSharedMaterial(home, {
            settings,
            listedReports,
            reportsOverride: [],
            days: days ?? 30,
            now: startedAt,
            passMode: mode,
            batchIndex: 1,
            batchCount: 1,
            includeSignals: true,
          });
          const stepId = `${dreamId}:batch-1`;
          const { parsed, elapsedSec } = await runPass(payload, { stepId, label, reportsCount: 0 });
          const applied = applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, now: now() });
          mergeApplied(applied, { keepProposals: true });
          finishBatchStep(stepId, applied, elapsedSec);
        } else {
          for (let index = 0; index < chunks.length; index += 1) {
            const chunk = chunks[index];
            const isFinalBatch = index === chunks.length - 1;
            const label = mode === 'foundation'
              ? `Foundation batch ${index + 1} of ${chunks.length} (${chunk.length} reports)`
              : `Rebuilding history batch ${index + 1} of ${chunks.length} (${chunk.length} reports)`;
            updateProgress(mode === 'foundation' ? 'foundation' : 'history', { done: index, total: totalSteps, label });
            const { payload, validEvidenceIds } = gatherSharedMaterial(home, {
              settings,
              listedReports,
              reportsOverride: chunk,
              days: days ?? 30,
              now: startedAt,
              passMode: mode,
              batchIndex: index + 1,
              batchCount: chunks.length,
              includeSignals: isFinalBatch,
            });
            const stepId = `${dreamId}:batch-${index + 1}`;
            const { parsed, elapsedSec } = await runPass(payload, { stepId, label, reportsCount: chunk.length });
            const applied = applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, now: now() });
            mergeApplied(applied, { keepProposals: isFinalBatch });
            finishBatchStep(stepId, applied, elapsedSec);
          }
        }

        if (settings.sources.privateMemories) {
          const label = 'Private local consolidation';
          updateProgress('private', { done: totalSteps - 1, total: totalSteps, label });
          const privateMat = gatherPrivateMaterial(home, { settings, listedReports, sinceMs, now: startedAt });
          if (privateMat) {
            const stepId = `${dreamId}:private`;
            const { parsed, elapsedSec } = await runPass(privateMat.payload, { stepId, label, reportsCount: privateMat.payload.privateReports?.length ?? 0 });
            const applied = applyDreamPass(home, parsed, { pass: 'private', validEvidenceIds: privateMat.validEvidenceIds, knownRoutineIds, now: now() });
            mergeApplied(applied, { keepProposals: true });
            finishBatchStep(stepId, applied, elapsedSec);
          }
        }
      } else {
        const sinceMs = state.cursorAt && Number.isFinite(Date.parse(state.cursorAt))
          ? Date.parse(state.cursorAt)
          : startedAt - 7 * DAY_MS;
        const totalSteps = settings.sources.privateMemories ? 2 : 1;
        const label = 'Consolidating routines, telemetry, and shared memories';
        updateProgress('shared', { done: 0, total: totalSteps, label });
        const { payload, validEvidenceIds } = gatherSharedMaterial(home, {
          settings,
          listedReports,
          sinceMs,
          days: 14,
          now: startedAt,
          passMode: 'incremental',
          batchIndex: 1,
          batchCount: 1,
          includeSignals: true,
        });
        const stepId = `${dreamId}:shared`;
        const { parsed, elapsedSec } = await runPass(payload, { stepId, label, reportsCount: payload.reports.length });
        const applied = applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, now: now() });
        mergeApplied(applied, { keepProposals: true });
        finishBatchStep(stepId, applied, elapsedSec);

        if (settings.sources.privateMemories) {
          const privLabel = 'Private local consolidation';
          updateProgress('private', { done: 1, total: totalSteps, label: privLabel });
          const privateMat = gatherPrivateMaterial(home, { settings, listedReports, sinceMs, now: startedAt });
          if (privateMat) {
            const privStepId = `${dreamId}:private`;
            const { parsed: privParsed, elapsedSec: privSec } = await runPass(privateMat.payload, { stepId: privStepId, label: privLabel, reportsCount: privateMat.payload.privateReports?.length ?? 0 });
            const appliedPriv = applyDreamPass(home, privParsed, { pass: 'private', validEvidenceIds: privateMat.validEvidenceIds, knownRoutineIds, now: now() });
            mergeApplied(appliedPriv, { keepProposals: true });
            finishBatchStep(privStepId, appliedPriv, privSec);
          }
        }
      }

      const finishedAt = now();
      const proposals = [...proposalMap.values()];
      const routed = routeDreamProposals(home, proposals, {
        settings,
        dreamId,
        mode,
        trigger,
        summary: summaries.at(-1) ?? '',
        now: finishedAt,
      });

      const summaryLine = buildDreamSummaryLine({
        compiledCount: allCompiled.size,
        memoryCount: allMemoryChanges.length,
        proposalRoute: routed.route,
        proposalCount: proposals.length,
        mode,
        trigger,
      });

      const establishedFoundation = mode === 'foundation' || (!state.foundationCompletedAt && mode === 'history' && days === null);
      const journal = {
        version: 1,
        id: dreamId,
        mode,
        trigger,
        tier: binding.tier,
        model: binding.model,
        batches: batchesRun,
        establishedFoundation,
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

      // Post one quiet Chat notice (never revealing private memory text).
      // Manual triggers carry `asked: true` so Desk posts them directly to Chat instead of holding them for a digest.
      const changed = allCompiled.size > 0 || allMemoryChanges.length > 0 || routed.route !== 'silent';
      if (changed || trigger === 'manual') {
        try {
          postClientNotice(home, {
            key: `dream:${dreamId}`,
            line: changed
              ? `${summaryLine} Undo from Settings → Dreaming if needed.`
              : summaryLine,
            tone: 'quiet',
            asked: trigger === 'manual',
          }, finishedAt);
        } catch {
          // Notice failure never fails a completed dream.
        }
      }

      const totalCompiledRoutines = loadedSchedules.filter(s => existsSync(join(home, 'checks', s.id, 'dream.md'))).length;
      writeDreamState(home, {
        running: false,
        pid: null,
        mode: null,
        phase: null,
        progress: null,
        ...(establishedFoundation ? { foundationCompletedAt: new Date(finishedAt).toISOString() } : {}),
        lastDreamAt: new Date(finishedAt).toISOString(),
        lastDreamId: dreamId,
        lastSummary: summaryLine,
        cursorAt: new Date(finishedAt).toISOString(),
        compiledRoutines: totalCompiledRoutines,
        ...(routed.recalibration ? { pendingRecalibration: routed.recalibration } : {}),
        lastError: null,
      });

      // Deliver recalibration immediately on manual run, or defer until outside quiet hours on overnight runs.
      if (routed.recalibration) {
        await deliverPendingRecalibration(home, app, { now: finishedAt, immediate: trigger === 'manual' });
      }

      completedJournal = journal;
      emitActivity({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: [summaryLine, summaries.at(-1)].filter(Boolean).join('\n\n') }],
        },
      });
      app.requestRefresh?.();

      const shouldWriteReport = allCompiled.size > 0 || allMemoryChanges.length > 0 || proposals.length > 0 || Boolean(discoveryLessonId);
      if (shouldWriteReport) {
        const reportText = formatDreamReport({
          summary: summaries.at(-1) || summaryLine,
          compiledRoutines: [...allCompiled],
          memoryChanges: allMemoryChanges,
          proposalRoute: routed.route,
          proposals,
          discoveryLessonId,
          mode,
          trigger,
          dreamId,
          tier: binding.tier,
          batches: batchesRun,
        });
        return { status: 'completed', text: reportText, cost: lastCost };
      }
      return { status: 'no_change', text: '', cost: lastCost };
    } catch (error) {
      runError = error;
      const failedAt = now();
      // If earlier batches wrote files or memories before failing, save a partial rollback journal so Undo still works.
      const hasPartialWrites = allRoutineFiles.length > 0 || allMemoryChanges.length > 0;
      if (hasPartialWrites) {
        try {
          saveDreamJournal(home, {
            version: 1,
            id: dreamId,
            mode,
            trigger,
            tier: binding.tier,
            model: binding.model,
            partial: true,
            startedAt: new Date(startedAt).toISOString(),
            finishedAt: new Date(failedAt).toISOString(),
            summary: `Partial ${mode} dream stopped before finishing.`,
            compiledRoutines: [...allCompiled],
            routineFiles: allRoutineFiles,
            memoryChanges: allMemoryChanges,
            proposals: [],
            route: 'silent',
            actionItemIds: [],
            recalibration: null,
            discoveryLessonId: null,
            rejectedSecrets,
            rejectedUngrounded,
          });
        } catch {
          // Best-effort partial journal.
        }
      }
      writeDreamState(home, {
        running: false,
        pid: null,
        mode: null,
        phase: null,
        progress: null,
        ...(hasPartialWrites ? { lastDreamId: dreamId } : {}),
        lastError: String(error?.message ?? error),
      });
      app.requestRefresh?.();
      return {
        status: signal?.aborted ? 'interrupted' : 'failed',
        error: String(error?.message ?? error),
        cost: lastCost,
      };
    }
  };

  if (typeof app.runner?.startTracked === 'function') {
    const { work } = app.runner.startTracked({
      id: runId,
      kind: 'background',
      scheduleId: DREAM_SCHEDULE_ID,
      title: mode === 'foundation' ? 'Foundation dream' : mode === 'history' ? 'Dream backfill' : 'Dream',
      harness: binding.harness,
      model: binding.model,
      effort: binding.effort,
      tier: binding.tier,
      ...(trigger === 'manual' ? { trigger } : {}),
      requestedAt: new Date(startedAt).toISOString(),
    }, runBody);
    await work;
  } else {
    await runBody(new AbortController().signal);
  }

  if (!completedJournal && !runError) {
    writeDreamState(home, { running: false, pid: null, mode: null, phase: null, progress: null });
    app.requestRefresh?.();
  }
  if (runError) throw runError;
  return completedJournal;
}

/**
 * Starts a Deep Dream pass (foundation, incremental, or historical backfill) with a single-flight lock per home.
 * The very first dream automatically runs in `foundation` mode on the `high` tier across full routine history
 * so subsequent nightly incremental dreams build on solid ground.
 */
export function startDream(root, app, { trigger = 'manual', mode = 'incremental', days = 30, preloaded = null } = {}) {
  if (!DREAM_MODES.includes(mode)) throw Error(`Dream mode must be one of ${DREAM_MODES.join(', ')}.`);
  const home = resolveDataRoot(root);
  if (runningByHome.has(home)) return { started: false, message: ALREADY_RUNNING };

  const settings = preloaded?.settings ?? readDreamSettings(home);
  const state = preloaded?.state ?? readDreamState(home);
  const effectiveMode = mode === 'incremental' && !state.foundationCompletedAt ? 'foundation' : mode;
  const targetTier = effectiveMode === 'foundation' || effectiveMode === 'history' ? 'high' : settings.tier;
  const binding = dreamBinding(home, targetTier);
  if (!binding) return { started: false, message: NO_MODEL };

  const span = effectiveMode === 'foundation'
    ? null
    : (days === null ? null : (Number.isInteger(days) && days > 0 ? Math.min(days, 3650) : 30));
  const run = executeDream(home, app, { trigger, mode: effectiveMode, days: span, binding })
    .catch(() => {})
    .finally(() => {
      runningByHome.delete(home);
      app.requestRefresh?.();
    });
  runningByHome.set(home, run);

  return {
    started: true,
    mode: effectiveMode,
    tier: binding.tier,
    message: effectiveMode === 'foundation'
      ? `Foundation dream started on ${binding.tier} tier across full routine history. Progress updates here batch by batch.`
      : effectiveMode === 'history'
        ? `Dreaming started on ${binding.tier} tier over ${span ? `the last ${span} days of ` : 'all '}history. Progress appears here as each batch finishes.`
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

function shouldRunScheduledDream(home, settings, now, state = readDreamState(home)) {
  if (!settings.enabled || settings.schedule === 'manual') return false;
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
    if (!shouldRunScheduledDream(home, settings, now, state)) return;

    const today = settings.schedule === 'quiet' ? userDay(now).date : localDay(now);
    const updatedState = writeDreamState(home, { lastDailyOn: today });
    startDream(home, app, { trigger: 'scheduled', mode: 'incremental', preloaded: { settings, state: updatedState } });
  } catch {
    // Never fail the main tick.
  }
}
