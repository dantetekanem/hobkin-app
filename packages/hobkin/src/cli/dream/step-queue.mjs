import { randomUUID } from 'node:crypto';
import { appendFileSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.mjs';
import { MEMORY_KINDS, memorySecretKind, secretKind } from '../memories.mjs';
import { deletedReportIds, readerText, writePrivate } from '../reports.mjs';
import { readRoutineMemoryBundle, writeDreamCompile, writeWarmMemory } from '../routine-memory.mjs';
import { loadSchedules } from '../schedules.mjs';
import { parseDreamJson } from './apply.mjs';
import { dreamBindingFromConfig, dreamPaths, normalizeDreamSettings, readDreamSettings } from './config.mjs';

/**
 * Step-3 Micro-Dream Queue (`DreamStepQueue`).
 *
 * Mirrors `ShortReports`: after each non-quiet, non-failed routine report lands (while `dream.enabled && dream.onReports`),
 * queues one lightweight no-tools pass on the fast tier (`purpose: 'dream-step'`) to keep the routine's warm rolling
 * memory and introductory experience compile fresh on the go, and captures grounded candidate facts for overnight Deep Dream.
 */

const TIME_LIMIT_MS = 120000;
const MOST_REPORT_CHARS = 8000;
const MOST_CANDIDATE_LINES = 200;
const PRIVATE_CATEGORIES = new Set(['finances', 'health']);

function appendCandidates(root, entries) {
  if (!entries.length) return;
  const { dir, candidates } = dreamPaths(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  appendFileSync(candidates, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''), { mode: 0o600 });
  try {
    const stat = lstatSync(candidates, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size > 128 * 1024) {
      const lines = readFileSync(candidates, 'utf8').split('\n').filter(Boolean).slice(-MOST_CANDIDATE_LINES);
      writePrivate(candidates, `${lines.join('\n')}\n`);
    }
  } catch {
    // Trimming is best-effort.
  }
}

export async function runDreamStep(root, { report, schedule, runHarness, binding, signal, now = Date.now(), timeLimitMs = TIME_LIMIT_MS }) {
  if (signal?.aborted || !binding || !schedule) return null;
  const bundle = readRoutineMemoryBundle(root, schedule, now);
  const evidenceId = `rep:${report.id}`;
  const reportBody = readerText(String(report.body ?? '')).slice(0, MOST_REPORT_CHARS);
  if (!reportBody.trim()) return null;

  const prompt = JSON.stringify({
    evidenceId,
    routine: {
      id: schedule.id,
      title: schedule.title,
      category: schedule.category,
      cadence: schedule.cadence,
      memoryPolicy: bundle.policy,
    },
    currentDreamCompile: bundle.dream?.text ?? '',
    currentWarmSummary: bundle.warm?.text ?? '',
    recentHotEpisodes: bundle.hot.slice(-5).map(ep => ({
      at: ep.at,
      status: ep.status,
      quiet: Boolean(ep.quiet),
      summary: ep.summary,
    })),
    newReport: {
      id: report.id,
      at: report.at,
      outcome: report.outcome,
      body: reportBody,
    },
  });

  const jobs = join(root, 'jobs');
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const limit = AbortSignal.timeout(timeLimitMs);
  const answer = await runHarness({
    ...binding,
    id,
    harness: 'pi',
    purpose: 'dream-step',
    cwd: root,
    prompt,
    sessionFile: join(jobs, `${id}.jsonl`),
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
  });

  if (answer?.status !== 'completed') return null;
  const parsed = parseDreamJson(answer.text);
  if (!parsed) return null;

  let updatedWarm = false;
  let updatedDream = false;
  let capturedCandidates = 0;

  if (typeof parsed.warmSummary === 'string' && parsed.warmSummary.trim()) {
    const nextWarm = parsed.warmSummary.trim().slice(0, 2400);
    if (!secretKind(nextWarm) && nextWarm !== (bundle.warm?.text ?? '').trim()) {
      try {
        writeWarmMemory(root, schedule.id, { text: nextWarm, meta: { source: 'dream-step', reportId: report.id }, now });
        updatedWarm = true;
      } catch { /* ignore secret/size refusal */ }
    }
  }

  if (typeof parsed.dreamCompile === 'string' && parsed.dreamCompile.trim()) {
    const nextDream = parsed.dreamCompile.trim().slice(0, 1800);
    if (!secretKind(nextDream) && nextDream !== (bundle.dream?.text ?? '').trim()) {
      try {
        writeDreamCompile(root, schedule.id, { text: nextDream, meta: { source: 'dream-step', reportId: report.id }, now });
        updatedDream = true;
      } catch { /* ignore secret/size refusal */ }
    }
  }

  // Never copy facts from private-category routines into the shared candidates stream.
  const isPrivateCategory = PRIVATE_CATEGORIES.has(schedule.category);
  if (!isPrivateCategory && Array.isArray(parsed.candidates)) {
    const accepted = [];
    const at = new Date(now).toISOString();
    for (const candidate of parsed.candidates.slice(0, 3)) {
      if (!candidate || typeof candidate !== 'object') continue;
      if (candidate.evidenceId !== evidenceId) continue;
      if (!MEMORY_KINDS.includes(candidate.kind)) continue;
      const description = String(candidate.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 150);
      const text = String(candidate.text ?? '').trim().slice(0, 400);
      if (!description) continue;
      if (memorySecretKind({ description, text })) continue;
      accepted.push({
        id: randomUUID(),
        at,
        routineId: schedule.id,
        evidenceId,
        kind: candidate.kind,
        description,
        text,
      });
    }
    if (accepted.length) {
      appendCandidates(root, accepted);
      capturedCandidates = accepted.length;
    }
  }

  return { updatedWarm, updatedDream, capturedCandidates };
}

export class DreamStepQueue {
  constructor({ root, runHarness, now = Date.now, onUpdated = () => {} }) {
    this.root = root;
    this.runHarness = runHarness;
    this.now = now;
    this.onUpdated = onUpdated;
    this.considered = new Set();
    this.startedAt = now();
    this.queue = [];
    this.running = null;
    this.closed = false;
    this.controller = new AbortController();
  }

  /** Observes the current report list and queues newly finished eligible routine reports. */
  observe(reports) {
    if (this.closed || !Array.isArray(reports)) return;
    const unseen = [];
    for (const report of reports) {
      if (report?.id && !this.considered.has(report.id)) unseen.push(report);
    }
    if (!unseen.length) return;
    const settings = readDreamSettings(this.root);
    if (!settings.enabled || !settings.onReports || !settings.sources.routines) {
      // Mark pre-existing reports seen so turning dreaming on later only micro-dreams newly arriving reports
      // (historical reports are handled explicitly via Deep Dream historical backfill).
      for (const report of unseen) this.considered.add(report.id);
      return;
    }

    for (const report of unseen) {
      if (this.considered.has(report.id)) continue;
      this.considered.add(report.id);
      if (!report.scheduleId || ['catch-up', 'dream'].includes(report.scheduleId)) continue;
      if (['failed', 'no_change', 'imported', 'cancelled', 'interrupted'].includes(report.outcome)) continue;
      const reportAt = Date.parse(report.at ?? '');
      if (!Number.isFinite(reportAt) || reportAt < this.startedAt - 60000) continue;
      if (typeof report.body !== 'string' || !report.body.trim()) continue;
      this.queue.push(report);
    }
    this.start();
  }

  async idle() {
    while (this.running) await this.running;
  }

  close() {
    this.closed = true;
    this.queue = [];
    this.controller.abort();
  }

  start() {
    if (this.running || this.closed || !this.queue.length) return;
    this.running = this.drain().finally(() => {
      this.running = null;
      this.start();
    });
  }

  async drain() {
    while (this.queue.length && !this.closed) {
      const report = this.queue.shift();
      if (deletedReportIds(this.root).has(report.id)) continue;
      let config = null;
      try {
        config = loadConfig(this.root);
      } catch {
        config = null;
      }
      const settings = normalizeDreamSettings(config?.dream);
      if (!settings.enabled || !settings.onReports) continue;
      const binding = dreamBindingFromConfig(config, 'fast');
      if (!binding) continue;
      const schedule = loadSchedules(this.root).schedules.find(item => item.id === report.scheduleId);
      if (!schedule) continue;
      try {
        const result = await runDreamStep(this.root, {
          report,
          schedule,
          runHarness: this.runHarness,
          binding,
          signal: this.controller.signal,
          now: this.now(),
        });
        if (result && (result.updatedWarm || result.updatedDream || result.capturedCandidates)) {
          try { this.onUpdated(schedule.id, result); } catch { /* ignore */ }
        }
      } catch {
        // A failed micro-dream never disturbs the routine or report.
      }
    }
  }
}
