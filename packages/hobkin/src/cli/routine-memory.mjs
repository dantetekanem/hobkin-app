import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson } from './config.mjs';
import { answeredByUser } from './decisions.mjs';
import { secretKind } from './memories.mjs';
import { completedQuietReceipt, reportText, reportTriage, runOutcomeText, writePrivate } from './reports.mjs';

/**
 * Four-tier stratified routine memory state machine under `<home>/checks/<id>/`:
 *
 * - Tier 0 (`cursor.json`): deterministic watermarks, last run timestamps, and synced user actions/decisions.
 * - Tier 1 (`hot.jsonl`): cadence-adaptive rolling ring of structured run episodes (quiet & reporting runs alike).
 * - Tier 2 (`warm.md`): dream-maintained rolling medium-horizon episodic summary (e.g. week for Slack, 14d for mail).
 * - Tier 3 (`dream.md`): dream-maintained introductory experience compile injected FIRST into every routine run.
 *
 * Every write path enforces secret rejection via `secretKind()` and hard byte bounds. Private memories never enter
 * routine memory files.
 */

export const MAX_CURSOR_BYTES = 8192;
export const MAX_HOT_FILE_BYTES = 32768;
export const KEPT_HOT_FILE_BYTES = 16384;
export const MAX_WARM_BYTES = 3072;
export const MAX_DREAM_COMPILE_BYTES = 2560;
const MAX_SUMMARY = 240;
const MAX_OBSERVED = 12;
const MAX_OBSERVED_ITEM = 120;
const MAX_RECENT_ACTIONS = 6;
const HOUR_MS = 3600000;
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const FRONT = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;

export const MEMORY_FOCUSES = Object.freeze(['delta', 'threads', 'trend', 'ledger']);

const checkDir = (root, id) => join(root, 'checks', id);
export const cursorPath = (root, id) => join(checkDir(root, id), 'cursor.json');
export const hotPath = (root, id) => join(checkDir(root, id), 'hot.jsonl');
export const warmPath = (root, id) => join(checkDir(root, id), 'warm.md');
export const dreamCompilePath = (root, id) => join(checkDir(root, id), 'dream.md');

const digest = text => createHash('sha256').update(String(text)).digest('hex');

function assertSafeId(id) {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw Error('Invalid routine memory id.');
}

function assertNoSecret(text, label) {
  const found = secretKind(String(text ?? ''));
  if (found) throw Error(`Refused ${label}: it looked like a ${found}.`);
}

function readPrivateFile(file, maxBytes) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > maxBytes) return null;
  return readFileSync(file, 'utf8');
}

function parseMarkdownWithFrontmatter(source) {
  if (!source) return null;
  const match = FRONT.exec(source);
  if (!match) return { meta: {}, text: source.trim() };
  try {
    const meta = JSON.parse(match[1]);
    return { meta: meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}, text: match[2].trim() };
  } catch {
    return { meta: {}, text: source.trim() };
  }
}

/**
 * Derives cadence-adaptive hot/warm memory horizons from a routine's schedule and merges any explicit frontmatter
 * `memoryPolicy` override.
 *
 * Examples:
 * - Slack every 30m (`window`, everyMinutes <= 60): hot = last 2h (up to 6 runs), warm = 7 days, focus = 'threads'
 * - Email every 2h (`window` > 60m or multi-at `daily`): hot = last 3 runs (24h), warm = 14 days, focus = 'threads'
 * - Once-daily (`daily`): hot = last 3 runs (72h), warm = 21 days, focus = 'delta'
 * - Weekly: hot = last 4 runs (30d), warm = 90 days, focus = 'trend'
 * - Monthly / Annual: hot = last 3 runs, warm = 365 days, focus = 'ledger'
 */
