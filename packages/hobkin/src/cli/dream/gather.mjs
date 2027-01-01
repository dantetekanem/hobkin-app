import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDismissedActionIds } from '../action-dismissal.mjs';
import { answeredByUser, openDecisions } from '../decisions.mjs';
import { readEvents } from '../events.mjs';
import { readMemories, secretKind } from '../memories.mjs';
import { readMemoryUse } from '../memory-use.mjs';
import { readReport, readShortReport, reportText, reportTriage } from '../reports.mjs';
import { loadSchedules } from '../schedules.mjs';
import { readRoutineMemoryBundle } from '../routine-memory.mjs';
import { readStandingRules } from '../standing-rules.mjs';
import { telemetryView } from '../telemetry/views.mjs';
import { readLocalView } from '../view.mjs';
import { dreamPaths, readDreamState } from './config.mjs';

/**
 * Gathers strictly bounded, privacy-partitioned evidence for Deep Dream passes.
 *
 * Every collected item carries an explicit `evidenceId` so `apply.mjs` can verify that every memory mutation,
 * routine compile, and proposal is grounded in real local observations.
 *
 * Privacy partition:
 * - `pass: 'shared'` NEVER reads `memories/private/`, private goal projects, or private financial/health prose.
 * - `pass: 'private'` reads local-only `memories/private/`, personal goal projects (e.g. finances/health), and
 *   private-category routine summaries. Its outputs may ONLY mutate `memories/private/` or local recalibration.
 */

const DAY_MS = 86400000;
const MOST_EXCERPT = 500;
const MOST_INCREMENTAL_ROUTINE_REPORTS = 36;
const MOST_INCREMENTAL_PER_ROUTINE = 4;
const MOST_INCREMENTAL_WORK_REPORTS = 12;
const INCREMENTAL_ROUTINE_LOOKBACK_DAYS = 45;
const MOST_HISTORY_CHUNK_BYTES = 48000;
const MOST_HISTORY_WORK_PER_PROJECT = 8;
const MOST_HISTORY_WORK_TOTAL = 32;
const MOST_CANDIDATES = 40;
const PRIVATE_CATEGORIES = new Set(['finances', 'health']);
export const isPrivateCategory = category => PRIVATE_CATEGORIES.has(String(category ?? '').trim().toLowerCase());
const PERSONAL_PROJECT_HINTS = /\b(financ|budget|tax|invest|saving|health|medical|workout|weight|diet|personal|relocat|immigration|visa|pr)\b/i;

/** True for Work mode / session run reports so they never drown out recurring routines. */
export function isWorkReport(report) {
  if (!report || typeof report !== 'object') return false;
  if (report.category === 'work') return true;
  const scheduleId = String(report.scheduleId ?? '');
  const id = String(report.id ?? '');
  return scheduleId.startsWith('work.') || scheduleId.startsWith('session.') || id.startsWith('work:');
}

function workProjectKey(report) {
  const scheduleId = String(report?.scheduleId ?? '');
  if (scheduleId.startsWith('work.')) return scheduleId.split('.')[1] || scheduleId;
  const id = String(report?.id ?? '');
  if (id.startsWith('work:')) return id.split(':')[1] || 'work';
  return 'session';
}

function roundRobinNewest(groups, { maxPerGroup, maxTotal }) {
  const buckets = [...groups.values()].map(list => list.slice(-maxPerGroup).reverse());
  const picked = [];
  for (let depth = 0; picked.length < maxTotal; depth += 1) {
    let added = false;
    for (const bucket of buckets) {
      if (depth < bucket.length) {
        picked.push(bucket[depth]);
        added = true;
        if (picked.length >= maxTotal) break;
      }
    }
    if (!added) break;
  }
  return picked;
}

