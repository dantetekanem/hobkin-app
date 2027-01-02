import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { postClientNotice } from './client-notices.mjs';
import { atomicJson } from './config.mjs';
import { openDecisions } from './decisions.mjs';
import { userDay } from './desk.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { loadSchedules } from './schedules.mjs';
import { readLocalView } from './view.mjs';
import { applyDreamPass, parseDreamJson, readDreamJournal, saveDreamJournal, undoDreamJournal } from './dream/apply.mjs';
import { partitionDreamProposals, runDreamAutoApply } from './dream/auto-apply.mjs';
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
import { chunkHistoricalReports, collectHistoryReports, gatherPrivateMaterial, gatherSharedMaterial, isPrivateCategory, readCandidates } from './dream/gather.mjs';
import { deliverPendingRecalibration, isInQuietWindow, MAX_RECALIBRATION_ATTEMPTS, routeDreamProposals } from './dream/recalibration.mjs';
import { formatFeedback, lessonFeedback } from './dream/feedback.mjs';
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
export const MAX_HISTORY_BATCHES = 8;
export { DEFAULT_DREAM_SETTINGS, DREAM_MODES, DREAM_SCHEDULES, DREAM_TIERS, DreamStepQueue, runDreamStep };

const DAY_MS = 86400000;
const TIME_LIMIT_MS = 240000;
const FOUNDATION_TIME_LIMIT_MS = 600000;
const ALREADY_RUNNING = 'Hobkin is already dreaming. Wait for this dream pass to finish.';
const NO_MODEL = 'Hobkin has no local Pi model available for dreaming. Choose a model for Fast, Mid, or High tier in Settings.';

// Single-flight promise map per resolved data root.
const runningByHome = new Map();
// Per-home tick cache so the 1s tick stays cheap.
const tickCache = new Map();

const plural = (count, singular, many = `${singular}s`) => `${count} ${count === 1 ? singular : many}`;