export function resolveMemoryPolicy(schedule = {}) {
  const cadence = schedule.cadence ?? 'daily';
  let base;
  if (schedule.window && Number.isInteger(schedule.window.everyMinutes)) {
    base = schedule.window.everyMinutes <= 60
      ? { mode: 'hours', hot: { hours: 2, runs: 6 }, warm: { days: 7, runs: 40 }, focus: 'threads' }
      : { mode: 'runs', hot: { runs: 3, hours: 24 }, warm: { days: 14, runs: 40 }, focus: 'threads' };
  } else if (cadence === 'daily' && Array.isArray(schedule.at) && schedule.at.length > 1) {
    base = { mode: 'runs', hot: { runs: 3, hours: 24 }, warm: { days: 14, runs: 40 }, focus: 'threads' };
  } else if (cadence === 'daily') {
    base = { mode: 'runs', hot: { runs: 3, hours: 72 }, warm: { days: 21, runs: 30 }, focus: 'delta' };
  } else if (cadence === 'weekly') {
    base = { mode: 'runs', hot: { runs: 4, hours: 720 }, warm: { days: 90, runs: 16 }, focus: 'trend' };
  } else if (cadence === 'monthly' || cadence === 'annual') {
    base = { mode: 'runs', hot: { runs: 3, hours: 8760 }, warm: { days: 365, runs: 12 }, focus: 'ledger' };
  } else {
    base = { mode: 'runs', hot: { runs: 3, hours: 168 }, warm: { days: 30, runs: 10 }, focus: 'delta' };
  }

  const override = schedule.memoryPolicy;
  if (!override || typeof override !== 'object' || Array.isArray(override)) return base;
  const hot = {
    ...(base.hot.runs ? { runs: base.hot.runs } : {}),
    ...(base.hot.hours ? { hours: base.hot.hours } : {}),
    ...(Number.isInteger(override.hot?.runs) ? { runs: override.hot.runs } : {}),
    ...(Number.isInteger(override.hot?.hours) ? { hours: override.hot.hours } : {}),
  };
  const warm = {
    ...base.warm,
    ...(Number.isInteger(override.warm?.days) ? { days: override.warm.days } : {}),
    ...(Number.isInteger(override.warm?.runs) ? { runs: override.warm.runs } : {}),
  };
  const mode = override.hot?.hours !== undefined && override.hot?.runs === undefined ? 'hours'
    : override.hot?.runs !== undefined && override.hot?.hours === undefined ? 'runs'
      : base.mode;
  const focus = MEMORY_FOCUSES.includes(override.focus) ? override.focus : base.focus;
  return { mode, hot, warm, focus };
}

/** Tier 0: Reads deterministic cursor state for a routine, or an empty default when absent or unreadable. */
export function readCursor(root, id) {
  if (!SAFE_ID.test(id ?? '')) return null;
  const raw = readPrivateFile(cursorPath(root, id), MAX_CURSOR_BYTES);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Tier 0: Merges non-secret cursor fields atomically within `MAX_CURSOR_BYTES`. */
export function updateCursor(root, id, patch = {}, now = Date.now()) {
  assertSafeId(id);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('Cursor update must be an object.');
  // Validate content fields only; Hobkin's internal `once:<64-hex>` run IDs must not trip secret detection.
  const { lastRunId: _ignoredRunId, ...checkablePatch } = patch;
  assertNoSecret(JSON.stringify(checkablePatch), 'routine cursor');
  const existing = readCursor(root, id) ?? { version: 1, state: {}, recentActions: [] };
  const mergedState = {
    ...(existing.state && typeof existing.state === 'object' && !Array.isArray(existing.state) ? existing.state : {}),
    ...(patch.state && typeof patch.state === 'object' && !Array.isArray(patch.state) ? patch.state : {}),
  };
  const next = {
    ...existing,
    ...patch,
    version: 1,
    updatedAt: new Date(now).toISOString(),
    state: mergedState,
  };
  if (Buffer.byteLength(JSON.stringify(next)) > MAX_CURSOR_BYTES) {
    // Keep system metadata and drop oldest user state keys if needed, or reject oversized patches.
    throw Error(`Routine cursor exceeds ${MAX_CURSOR_BYTES} bytes.`);
  }
  mkdirSync(checkDir(root, id), { recursive: true, mode: 0o700 });
  atomicJson(cursorPath(root, id), next);
  return next;
}

function readAllHotEpisodes(root, id) {
  const raw = readPrivateFile(hotPath(root, id), MAX_HOT_FILE_BYTES * 2);
  if (!raw) return [];
  const entries = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object' && typeof entry.at === 'string') {
        const atMs = Date.parse(entry.at);
        if (Number.isFinite(atMs)) entries.push({ entry, atMs });
      }
    } catch {
      // Ignore corrupt or truncated lines.
    }
  }
  return entries;
}