function excerpt(text, limit = MOST_EXCERPT) {
  const clean = reportText(String(text ?? '')).replace(/\s+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit).trimEnd()}…`;
}

function readJsonFile(path, maxBytes = 256 * 1024) {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > maxBytes) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function readJsonl(path, maxLines = 120) {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 512 * 1024) return [];
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean).slice(-maxLines);
    const items = [];
    for (const line of lines) {
      try { items.push(JSON.parse(line)); } catch { /* ignore truncated tail */ }
    }
    return items;
  } catch {
    return [];
  }
}

/** Reads pending micro-dream candidates captured by Step-3 on-the-go passes. */
export function readCandidates(root) {
  const { candidates } = dreamPaths(root);
  return readJsonl(candidates, MOST_CANDIDATES);
}

/** Reads routine attention metrics (ignored vs read vs cost) from runtime/report-attention.json. */
function readAttention(root) {
  const saved = readJsonFile(join(root, 'runtime', 'report-attention.json'));
  const rows = Array.isArray(saved?.schedules) ? saved.schedules : [];
  return rows
    .filter(row => row?.scheduleId && row.scheduleId !== 'catch-up' && row.scheduleId !== 'dream')
    .map(row => ({
      evidenceId: `att:${row.scheduleId}`,
      routineId: row.scheduleId,
      title: row.title,
      reports: row.reports ?? 0,
      read: row.read ?? 0,
      nothingNew: row.nothingNew ?? 0,
      critical: row.critical ?? 0,
      usd: row.usd ?? 0,
      ignored: Boolean(row.ignored),
    }));
}

function sortChronological(reports) {
  return reports
    .map(report => [Date.parse(report.at), report])
    .toSorted((left, right) => left[0] - right[0])
    .map(([, report]) => report);
}

/** Loads all visible reports from local view, sorted oldest-first for chronological learning. */
export function collectReports(root, { listed, sinceMs = 0, untilMs = Infinity } = {}) {
  const source = Array.isArray(listed) ? listed : readLocalView(root).reports ?? [];
  const stamped = [];
  for (const report of source) {
    if (!report || typeof report.id !== 'string' || report.scheduleId === 'dream' || report.scheduleId === 'catch-up') continue;
    const at = Date.parse(report.at ?? '');
    if (Number.isFinite(at) && at >= sinceMs && at <= untilMs) stamped.push([at, report]);
  }
  return stamped.toSorted((left, right) => left[0] - right[0]).map(([, report]) => report);
}

/**
 * Collects reports for Foundation and Historical Backfill passes:
 * - Includes ALL eligible non-work routine reports in the time window so every routine builds complete experience.
 * - Bounds Work mode reports per project so thousands of automated work logs never bloat or drown out routines.
 */
export function collectHistoryReports(root, {
  listed,
  sinceMs = 0,
  untilMs = Infinity,
  maxWorkPerProject = MOST_HISTORY_WORK_PER_PROJECT,
  maxWorkTotal = MOST_HISTORY_WORK_TOTAL,
  includePrivate = false,
} = {}) {
  const eligible = collectReports(root, { listed, sinceMs, untilMs })
    .filter(report => includePrivate || !PRIVATE_CATEGORIES.has(report.category));
  const routineReports = [];
  const workByProject = new Map();
  for (const report of eligible) {
    if (isWorkReport(report)) {
      const key = workProjectKey(report);
      const list = workByProject.get(key) ?? [];
      list.push(report);
      workByProject.set(key, list);
    } else {
      routineReports.push(report);
    }
  }
  const sampledWork = roundRobinNewest(workByProject, { maxPerGroup: maxWorkPerProject, maxTotal: maxWorkTotal });
  return sortChronological([...routineReports, ...sampledWork]);
}

/**
 * Stratified report selection for incremental dreams:
 * - Guarantees per-routine slots (looking back up to 45 days so weekly/monthly routines are never starved).
 * - Rounds out with bounded per-project recent Work reports so Work mode never crowds routines out.
 */
export function selectIncrementalReports(root, {
  listed,
  sinceMs = 0,
  now = Date.now(),
  maxRoutineTotal = MOST_INCREMENTAL_ROUTINE_REPORTS,
  maxPerRoutine = MOST_INCREMENTAL_PER_ROUTINE,
  maxWorkTotal = MOST_INCREMENTAL_WORK_REPORTS,
} = {}) {
  const routineSince = Math.min(sinceMs, now - INCREMENTAL_ROUTINE_LOOKBACK_DAYS * DAY_MS);
  const eligible = collectReports(root, { listed, sinceMs: routineSince })
    .filter(report => !PRIVATE_CATEGORIES.has(report.category));

  const routineBySchedule = new Map();
  const workByProject = new Map();
  for (const report of eligible) {
    if (isWorkReport(report)) {
      if (Date.parse(report.at ?? '') < sinceMs) continue;
      const key = workProjectKey(report);
      const list = workByProject.get(key) ?? [];
      list.push(report);
      workByProject.set(key, list);
    } else {
      const key = report.scheduleId || report.title || report.id;
      const list = routineBySchedule.get(key) ?? [];
      list.push(report);
      routineBySchedule.set(key, list);
    }
  }

  const pickedRoutines = roundRobinNewest(routineBySchedule, { maxPerGroup: maxPerRoutine, maxTotal: maxRoutineTotal });
  const pickedWork = roundRobinNewest(workByProject, { maxPerGroup: 4, maxTotal: maxWorkTotal });
  return sortChronological([...pickedRoutines, ...pickedWork]);
}

function summarizeReport(root, report) {
  const short = report.short || readShortReport(root, report.id);
  const full = short ? null : (report.body || readReport(root, report.id) || '');
  const triage = reportTriage({ status: report.outcome, result: { text: report.body ?? full ?? '' } });
  const text = short ? excerpt(short, 420) : excerpt(full, MOST_EXCERPT);
  return {
    evidenceId: `rep:${report.id}`,
    id: report.id,
    routineId: report.scheduleId ?? null,
    title: report.title ?? report.id,
    category: report.category ?? 'general',
    at: report.at,
    outcome: report.outcome ?? 'completed',
    triage: triage?.level ?? null,
    readState: report.readState ?? 'unread',
    text: secretKind(text) ? '[redacted]' : text,
  };
}

/** Reads local project summaries, partitioned into code/shared vs personal/goal projects. */
function readProjects(root, { personal }) {
  const projects = readJsonl(join(root, 'work', 'projects.jsonl'), 60);
  const seen = new Map();
  for (const row of projects) {
    if (row?.slug) seen.set(row.slug, { ...seen.get(row.slug), ...row });
  }
  const results = [];
  for (const project of seen.values()) {
    if (project.removed || project.archived) continue;
    const isPersonal = project.kind === 'goal' || PERSONAL_PROJECT_HINTS.test(`${project.slug} ${project.name ?? ''}`);
    if (personal ? !isPersonal : isPersonal) continue;
    const folder = join(root, 'work', project.slug);
    let summary = '';
    const briefPath = join(folder, 'project.md');
    try {
      const raw = readFileSync(briefPath, 'utf8').slice(0, 800);
      summary = secretKind(raw) ? '' : excerpt(raw, 360);
    } catch { /* ignore */ }
    const items = readJsonl(join(folder, 'items.jsonl'), 25);
    const openItems = items.filter(item => item && !['done', 'declined', 'cancelled', 'closed'].includes(item.status)).length;
    results.push({
      evidenceId: `proj:${project.slug}`,
      slug: project.slug,
      name: project.name ?? project.slug,
      kind: project.kind ?? 'code',
      openItems,
      ...(summary ? { summary } : {}),
    });
  }
  return results;
}

/** Reads compact telemetry facts across views without ever reading private memory text. */
function readTelemetrySummary(root, { days, now, windowedEvents, allEvents, sharedMemories }) {
  const views = ['presence', 'questions', 'interruptions', 'memory', 'autonomy', 'outward', 'tasks'];
  const summary = {};
  for (const name of views) {
    try {
      const events = name === 'tasks' ? allEvents : windowedEvents;
      const data = telemetryView(root, name, { days, now, events, sharedMemories });
      if (name === 'presence') {
        summary.presence = {
          evidenceId: 'tel:presence',
          daysTracked: Object.keys(data.byDay ?? {}).length,
          minutesOnByHour: data.minutesOnByHour,
          onSince: data.onSince,
        };
      } else if (name === 'questions') {
        summary.questions = {
          evidenceId: 'tel:questions',
          asked: data.asked,
          answered: data.ended?.answered ?? 0,
          settled: data.ended?.settled ?? 0,
          bySource: data.bySource,
          repeats: data.repeats,
          notAsked: data.notAsked,
          medianAnswerMs: data.medianAnswerMs,
        };
      } else if (name === 'interruptions') {
        const byDayEntries = Object.entries(data.desk?.byDay ?? {}).toSorted((a, b) => a[0].localeCompare(b[0]));
        const recentDays = byDayEntries.slice(-2);
        const recent2dInterruptions = recentDays.reduce((sum, [, day]) => sum + (day?.interruptions ?? 0), 0);
        const recent2dHeld = recentDays.reduce((sum, [, day]) => sum + (day?.held ?? 0), 0);
        summary.interruptions = {
          evidenceId: 'tel:interruptions',
          desk: data.desk ? {
            held: data.desk.held,
            interruptions: data.desk.interruptions,
            digests: data.desk.digests,
            digested: data.desk.digested,
            recent2dInterruptions,
            recent2dHeld,
          } : null,
        };
      } else if (name === 'memory') {
        summary.memory = {
          evidenceId: 'tel:memory',
          topUsed: (data.used ?? []).slice(0, 20).map(({ name: memName, recalls, indexed }) => ({ name: memName, recalls, indexed })),
          unusedCount: (data.unused ?? []).length,
          unusedSample: (data.unused ?? []).slice(0, 15),
        };
      } else if (name === 'autonomy') {
        summary.autonomy = { evidenceId: 'tel:autonomy', classes: (data.classes ?? data.items ?? []).slice(0, 15) };
      } else if (name === 'outward') {
        summary.outward = {
          evidenceId: 'tel:outward',
          attempts: data.attempts,
          byKind: data.byKind,
          wouldBlock: data.wouldBlock,
        };
      } else if (name === 'tasks') {
        summary.tasks = {
          evidenceId: 'tel:tasks',
          updated: data.updated ?? data.total ?? 0,
          closed: data.closed ?? 0,
        };
      }
    } catch {
      // Missing telemetry view never blocks dreaming.
    }
  }
  return summary;
}

/** Splits historical reports into bounded chronological chunks for historical backfill. */
export function chunkHistoricalReports(root, reports, maxChunkBytes = MOST_HISTORY_CHUNK_BYTES) {
  const chunks = [];
  let current = [];
  let size = 0;
  for (const report of reports) {
    const entry = summarizeReport(root, report);
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + 2;
    if (current.length && size + bytes > maxChunkBytes) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(entry);
    size += bytes;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/**
 * Gathers the Shared Pass material (`pass: 'shared'`).
 * Strictly excludes `memories/private/`, personal finance/health projects, and secret-like strings.
 */
export function gatherSharedMaterial(root, {
  settings,
  listedReports,
  reportsOverride = null,
  sinceMs = 0,
  days = 14,
  now = Date.now(),
  passMode = 'incremental',
  batchIndex = 1,
  batchCount = 1,
  includeSignals = true,
} = {}) {
  const validEvidenceIds = new Set();
  const addId = id => { if (id) validEvidenceIds.add(id); return id; };

  const reports = settings.sources.routines
    ? (reportsOverride ?? selectIncrementalReports(root, { listed: listedReports, sinceMs, now }).map(r => summarizeReport(root, r)))
        .filter(entry => !PRIVATE_CATEGORIES.has(entry.category))
    : [];
  for (const rep of reports) addId(rep.evidenceId);

  const reportRoutineIds = new Set(reports.map(r => r.routineId).filter(Boolean));
  const loaded = loadSchedules(root);
  const routines = settings.sources.routines
    ? loaded.schedules
        // Exclude private-category routines (finances/health) from shared passes completely, and skip disabled routines with no reports in this batch.
        .filter(schedule => !PRIVATE_CATEGORIES.has(schedule.category))
        .filter(schedule => schedule.enabled || reportRoutineIds.has(schedule.id))
        .map(schedule => {
          const bundle = readRoutineMemoryBundle(root, schedule, now);
          const evidenceId = addId(`chk:${schedule.id}`);
          const rawInstructions = String(schedule.prompt ?? '').trim();
          const instructions = rawInstructions && !secretKind(rawInstructions) ? excerpt(rawInstructions, 1200) : '';
          return {
            evidenceId,
            id: schedule.id,
            title: schedule.title,
            category: schedule.category,
            cadence: schedule.cadence,
            enabled: schedule.enabled,
            hasNewReports: reportRoutineIds.has(schedule.id),
            memoryPolicy: bundle.policy,
            ...(instructions ? { instructions } : {}),
            dreamCompile: bundle.dream?.text ? excerpt(bundle.dream.text, 900) : '',
            warmSummary: bundle.warm?.text ? excerpt(bundle.warm.text, 900) : '',
            hotCount: bundle.hot.length,
            recentHot: bundle.hot.slice(-5).map(ep => ({
              at: ep.at,
              status: ep.status,
              quiet: Boolean(ep.quiet),
              summary: excerpt(ep.summary, 200),
            })),
          };
        })
    : [];

  const scheduleCategory = new Map();
  const privateRoutineTitles = new Set();
  for (const s of loaded.schedules) {
    if (!scheduleCategory.has(s.id)) scheduleCategory.set(s.id, s.category);
    if (PRIVATE_CATEGORIES.has(s.category) && typeof s.title === 'string' && s.title.trim()) {
      privateRoutineTitles.add(s.title.trim().toLowerCase());
    }
  }
  const isPrivateDecision = d => {
    if (!d || typeof d !== 'object') return false;
    if (d.private === true) return true;
    const answerTo = d.answerTo;
    if (
      answerTo?.kind === 'routine'
      || answerTo?.kind === 'action'
      || (answerTo?.kind === 'routines' && answerTo?.subject === 'routine')
    ) {
      const rid = typeof answerTo.id === 'string' ? answerTo.id.trim() : '';
      if (!rid || !scheduleCategory.has(rid) || PRIVATE_CATEGORIES.has(scheduleCategory.get(rid))) return true;
    }
    if (typeof d.key === 'string') {
      const keyMatch = /^(?:care:)?routine:([^:]+)/i.exec(d.key.trim());
      if (keyMatch) {
        const rid = keyMatch[1];
        if (!scheduleCategory.has(rid) || PRIVATE_CATEGORIES.has(scheduleCategory.get(rid))) return true;
      }
    }
    if (typeof d.from === 'string') {
      const trimmedFrom = d.from.trim();
      const fromMatch = /^Routine\s+(\S+)/i.exec(trimmedFrom);
      if (fromMatch) {
        const rid = fromMatch[1];
        if (!scheduleCategory.has(rid) || PRIVATE_CATEGORIES.has(scheduleCategory.get(rid))) return true;
      }
      if (privateRoutineTitles.has(trimmedFrom.toLowerCase())) return true;
    }
    return false;
  };
  const attention = settings.sources.routines && includeSignals
    ? readAttention(root).filter(row => !PRIVATE_CATEGORIES.has(scheduleCategory.get(row.routineId)))
    : [];
  for (const row of attention) addId(row.evidenceId);

  const rawSharedMemories = readMemories(root, { private: false, now }).memories;
  const wantTelemetry = settings.sources.telemetry && includeSignals;
  const telemetrySince = now - days * DAY_MS;
  let windowedEvents;
  let allEvents;
  if (wantTelemetry) {
    try {
      windowedEvents = readEvents(root, { since: telemetrySince });
      allEvents = telemetrySince <= 0 ? windowedEvents : readEvents(root, { since: 0 });
    } catch {
      windowedEvents = undefined;
      allEvents = undefined;
    }
  }
  const telemetry = wantTelemetry
    ? readTelemetrySummary(root, { days, now, windowedEvents, allEvents, sharedMemories: rawSharedMemories })
    : {};
  for (const view of Object.values(telemetry)) addId(view?.evidenceId);

  let decisions = { liveOpenCount: 0, open: [], recentAnswered: [], dismissedCount: 0, standingRulesCount: 0 };
  if (wantTelemetry) {
    try {
      const allOpen = openDecisions(root).filter(d => !isPrivateDecision(d));
      const open = allOpen.slice(-15).map(d => ({
        evidenceId: addId(`dec:${d.id}`),
        id: d.id,
        from: d.from,
        tldr: excerpt(d.tldr ?? d.question, 160),
        kind: d.kind ?? null,
      }));
      const answered = answeredByUser(root, telemetrySince, windowedEvents)
        .filter(d => !isPrivateDecision(d))
        .slice(-15)
        .map(d => ({
          evidenceId: addId(`dec:${d.id}`),
          id: d.id,
          from: d.from,
          tldr: excerpt(d.tldr ?? d.question, 140),
          answer: d.answer,
        }));
      const dismissed = readDismissedActionIds(root);
      const rules = readStandingRules(root);
      decisions = {
        liveOpenCount: allOpen.length,
        open,
        recentAnswered: answered,
        dismissedCount: dismissed.length,
        standingRulesCount: rules.length,
      };
    } catch { /* ignore */ }
  }

  const sharedMemories = rawSharedMemories
    .filter(memory => !memory.superseded)
    .map(memory => ({
      evidenceId: addId(`mem:${memory.name}`),
      name: memory.name,
      kind: memory.kind,
      description: memory.description,
      ...(memory.until ? { until: memory.until } : {}),
      ...(memory.past ? { past: true } : {}),
    }));

  const candidates = includeSignals
    ? readCandidates(root).map((candidate, index) => ({
        evidenceId: addId(candidate.evidenceId ?? `cand:${candidate.id ?? index}`),
        ...candidate,
      }))
    : [];

  const projects = settings.sources.projects && includeSignals ? readProjects(root, { personal: false }) : [];
  for (const proj of projects) addId(proj.evidenceId);

  const appliedProposals = includeSignals
    ? (readDreamState(root).appliedProposals ?? []).slice(-30).map(item => ({
        key: item.key,
        title: item.title,
        ...(item.at ? { at: item.at } : {}),
      }))
    : [];

  const payload = {
    pass: 'shared',
    passMode,
    batchIndex,
    batchCount,
    generatedAt: new Date(now).toISOString(),
    routines,
    reports,
    attention,
    telemetry,
    decisions,
    memories: sharedMemories,
    candidates,
    projects,
    appliedProposals,
  };

  return { payload, validEvidenceIds };
}

/**
 * Gathers the local-only Private Pass material (`pass: 'private'`).
 * Only invoked when `settings.sources.privateMemories === true`.
 */
export function gatherPrivateMaterial(root, {
  settings,
  listedReports,
  sinceMs = 0,
  now = Date.now(),
} = {}) {
  if (!settings.sources.privateMemories) return null;
  const validEvidenceIds = new Set();
  const addId = id => { if (id) validEvidenceIds.add(id); return id; };

  const privateMemories = readMemories(root, { private: true, now }).memories
    .filter(memory => memory.private === true && !memory.superseded)
    .map(memory => ({
      evidenceId: addId(`pmem:${memory.name}`),
      name: memory.name,
      kind: memory.kind,
      description: memory.description,
      text: excerpt(memory.text ?? '', 400),
      ...(memory.until ? { until: memory.until } : {}),
    }));

  const personalProjects = settings.sources.projects ? readProjects(root, { personal: true }) : [];
  for (const proj of personalProjects) addId(proj.evidenceId);

  const privateReports = settings.sources.routines
    ? collectReports(root, { listed: listedReports, sinceMs })
        .filter(report => PRIVATE_CATEGORIES.has(report.category))
        .slice(-20)
        .map(r => summarizeReport(root, r))
    : [];
  for (const rep of privateReports) addId(rep.evidenceId);

  const use = readMemoryUse(root, { days: 30, now });
  const privateNames = new Set(privateMemories.map(m => m.name));
  const privateUse = use.filter(entry => privateNames.has(entry.name)).slice(0, 20);

  if (!privateMemories.length && !personalProjects.length && !privateReports.length) return null;

  return {
    payload: {
      pass: 'private',
      generatedAt: new Date(now).toISOString(),
      privateMemories,
      privateUse,
      personalProjects,
      privateReports,
    },
    validEvidenceIds,
  };
}