function localDay(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function hasNewReportsSince(reports, sinceMs, { includePrivate = false } = {}) {
  for (const report of reports) {
    if (!report || typeof report.id !== 'string' || report.scheduleId === 'dream' || report.scheduleId === 'catch-up') continue;
    if (!includePrivate && isPrivateCategory(report.category)) continue;
    const at = Date.parse(report.at ?? '');
    if (Number.isFinite(at) && at > sinceMs) return true;
  }
  return false;
}

function canUndoDream(home, dreamId) {
  if (!dreamId) return false;
  const journal = readDreamJournal(home, dreamId);
  if (!journal || journal.undoneAt) return false;
  return (journal.routineFiles?.length ?? 0) > 0
    || (journal.memoryChanges?.length ?? 0) > 0
    || (journal.routineDefinitionFiles?.length ?? 0) > 0
    || Boolean(journal.standingRulesChange);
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
  const undoneKeys = new Set((journal?.autoApplied ?? []).map(item => item?.key).filter(Boolean));
  if (undoneKeys.size) {
    patch.appliedProposalKeys = (state.appliedProposalKeys ?? []).filter(key => !undoneKeys.has(key));
    patch.appliedProposals = (state.appliedProposals ?? []).filter(item => !undoneKeys.has(item.key));
  }
  if (Object.keys(patch).length) writeDreamState(home, patch);
  return result;
}

/** Leaves a cross-process request for the running Hobkin to start dreaming on its next tick (CLI `hobkin dream now`). */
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
      ? 'Asked Hobkin for a foundation dream across all routine history. It starts within a second while Hobkin runs.'
      : mode === 'history'
      ? `Asked Hobkin to rebuild memories and routine compiles from ${span ? `the last ${span} days of ` : 'all '}history. It starts within a second while Hobkin runs.`
      : 'Asked Hobkin to start dreaming now. It starts within a second while Hobkin runs.',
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

function buildDreamSummaryLine({ mode, compiledRoutines, memoryChanges, suggestionCount, proposals, autoApplied = [], routineDefinitionFiles = [], actionItemIds, recalibration }) {
  const prefix = mode === 'foundation' ? 'Foundation dream' : mode === 'history' ? 'Historical dream' : 'Dream';
  const parts = [];
  if (compiledRoutines.length) parts.push(`updated notes for ${plural(compiledRoutines.length, 'routine')}`);
  if (routineDefinitionFiles.length) parts.push(`edited ${plural(routineDefinitionFiles.length, 'routine')}`);
  if (memoryChanges.length) parts.push(plural(memoryChanges.length, 'memory change'));
  if (autoApplied.length) parts.push(`${autoApplied.length} auto-applied`);
  if (!parts.length && !proposals.length) parts.push('no changes saved');
  if (suggestionCount) parts.push(plural(suggestionCount, 'suggestion'));
  parts.push(`${plural(proposals.length, 'proposal')} recorded`, `${plural(actionItemIds.length, 'Action Item')} filed`);
  if (recalibration) parts.push(`${recalibration.count} staged for recalibration`);
  return `${prefix} finished: ${parts.join(', ')}.`;
}

function formatDreamReport(journal, delivery) {
  const { summary, id, mode, tier, batches, compiledRoutines, discoveryLessonId, recalibration, feedback } = journal;
  const autoApplied = journal.autoApplied ?? [];
  const autoApplyFailed = journal.autoApplyFailed ?? [];
  const routineDefinitionFiles = journal.routineDefinitionFiles ?? [];
  const boundaryReverts = journal.boundaryReverts ?? [];
  const lines = [
    summary,
    '',
    `- **Dream ID:** \`${id}\``,
    `- **Mode:** ${mode} (${tier} tier)${batches > 1 ? ` · ${batches} chronological batches` : ''}`,
    `- **Routine notes:** ${compiledRoutines.join(', ') || 'none'}. Notes are context, not system fixes.`,
  ];
  if (routineDefinitionFiles.length) {
    lines.push(`- **Routine instructions edited:** ${routineDefinitionFiles.map(file => file.routineId).join(', ')}. Reversible via Undo last dream.`);
  }
  if (autoApplied.length) {
    lines.push('- **Auto-applied improvements:**');
    for (const item of autoApplied) {
      lines.push(`  - ${item.title} (${item.status}): ${item.summary}`);
    }
  }
  if (autoApplyFailed.length) {
    lines.push('- **Auto-apply not completed:**');
    for (const item of autoApplyFailed) {
      lines.push(`  - ${item.title}: ${item.summary}`);
    }
  }
  if (journal.autoApplyError) {
    lines.push(`- **Auto-apply note:** ${journal.autoApplyError}`);
  }
  if (boundaryReverts.length) {
    lines.push(`- **Safety boundaries enforced:** reverted ${boundaryReverts.join('; ')}.`);
  }
  if (journal.suggestionCount) {
    lines.push('- Suggestions are model entries before filtering. Recording a proposal does not apply it.');
  }
  if (recalibration) {
    const result = delivery?.delivered ? 'handed to a Hobkin' : delivery?.deferred ? 'delivery pending' : 'delivery not confirmed';
    lines.push(`- **Delivery at report time:** ${recalibration.count} staged for recalibration; ${result}.`);
  }
  const handledAuto = autoApplied.length + autoApplyFailed.length;
  const unrouted = Math.max(0, journal.proposals.length - handledAuto - journal.actionItemIds.length - (recalibration?.count ?? 0));
  if (unrouted) lines.push(`- ${plural(unrouted, 'recorded proposal')} had no new delivery or staging.`);
  if (discoveryLessonId) lines.push('', `Discovery: ${discoveryLessonId} (model suggestion only)`);
  lines.push(...formatFeedback(feedback));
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
  const privateRoutineIds = new Set(loadedSchedules.filter(s => isPrivateCategory(s.category)).map(s => s.id));
  const appliedProposalKeys = new Set(state.appliedProposalKeys ?? []);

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
    let suggestionCount = 0;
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
      suggestionCount += applied.suggestionCount;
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
        parts.push(`updated notes for ${plural(applied.compiledRoutines.length, 'routine')} (${applied.compiledRoutines.slice(0, 6).join(', ')}${applied.compiledRoutines.length > 6 ? '…' : ''})`);
      }
      if (applied.memoryChanges.length) {
        parts.push(`${plural(applied.memoryChanges.length, 'memory change')}`);
      }
      if (applied.suggestionCount) parts.push(plural(applied.suggestionCount, 'model suggestion'));
      const text = `${parts.length ? parts.join(', ') : 'no changes saved'} (${elapsedSec}s).`;
      emitActivity({
        type: 'tool_execution_end',
        toolCallId: stepId,
        toolName: 'dream_batch',
        isError: false,
        result: { content: [{ type: 'text', text }] },
      });
    };

    try {
      const finishEmpty = summaryLine => {
        const finishedAt = now();
        const today = settings.schedule === 'quiet' ? userDay(finishedAt).date : localDay(finishedAt);
        const totalCompiledRoutines = loadedSchedules.filter(s => existsSync(join(home, 'checks', s.id, 'dream.md'))).length;
        if (trigger === 'manual') {
          try {
            postClientNotice(home, {
              key: `dream:${dreamId}`,
              line: summaryLine,
              tone: 'quiet',
              asked: true,
            }, finishedAt);
          } catch {
            // Notice failure never fails a completed dream.
          }
        }
        writeDreamState(home, {
          running: false,
          pid: null,
          mode: null,
          phase: null,
          progress: null,
          lastDreamAt: new Date(finishedAt).toISOString(),
          lastSummary: summaryLine,
          lastDailyOn: today,
          cursorAt: new Date(finishedAt).toISOString(),
          compiledRoutines: totalCompiledRoutines,
          lastError: null,
        });
        completedJournal = {
          version: 1,
          id: dreamId,
          mode,
          trigger,
          tier: binding.tier,
          model: binding.model,
          batches: 0,
          skipped: true,
          startedAt: new Date(startedAt).toISOString(),
          finishedAt: new Date(finishedAt).toISOString(),
          summary: summaryLine,
          compiledRoutines: [],
          routineFiles: [],
          memoryChanges: [],
          proposals: [],
          route: 'silent',
          actionItemIds: [],
          recalibration: null,
        };
        emitActivity({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: summaryLine }],
          },
        });
        app.requestRefresh?.();
        return { status: 'no_change', text: '', cost: null };
      };

      const { feedback, changed: newFeedback } = await lessonFeedback(home, {
        runner: app.runner, schedules: loadedSchedules, sources: settings.sources, now: startedAt, lastDreamId: state.lastDreamId,
      });
      if (deepPass) {
        const sinceMs = mode === 'foundation' || !days ? 0 : startedAt - days * DAY_MS;
        const reports = collectHistoryReports(home, { listed: listedReports, sinceMs });
        const chunks = chunkHistoricalReports(home, reports).slice(-MAX_HISTORY_BATCHES);
        batchesRun = Math.max(1, chunks.length);
        const totalSteps = batchesRun + (settings.sources.privateMemories ? 1 : 0);
        let passesRun = 0;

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
          if (payload.reports.length || payload.routines.length || payload.memories.length) {
            const stepId = `${dreamId}:batch-1`;
            const { parsed, elapsedSec } = await runPass(payload, { stepId, label, reportsCount: 0 });
            const applied = applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, appliedProposalKeys, now: now() });
            mergeApplied(applied, { keepProposals: true });
            finishBatchStep(stepId, applied, elapsedSec);
            passesRun += 1;
          }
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
            const applied = applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, appliedProposalKeys, now: now() });
            mergeApplied(applied, { keepProposals: isFinalBatch });
            finishBatchStep(stepId, applied, elapsedSec);
            passesRun += 1;
          }
        }

        if (settings.sources.privateMemories) {
          const label = 'Private local consolidation';
          updateProgress('private', { done: totalSteps - 1, total: totalSteps, label });
          const privateMat = gatherPrivateMaterial(home, { settings, listedReports, sinceMs, now: startedAt });
          if (privateMat) {
            const stepId = `${dreamId}:private`;
            const { parsed, elapsedSec } = await runPass(privateMat.payload, { stepId, label, reportsCount: privateMat.payload.privateReports?.length ?? 0 });
            const applied = applyDreamPass(home, parsed, { pass: 'private', validEvidenceIds: privateMat.validEvidenceIds, knownRoutineIds, appliedProposalKeys, now: now() });
            mergeApplied(applied, { keepProposals: true });
            finishBatchStep(stepId, applied, elapsedSec);
            passesRun += 1;
          }
        }

        if (!passesRun) {
          const prefix = mode === 'foundation' ? 'Foundation dream' : 'Historical dream';
          return finishEmpty(`${prefix} finished: no reports, routines, or memories to consolidate.`);
        }
      } else {
        const sinceMs = state.cursorAt && Number.isFinite(Date.parse(state.cursorAt))
          ? Date.parse(state.cursorAt)
          : startedAt - 7 * DAY_MS;
        const hasNewSharedReports = settings.sources.routines && hasNewReportsSince(listedReports, sinceMs, { includePrivate: false });
        const hasNewPrivateReports = settings.sources.privateMemories && settings.sources.routines
          && hasNewReportsSince(listedReports, sinceMs, { includePrivate: true });
        const hasNewCandidates = readCandidates(home).some(candidate => {
          const at = Date.parse(candidate?.at ?? '');
          return !Number.isFinite(at) || at > sinceMs;
        });
        const hasNewSharedWork = hasNewSharedReports || hasNewCandidates || Boolean(newFeedback);
        if (!hasNewSharedWork && !hasNewPrivateReports) {
          return finishEmpty('Dream finished: no new activity since the last dream.');
        }

        const totalSteps = (hasNewSharedWork ? 1 : 0) + (settings.sources.privateMemories ? 1 : 0);
        if (hasNewSharedWork) {
          const label = 'Consolidating routines, telemetry, and shared memories';
          updateProgress('shared', { done: 0, total: Math.max(1, totalSteps), label });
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
          const applied = applyDreamPass(home, parsed, { pass: 'shared', validEvidenceIds, knownRoutineIds, appliedProposalKeys, now: now() });
          mergeApplied(applied, { keepProposals: true });
          finishBatchStep(stepId, applied, elapsedSec);
        }

        if (settings.sources.privateMemories) {
          const privLabel = 'Private local consolidation';
          updateProgress('private', { done: hasNewSharedWork ? 1 : 0, total: Math.max(1, totalSteps), label: privLabel });
          const privateMat = gatherPrivateMaterial(home, { settings, listedReports, sinceMs, now: startedAt });
          if (privateMat) {
            const privStepId = `${dreamId}:private`;
            const { parsed: privParsed, elapsedSec: privSec } = await runPass(privateMat.payload, { stepId: privStepId, label: privLabel, reportsCount: privateMat.payload.privateReports?.length ?? 0 });
            const appliedPriv = applyDreamPass(home, privParsed, { pass: 'private', validEvidenceIds: privateMat.validEvidenceIds, knownRoutineIds, appliedProposalKeys, now: now() });
            mergeApplied(appliedPriv, { keepProposals: true });
            finishBatchStep(privStepId, appliedPriv, privSec);
          }
        }
      }

      const proposals = [...proposalMap.values()];
      const openKeys = new Set(openDecisions(home).map(item => item.key).filter(Boolean));
      const { autoApply: rawAutoApply, askUser } = partitionDreamProposals(proposals, { settings, privateRoutineIds });
      const autoApply = rawAutoApply.filter(proposal => !openKeys.has(`dream:${proposal.key}`));

      let autoApplyResult = {
        applied: [],
        skipped: [],
        needsApproval: [],
        failed: [],
        routineDefinitionFiles: [],
        standingRulesChange: null,
        boundaryReverts: [],
        error: null,
        cost: null,
      };
      if (autoApply.length) {
        updateProgress('applying', { done: 0, total: autoApply.length, label: `Auto-applying ${plural(autoApply.length, 'safe improvement')}` });
        autoApplyResult = await runDreamAutoApply(home, app, {
          proposals: autoApply,
          binding,
          dreamId,
          signal,
          now,
          timeoutMs: deepPass ? FOUNDATION_TIME_LIMIT_MS : undefined,
          emitActivity,
        });
        if (autoApplyResult.cost !== null && autoApplyResult.cost !== undefined) {
          lastCost = (lastCost ?? 0) + autoApplyResult.cost;
        }
      }

      const finishedAt = now();
      const autoApplied = [...autoApplyResult.applied, ...autoApplyResult.skipped];
      const approvalProposals = [...askUser, ...autoApplyResult.needsApproval.map(item => item.proposal)];
      const routed = routeDreamProposals(home, approvalProposals, {
        settings,
        dreamId,
        mode,
        trigger,
        now: finishedAt,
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
        suggestionCount,
        feedback,
        compiledRoutines: [...allCompiled],
        routineFiles: allRoutineFiles,
        routineDefinitionFiles: autoApplyResult.routineDefinitionFiles,
        standingRulesChange: autoApplyResult.standingRulesChange,
        boundaryReverts: autoApplyResult.boundaryReverts,
        memoryChanges: allMemoryChanges,
        proposals,
        autoApplied,
        autoApplyFailed: autoApplyResult.failed,
        autoApplyError: autoApplyResult.error,
        route: routed.route,
        actionItemIds: routed.actionItemIds,
        recalibration: routed.recalibration,
        discoveryLessonId,
        rejectedSecrets,
        rejectedUngrounded,
      };
      const summaryLine = buildDreamSummaryLine(journal);
      journal.summary = summaryLine;
      saveDreamJournal(home, journal);

      // Clear micro-dream candidates once consolidated into the journal.
      const { candidates } = dreamPaths(home);
      if (existsSync(candidates)) {
        try { rmSync(candidates, { force: true }); } catch { /* ignore */ }
      }

      // Post one quiet Chat notice (never revealing private memory text).
      // Manual triggers carry `asked: true` so Desk posts them directly to Chat instead of holding them for a digest.
      const hasUndoableWrites = allRoutineFiles.length > 0
        || allMemoryChanges.length > 0
        || autoApplyResult.routineDefinitionFiles.length > 0
        || Boolean(autoApplyResult.standingRulesChange);
      const changed = allCompiled.size > 0 || allMemoryChanges.length > 0 || autoApplied.length > 0 || hasUndoableWrites || routed.route !== 'silent';
      if (changed || trigger === 'manual') {
        try {
          postClientNotice(home, {
            key: `dream:${dreamId}`,
            line: hasUndoableWrites
              ? `${summaryLine} Undo changes in Settings → Dreaming.`
              : summaryLine,
            tone: 'quiet',
            asked: trigger === 'manual',
          }, finishedAt);
        } catch {
          // Notice failure never fails a completed dream.
        }
      }

      const nextAppliedKeys = [...new Set([...(state.appliedProposalKeys ?? []), ...autoApplied.map(item => item.key)])].slice(-200);
      const newlyRecorded = autoApplied.map(item => ({ key: item.key, title: item.title, at: new Date(finishedAt).toISOString() }));
      const nextAppliedList = [
        ...(state.appliedProposals ?? []).filter(item => !newlyRecorded.some(added => added.key === item.key)),
        ...newlyRecorded,
      ].slice(-40);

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
        appliedProposalKeys: nextAppliedKeys,
        appliedProposals: nextAppliedList,
        ...(routed.recalibration ? { pendingRecalibration: routed.recalibration } : {}),
        lastError: null,
      });

      // Deliver recalibration immediately on manual run, or defer until outside quiet hours on overnight runs.
      let delivery;
      if (routed.recalibration) {
        delivery = await deliverPendingRecalibration(home, app, { now: finishedAt, immediate: trigger === 'manual' });
      }

      completedJournal = journal;
      emitActivity({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: summaryLine }],
        },
      });
      app.requestRefresh?.();

      if (changed || suggestionCount || discoveryLessonId || newFeedback) {
        return { status: 'completed', text: formatDreamReport(journal, delivery), cost: lastCost };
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
 * Called on Hobkin's 1s tick right beside `tickCatchUp`:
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
    const pending = state.pendingRecalibration;
    const pendingAttempts = Number.isInteger(pending?.deliveryAttempts) ? pending.deliveryAttempts : 0;
    const nextAttemptMs = pending?.nextDeliveryAttemptAt ? Date.parse(pending.nextDeliveryAttemptAt) : 0;
    if (pending && pendingAttempts < MAX_RECALIBRATION_ATTEMPTS && !(Number.isFinite(nextAttemptMs) && nextAttemptMs > now)) {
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