/**
 * Tier 1: Returns the active hot-memory episodes within the routine's cadence policy.
 * - `mode === 'hours'` (e.g. Slack every 30m): entries within `hot.hours` (capped at `hot.runs`), keeping at least
 *   the single newest entry so overnight gaps never start completely blind.
 * - `mode === 'runs'` (e.g. Email prev 3 checks, weekly prev 4 runs): newest `hot.runs` entries.
 */
export function readHotEpisodes(root, id, policy = resolveMemoryPolicy(), now = Date.now()) {
  if (!SAFE_ID.test(id ?? '')) return [];
  const all = readAllHotEpisodes(root, id);
  if (!all.length) return [];
  const maxRuns = Math.max(1, policy.hot?.runs ?? 3);
  if (policy.mode === 'hours' && Number.isFinite(policy.hot?.hours)) {
    const cutoff = now - policy.hot.hours * HOUR_MS;
    const within = [];
    for (const item of all) if (item.atMs >= cutoff) within.push(item.entry);
    return within.length ? within.slice(-maxRuns) : [all[all.length - 1].entry];
  }
  return all.slice(-maxRuns).map(item => item.entry);
}

/** All retained hot episodes on disk (up to rolling trim cap), used by Dreaming for warm/dream compilation. */
export function readHotHistory(root, id, { sinceMs = 0, limit = 50 } = {}) {
  if (!SAFE_ID.test(id ?? '')) return [];
  const all = readAllHotEpisodes(root, id);
  const kept = [];
  for (const item of all) if (item.atMs >= sinceMs) kept.push(item.entry);
  return kept.slice(-limit);
}

function trimHotFile(file) {
  const text = readFileSync(file, 'utf8');
  const cut = text.indexOf('\n', Math.max(0, text.length - KEPT_HOT_FILE_BYTES));
  writePrivate(file, cut === -1 ? text : text.slice(cut + 1));
}

function sanitizeObserved(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(item => typeof item === 'string' && item.trim())
    .slice(0, MAX_OBSERVED)
    .map(item => item.trim().slice(0, MAX_OBSERVED_ITEM));
}

/** Tier 1: Appends one structured episode to `checks/<id>/hot.jsonl` after enforcing secret safety. */
export function appendHotEpisode(root, id, episode, { now = Date.now() } = {}) {
  assertSafeId(id);
  const summary = String(episode.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY);
  const observed = sanitizeObserved(episode.observed);
  const actionsTaken = sanitizeObserved(episode.actionsTaken);
  const entry = {
    runId: String(episode.runId ?? ''),
    at: typeof episode.at === 'string' && Number.isFinite(Date.parse(episode.at)) ? episode.at : new Date(now).toISOString(),
    trigger: episode.trigger ?? 'scheduled',
    status: String(episode.status ?? 'completed'),
    quiet: Boolean(episode.quiet),
    ...(episode.triage ? { triage: String(episode.triage) } : {}),
    summary,
    ...(observed.length ? { observed } : {}),
    ...(actionsTaken.length ? { actionsTaken } : {}),
  };
  const { runId: _ignoredRunId, ...checkableEntry } = entry;
  assertNoSecret(JSON.stringify(checkableEntry), 'routine hot memory');
  const line = JSON.stringify(entry);
  mkdirSync(checkDir(root, id), { recursive: true, mode: 0o700 });
  const file = hotPath(root, id);
  appendFileSync(file, `${line}\n`, { mode: 0o600 });
  if (statSync(file).size > MAX_HOT_FILE_BYTES) trimHotFile(file);
  return entry;
}

/** Tier 2: Reads the dream-maintained rolling warm episodic summary (`checks/<id>/warm.md`). */
export function readWarmMemory(root, id) {
  if (!SAFE_ID.test(id ?? '')) return null;
  const raw = readPrivateFile(warmPath(root, id), MAX_WARM_BYTES + 2048);
  return parseMarkdownWithFrontmatter(raw);
}

/** Tier 2: Writes the dream-maintained warm memory atomically after secret and size checks. */
export function writeWarmMemory(root, id, { text, meta = {}, now = Date.now(), onlyIfChanged = false }) {
  assertSafeId(id);
  const body = String(text ?? '').trim();
  if (!body) throw Error('Warm memory text must be nonempty.');
  if (Buffer.byteLength(body) > MAX_WARM_BYTES) throw Error(`Warm memory exceeds ${MAX_WARM_BYTES} bytes.`);
  assertNoSecret(body, 'routine warm memory');
  const previous = readPrivateFile(warmPath(root, id), MAX_WARM_BYTES + 2048);
  if (onlyIfChanged && previous && parseMarkdownWithFrontmatter(previous)?.text?.trim() === body) {
    return { meta: null, text: body, before: previous, after: previous };
  }
  const header = {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    ...meta,
    ...(previous ? { previousHash: digest(previous) } : {}),
  };
  const content = `---\n${JSON.stringify(header, null, 2)}\n---\n${body}\n`;
  mkdirSync(checkDir(root, id), { recursive: true, mode: 0o700 });
  writePrivate(warmPath(root, id), content);
  return { meta: header, text: body, before: previous, after: content };
}

/** Tier 3: Reads the introductory dreamt experience compile (`checks/<id>/dream.md`). */
export function readDreamCompile(root, id) {
  if (!SAFE_ID.test(id ?? '')) return null;
  const raw = readPrivateFile(dreamCompilePath(root, id), MAX_DREAM_COMPILE_BYTES + 2048);
  return parseMarkdownWithFrontmatter(raw);
}

/** Tier 3: Writes the introductory dreamt experience compile atomically after secret and size checks. */
export function writeDreamCompile(root, id, { text, meta = {}, now = Date.now(), onlyIfChanged = false }) {
  assertSafeId(id);
  const body = String(text ?? '').trim();
  if (!body) throw Error('Dream compile text must be nonempty.');
  if (Buffer.byteLength(body) > MAX_DREAM_COMPILE_BYTES) throw Error(`Dream compile exceeds ${MAX_DREAM_COMPILE_BYTES} bytes.`);
  assertNoSecret(body, 'routine dream compile');
  const previous = readPrivateFile(dreamCompilePath(root, id), MAX_DREAM_COMPILE_BYTES + 2048);
  if (onlyIfChanged && previous && parseMarkdownWithFrontmatter(previous)?.text?.trim() === body) {
    return { meta: null, text: body, before: previous, after: previous };
  }
  const header = {
    version: 1,
    dreamtAt: new Date(now).toISOString(),
    ...meta,
    ...(previous ? { previousHash: digest(previous) } : {}),
  };
  const content = `---\n${JSON.stringify(header, null, 2)}\n---\n${body}\n`;
  mkdirSync(checkDir(root, id), { recursive: true, mode: 0o700 });
  writePrivate(dreamCompilePath(root, id), content);
  return { meta: header, text: body, before: previous, after: content };
}

/** Recent user decisions and action-item outcomes tied to this routine, so runs know what actions were taken. */
export function recentRoutineActions(root, id, limit = MAX_RECENT_ACTIONS) {
  try {
    const items = answeredByUser(root, 0)
      .filter(item => item.answeredAt && item.answerTo?.id === id && ['routine', 'action', 'routines'].includes(item.answerTo?.kind))
      .toSorted((left, right) => String(right.answeredAt).localeCompare(String(left.answeredAt)))
      .slice(0, limit);
    return items.map(item => ({
      at: item.answeredAt,
      kind: item.answerTo.kind,
      question: String(item.question ?? '').slice(0, 140),
      answer: String(item.typed ?? item.answer ?? '').slice(0, 140),
      ...(item.byDefault ? { byDefault: true } : {}),
    }));
  } catch {
    return [];
  }
}

/**
 * Records a finished routine run into Tier 0 (`cursor.json`) and Tier 1 (`hot.jsonl`), for both quiet runs
 * (`hobkin_quiet` / `no_change`) and reporting runs. Never throws into the run commit path.
 */
export function recordRunEpisode(root, run, { quiet = false, now = Date.now() } = {}) {
  const id = run?.scheduleId;
  if (!SAFE_ID.test(id ?? '') || id.startsWith('work.') || id.startsWith('hobkin.') || id.startsWith('session.') || id === 'catch-up' || id === 'dream') {
    return null;
  }
  try {
    const triage = reportTriage(run);
    const quietMeta = completedQuietReceipt(run);
    // A failed attempt updates its history, never the last good coverage or quiet receipt.
    quiet = quiet && ['completed', 'no_change'].includes(run.status);
    const rawSummary = quietMeta?.summary
      || triage?.message
      || reportText(runOutcomeText(run) || (quiet ? 'Checked cleanly; nothing new.' : 'Finished.')).split('\n', 1)[0];
    const summary = String(rawSummary ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY) || 'Checked cleanly; nothing new.';
    const actions = recentRoutineActions(root, id, MAX_RECENT_ACTIONS);
    const episode = appendHotEpisode(root, id, {
      runId: run.id,
      at: run.finishedAt ?? new Date(now).toISOString(),
      trigger: run.trigger ?? 'scheduled',
      status: run.status,
      quiet: quiet || run.status === 'no_change' || Boolean(quietMeta),
      triage: triage?.level ?? (quiet ? 'nothing' : undefined),
      summary,
      observed: quietMeta?.observed,
      actionsTaken: actions.slice(0, 3).map(a => `${a.at.slice(0, 10)}: ${a.question} -> ${a.answer}`),
    }, { now });

    const cursorState = quietMeta?.cursor && typeof quietMeta.cursor === 'object' && !Array.isArray(quietMeta.cursor)
      ? quietMeta.cursor
      : {};
    updateCursor(root, id, {
      lastRunId: run.id,
      lastRunAt: episode.at,
      lastStatus: run.status,
      lastQuiet: episode.quiet,
      lastSummary: episode.summary,
      ...(episode.quiet ? { lastQuietAt: episode.at } : { lastReportAt: episode.at }),
      recentActions: actions,
      state: cursorState,
    }, now);
    return episode;
  } catch {
    return null;
  }
}

/**
 * Assembles the complete bounded stratified memory bundle for one routine:
 * - `dream`: Tier 3 introductory compile (`checks/<id>/dream.md`)
 * - `memoryContext`: `{ policy, cursor, hot, warm }` sized to the routine's cadence policy
 */
export function readRoutineMemoryBundle(root, schedule, now = Date.now()) {
  const id = typeof schedule === 'string' ? schedule : schedule?.id;
  if (!SAFE_ID.test(id ?? '')) return { policy: resolveMemoryPolicy(), dream: null, warm: null, hot: [], cursor: null };
  const policy = resolveMemoryPolicy(typeof schedule === 'object' ? schedule : { id });
  const dream = readDreamCompile(root, id);
  const warm = readWarmMemory(root, id);
  const hot = readHotEpisodes(root, id, policy, now);
  const cursor = readCursor(root, id);
  const actions = cursor?.recentActions?.length ? cursor.recentActions : recentRoutineActions(root, id, MAX_RECENT_ACTIONS);
  const mergedCursor = cursor ? { ...cursor, recentActions: actions } : (actions.length ? { version: 1, state: {}, recentActions: actions } : null);
  return {
    policy,
    dream,
    warm,
    hot,
    cursor: mergedCursor,
  };
}
