import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { loadPiSdk } from './pi-installation.mjs';
import { atomicJson } from './config.mjs';
import { readKeptJson } from './work/store.mjs';
import { openWindows, readGoogleAiUltra, readSubscription, writeSubscription } from './work/usage.mjs';
import { withSample } from './agent-choices/outlook.mjs';

export const USAGE_HELP = `Usage: hobkin usage [--json | --widget] [--fresh]
What is left of each subscription, in its five-hour and seven-day windows: Claude, OpenAI (which Pi signs in to) and Antigravity's two pools, Gemini and its other models. Reading it spends no tokens.
  --json    the same as JSON, for programs that choose a model
  --widget  one line a subscription, as a widget for Home
  --fresh   read again now, instead of answers up to two minutes old`;

const SECOND_MS = 1000;
const MINUTE_MS = 60000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 31 * DAY_MS;
const KEPT_MS = 2 * MINUTE_MS;
const OAUTH_REFRESH_MARGIN_MS = 5 * MINUTE_MS;
const READ_TIMEOUT_MS = 20000;
const MAX_OUTPUT = 1024 * 1024;
const EPOCH_MS_THRESHOLD = 1e12;
const OPENAI_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const OPENAI_JWT_CLAIM = 'https://api.openai.com/auth';
const OPENAI_NO_REPLY = 'No OpenAI reply in Pi has said what is left since its window reset.';
const OPENAI_UNAVAILABLE = 'OpenAI did not say what is left. Check your connection or openai-codex sign-in in Pi.';
const OPENAI_AUTH_REJECTED = 'OpenAI did not accept the saved sign-in. Run /login openai-codex in Pi.';
const OPENAI_AUTH_EXPIRED = 'OpenAI sign-in expired and could not be refreshed. Run /login openai-codex in Pi.';
const OPENAI_NO_WINDOWS = 'OpenAI did not report any active usage windows.';
// Under half left is orange and under a fifth is red, as the user reads the widget.
const LOW_PERCENT = 50;
const EMPTY_PERCENT = 20;
const WINDOW_NAMES = { '5h': '5 hours', '7d': '7 days' };

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = value => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));
const list = value => (Array.isArray(value) ? value.filter(isObject) : []);
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
const parsed = raw => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};
const timestampMs = value => {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? ms : -Infinity;
};
const resetOf = value => {
  const at = typeof value === 'number' ? value : Date.parse(value ?? '');
  return at > 0 ? at : null;
};
// Rounds down, so a sliver never reads as more than it is.
const windowOf = (id, left, resetAt) => ({ id, leftPercent: Math.floor(Math.max(0, Math.min(100, left)) + 1e-6), resetAt: resetOf(resetAt) });
const planOf = (id, name, windows, at, problem) => ({
  id,
  name,
  at,
  windows: windows.toSorted((a, b) => Number(b.id === '5h') - Number(a.id === '5h')),
  problem: windows.length ? null : problem,
});

/** Claude's plan from the report Claude Code attaches to its own `/usage` answer. No model is called for it. */
export function claudePlan(output, now) {
  const report = String(output ?? '').split('\n').map(parsed).find(line => isObject(line?.usage_report))?.usage_report;
  const windows = list(report?.rate_limits?.limits).flatMap(limit => {
    if (!Number.isFinite(limit.percent)) return [];
    const left = 100 - limit.percent;
    if (limit.kind === 'session') return [windowOf('5h', left, limit.resets_at)];
    if (limit.kind === 'weekly_all') return [windowOf('7d', left, limit.resets_at)];
    const model = text(limit.scope?.model?.display_name);
    return limit.kind === 'weekly_scoped' && model ? [{ ...windowOf(`7d:${model}`, left, limit.resets_at), model }] : [];
  });
  return planOf('claude', 'Claude', windows, new Date(now).toISOString(), 'Claude Code did not say what is left. Check that claude is installed and signed in.');
}

/** Antigravity's two pools: Gemini, and the other makers' models it carries. Each has its own limits. */
export function antigravityPlans(output, now) {
  const answer = parsed(output ?? '');
  const groups = answer?.status === 'SUCCESS' ? list(answer.command?.data?.groups) : [];
  const at = new Date(now).toISOString();
  const plan = (id, name, group) => planOf(id, name, list(group?.buckets).flatMap(bucket => {
    const window = { '5h': '5h', weekly: '7d', '7d': '7d' }[bucket.window];
    return window && Number.isFinite(bucket.remaining_fraction) ? [windowOf(window, bucket.remaining_fraction * 100, bucket.reset_time)] : [];
  }), at, groups.length ? `Antigravity gave no limits for ${id === 'gemini' ? 'Gemini' : 'its other models'}.` : 'Antigravity did not say what is left. Check that agy is installed and signed in.');
  const isGemini = group => /gemini/i.test(group.name ?? '');
  return [
    plan('gemini', 'Gemini', groups.find(isGemini)),
    plan('antigravity-other', 'Antigravity others', groups.find(group => !isGemini(group))),
  ];
}

function openaiWindowId(windowMinutes) {
  if (windowMinutes === 300) return '5h';
  if (windowMinutes === 10080) return '7d';
  if (windowMinutes >= 1440 && windowMinutes % 1440 === 0) return `${windowMinutes / 1440}d`;
  return windowMinutes > 0 ? `${Math.round(windowMinutes / 60)}h` : 'window';
}

/** Parses ChatGPT Codex `/wham/usage` JSON into a normalized subscription reading, or `null` when no valid windows exist. */
export function openaiUsageReading(payload, now = Date.now()) {
  const limit = isObject(payload?.rate_limit) ? payload.rate_limit : null;
  if (!limit) return null;
  const parseWindow = entry => {
    if (!isObject(entry)) return null;
    const used = entry.used_percent ?? entry.usedPercent;
    if (!isNumber(used)) return null;
    const seconds = entry.limit_window_seconds ?? entry.window_seconds;
    const minutes = entry.window_minutes ?? entry.windowMinutes;
    const windowMinutes = isNumber(seconds) && Number(seconds) > 0
      ? Math.round(Number(seconds) / 60)
      : isNumber(minutes) && Number(minutes) > 0
        ? Number(minutes)
        : null;
    const rawReset = entry.reset_at ?? entry.resets_at ?? entry.resetAt;
    const resetAfter = entry.reset_after_seconds;
    const resetAt = isNumber(rawReset) && Number(rawReset) > 0
      ? (Number(rawReset) >= EPOCH_MS_THRESHOLD ? Math.round(Number(rawReset)) : Math.round(Number(rawReset) * SECOND_MS))
      : isNumber(resetAfter) && Number(resetAfter) > 0
        ? now + Math.round(Number(resetAfter) * SECOND_MS)
        : null;
    return {
      usedPercent: Number(used),
      ...(windowMinutes !== null ? { windowMinutes } : {}),
      ...(resetAt !== null ? { resetAt } : {}),
    };
  };
  const primary = parseWindow(limit.primary_window ?? limit.primary);
  const secondary = parseWindow(limit.secondary_window ?? limit.secondary);
  if (!primary && !secondary) return null;
  return {
    at: new Date(now).toISOString(),
    ...(primary ? { primary } : {}),
    ...(secondary ? { secondary } : {}),
  };
}

/** The OpenAI plan Pi signs in to, from a live usage check or the last Codex reply Pi observed. */
export function openaiPlan(reading, now) {
  const windows = openWindows(reading, now).map(({ usedPercent, windowMinutes, resetAt }) =>
    windowOf(openaiWindowId(windowMinutes), 100 - usedPercent, resetAt));
  return planOf('openai', 'OpenAI', windows, reading?.at ?? null, OPENAI_NO_REPLY);
}

const searchPath = () => [process.env.PATH, join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(delimiter);

const runProgram = (file, args) => new Promise(resolve => {
  const options = { cwd: tmpdir(), timeout: READ_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, encoding: 'utf8', env: { ...process.env, PATH: searchPath() } };
  const child = execFile(file, args, options, (error, stdout) => resolve(error ? null : stdout));
  child.stdin?.end();
});

// The user's own hooks and MCP servers have no part in asking for a number.
const CLAUDE_ARGS = ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'];

const openOf = (plan, now) => list(plan?.windows).filter(window => !window.resetAt || window.resetAt > now);

const expiredProblem = plan => {
  if (plan.problem) return plan.problem;
  if (plan.id === 'openai') return OPENAI_NO_REPLY;
  if (plan.id === 'claude') return 'Claude Code did not say what is left since its window reset.';
  return `${shownName(plan)} has no active usage window since its last reset.`;
};

// A source that fails keeps what it last said, with the time it said it, for the windows that have not reset since.
function orLast(plan, kept, now) {
  const last = plan.problem && list(kept?.plans).find(({ id }) => id === plan.id);
  const windows = last ? openOf(last, now) : [];
  return windows.length ? { ...plan, windows, at: last.at } : plan;
}

const piAuthFile = agentDir => join(agentDir ?? process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent'), 'auth.json');

function jwtAccountId(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return text(payload?.[OPENAI_JWT_CLAIM]?.chatgpt_account_id);
  } catch {
    return null;
  }
}

function readStoredOpenaiCodexAuth(agentDir) {
  try {
    const stored = parsed(readFileSync(piAuthFile(agentDir), 'utf8'));
    const entry = stored?.['openai-codex'];
    if (!isObject(entry) || entry.type !== 'oauth' || !text(entry.access)) return null;
    return entry;
  } catch {
    return null;
  }
}

async function refreshOpenaiCodexAuth(agentDir, signal) {
  const { ModelRuntime } = await loadPiSdk();
  const authPath = piAuthFile(agentDir);
  const runtime = await ModelRuntime.create({
    authPath,
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  try {
    const resolved = await runtime.getAuth('openai-codex', { signal });
    const access = text(resolved?.auth?.apiKey);
    if (!access) return null;
    const stored = readStoredOpenaiCodexAuth(agentDir);
    return { access, accountId: text(stored?.accountId) ?? jwtAccountId(access) };
  } finally {
    await runtime.settleCredentialWrites().catch(() => {});
  }
}

/**
 * Fetches current OpenAI Codex subscription windows via Pi's existing `openai-codex` OAuth sign-in
 * (`GET https://chatgpt.com/backend-api/wham/usage`). Read-only, zero tokens, never discloses credentials.
 */
export async function fetchOpenaiUsage({ agentDir, now = Date.now(), fetchImpl = globalThis.fetch, refreshAuth = refreshOpenaiCodexAuth } = {}) {
  const stored = readStoredOpenaiCodexAuth(agentDir);
  if (!stored) return { status: 'unconfigured' };
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  let access = text(stored.access);
  let accountId = text(stored.accountId) ?? jwtAccountId(access);
  const needsRefresh = !Number.isFinite(stored.expires) || stored.expires <= now + OAUTH_REFRESH_MARGIN_MS;
  if (needsRefresh) {
    try {
      const refreshed = await refreshAuth(agentDir, signal);
      if (!refreshed?.access) return { status: 'error', problem: OPENAI_AUTH_EXPIRED };
      access = refreshed.access;
      accountId = refreshed.accountId ?? accountId;
    } catch {
      return { status: 'error', problem: OPENAI_AUTH_EXPIRED };
    }
  }
  try {
    const response = await fetchImpl(OPENAI_USAGE_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${access}`,
        ...(accountId ? { 'chatgpt-account-id': accountId } : {}),
        originator: 'pi',
        accept: 'application/json',
      },
      signal,
    });
    if (response.status === 401 || response.status === 403) return { status: 'error', problem: OPENAI_AUTH_REJECTED };
    if (!response.ok) return { status: 'error', problem: OPENAI_UNAVAILABLE };
    const reading = openaiUsageReading(await response.json(), now);
    if (!reading) return { status: 'error', problem: OPENAI_NO_WINDOWS };
    return { status: 'ok', reading };
  } catch {
    return { status: 'error', problem: OPENAI_UNAVAILABLE };
  }
}

/** True when Pi's auth store holds a Google AI Ultra OAuth sign-in. Inspects key presence and type only, never tokens. */
export function hasGoogleAiUltraAuth(agentDir) {
  try {
    const stored = parsed(readFileSync(piAuthFile(agentDir), 'utf8'));
    return isObject(stored?.['google-ai-ultra']) && stored['google-ai-ultra'].type === 'oauth';
  } catch {
    return false;
  }
}

/** Status of Google AI Ultra's monthly third-party allowance in Pi, which Google does not meter as a remaining percent. */
export function googleAiUltraStatus({ signedIn, state }, now) {
  const resetAt = resetOf(state?.resetAt);
  const atMs = Date.parse(state?.at ?? '');
  const activeLimit = state?.limited === true && (resetAt !== null ? resetAt > now : Number.isFinite(atMs) && now - atMs < MONTH_MS);
  if (activeLimit) {
    return { id: 'google-ai-ultra', name: 'Gemini in Pi', state: 'limited', resetAt, at: text(state?.at) ?? new Date(now).toISOString() };
  }
  if (!signedIn) return null;
  return { id: 'google-ai-ultra', name: 'Gemini in Pi', state: 'ok', resetAt: null, at: text(state?.at) ?? new Date(now).toISOString() };
}

const unmeteredOf = (root, now, agentDir) => {
  const ultra = googleAiUltraStatus({ signedIn: hasGoogleAiUltraAuth(agentDir), state: readGoogleAiUltra(root) }, now);
  return ultra ? [ultra] : [];
};

const fileOf = root => join(root, 'work', 'plan-usage.json');
const inFlight = new Map();

function normalizeKeptPlan(plan, now) {
  const windows = openOf(plan, now);
  return { ...plan, windows, problem: windows.length ? (plan.problem ?? null) : expiredProblem(plan) };
}

function bestCachedOpenai(kept, sub, now) {
  const keptRaw = list(kept?.plans).find(({ id }) => id === 'openai');
  const keptPlan = keptRaw ? { ...keptRaw, windows: openOf(keptRaw, now) } : null;
  const subPlan = sub ? openaiPlan(sub, now) : null;
  const keptOpen = keptPlan?.windows.length ? keptPlan : null;
  const subOpen = subPlan?.windows.length ? subPlan : null;
  if (subOpen && keptOpen) return timestampMs(subOpen.at) >= timestampMs(keptOpen.at) ? subOpen : keptOpen;
  return subOpen ?? keptOpen;
}

function mergeOpenaiPlans(root, now, keptPlans) {
  const normalized = keptPlans.map(plan => normalizeKeptPlan(plan, now));
  const sub = readSubscription(root);
  const subPlan = openaiPlan(sub, now);
  const index = normalized.findIndex(({ id }) => id === 'openai');
  if (index < 0) {
    const [claude, ...others] = normalized;
    return claude ? [claude, subPlan, ...others] : [subPlan];
  }
  const keptOpenai = normalized[index];
  if (subPlan.windows.length && timestampMs(subPlan.at) > timestampMs(keptOpenai.at)) {
    const next = [...normalized];
    next[index] = subPlan;
    return next;
  }
  return normalized;
}

/** True when a plan has cached windows that failed to refresh or are older than the freshness cache window. */
export function isStalePlan(plan, now) {
  if (!plan?.windows?.length) return false;
  if (plan.problem) return true;
  const atMs = timestampMs(plan.at);
  return atMs === -Infinity || now - atMs > KEPT_MS;
}

/** What was last read, asking no program: every plan with its windows still open, and how much each had over the last hours. */
export function lastPlans(root, now = Date.now(), { agentDir } = {}) {
  const kept = readKeptJson(fileOf(root), null);
  const plans = kept?.plans?.length ? mergeOpenaiPlans(root, now, kept.plans) : [];
  const unmetered = unmeteredOf(root, now, agentDir);
  return { at: kept?.at ?? null, plans, ...(unmetered.length ? { unmetered } : {}), samples: list(kept?.samples) };
}

function resolveOpenaiPlan(root, openaiResult, kept, sub, now) {
  if (openaiResult?.status === 'ok' && openaiResult.reading) {
    const stored = writeSubscription(root, openaiResult.reading) ?? openaiResult.reading;
    const live = openaiPlan(stored, now);
    if (live.windows.length) return live;
    const cached = bestCachedOpenai(kept, sub, now);
    return cached ? { ...cached, problem: OPENAI_NO_WINDOWS } : planOf('openai', 'OpenAI', [], stored.at ?? null, OPENAI_NO_WINDOWS);
  }
  if (openaiResult?.status === 'error') {
    const problem = text(openaiResult.problem) ?? OPENAI_UNAVAILABLE;
    // If a live Pi turn captured a newer reading while this check was in flight, keep that fresher reading.
    const liveSub = sub && timestampMs(sub.at) > now ? openaiPlan(sub, now) : null;
    if (liveSub?.windows.length) return liveSub;
    const cached = bestCachedOpenai(kept, sub, now);
    if (cached) return { id: 'openai', name: 'OpenAI', at: cached.at, windows: cached.windows, problem };
    const lastAt = sub?.at ?? list(kept?.plans).find(({ id }) => id === 'openai')?.at ?? null;
    return planOf('openai', 'OpenAI', [], lastAt, problem);
  }
  const subPlan = openaiPlan(sub, now);
  const keptOpenai = list(kept?.plans).find(({ id }) => id === 'openai');
  if (keptOpenai) {
    const keptOpen = openOf(keptOpenai, now);
    if (keptOpen.length && (!subPlan.windows.length || timestampMs(keptOpenai.at) > timestampMs(subPlan.at))) {
      return { ...keptOpenai, windows: keptOpen, problem: keptOpenai.problem ?? null };
    }
  }
  return subPlan;
}

async function refreshPlansNow(root, { now, run, fetchOpenai, agentDir }) {
  const [claude, antigravity, openaiResult] = await Promise.all([
    run('claude', CLAUDE_ARGS),
    run('agy', ['usage', '--json']),
    Promise.resolve().then(() => fetchOpenai({ agentDir, now })).catch(() => ({ status: 'error', problem: OPENAI_UNAVAILABLE })),
  ]);
  // Read again: another command or Pi turn may have written while this one waited.
  const kept = readKeptJson(fileOf(root), null);
  const sub = readSubscription(root);
  const askedClaude = orLast(claudePlan(claude, now), kept, now);
  const askedAntigravity = antigravityPlans(antigravity, now).map(plan => orLast(plan, kept, now));
  const askedOpenai = resolveOpenaiPlan(root, openaiResult, kept, sub, now);
  const at = new Date(now).toISOString();
  const plans = [askedClaude, askedOpenai, ...askedAntigravity];
  const unmetered = unmeteredOf(root, now, agentDir);
  atomicJson(fileOf(root), { at, plans, samples: withSample(list(kept?.samples), plans, now) });
  return { at, plans, ...(unmetered.length ? { unmetered } : {}) };
}

/**
 * Every plan and what is left of it. External providers are asked at most every two minutes unless `fresh` is set,
 * and concurrent calls for the same home coalesce into a single refresh.
 */
export async function readPlans(root, { now = Date.now(), run = runProgram, fetchOpenai = fetchOpenaiUsage, fresh = false, agentDir } = {}) {
  const key = `${root}\0${piAuthFile(agentDir)}`;
  const active = inFlight.get(key);
  if (active) return active;
  if (!fresh) {
    const last = lastPlans(root, now, { agentDir });
    const age = now - Date.parse(last.at);
    if (age >= 0 && age < KEPT_MS && last.plans.length) {
      return { at: last.at, plans: last.plans, ...(last.unmetered?.length ? { unmetered: last.unmetered } : {}) };
    }
  }
  const pending = refreshPlansNow(root, { now, run, fetchOpenai, agentDir }).finally(() => {
    if (inFlight.get(key) === pending) inFlight.delete(key);
  });
  inFlight.set(key, pending);
  return pending;
}

const clock = (at, timeZone, options) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone, ...options }).format(at);

/** When a window resets: "Jan 15" past a week, "Thu 08:00" within a week, or "in 3h 28m" within a day. */
function resetTime(resetAt, now, timeZone) {
  const wait = resetAt - now;
  if (wait >= 7 * DAY_MS) return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone }).format(resetAt);
  if (wait >= DAY_MS) return clock(resetAt, timeZone, { weekday: 'short' }).replace(',', '');
  const hours = Math.floor(wait / HOUR_MS);
  const minutes = Math.floor((wait % HOUR_MS) / MINUTE_MS);
  return `in ${[hours && `${hours}h`, minutes && `${minutes}m`].filter(Boolean).join(' ') || 'a minute'}`;
}

const leftWords = percent => (percent < 1 ? 'under 1% left' : `${percent}% left`);
const leftAndReset = ({ leftPercent, resetAt }, now, timeZone) => `${leftWords(leftPercent)}${resetAt ? ` · resets ${resetTime(resetAt, now, timeZone)}` : ''}`;
const toneOf = percent => (percent < EMPTY_PERCENT ? 'bad' : percent < LOW_PERCENT ? 'warn' : 'ok');

// A week that covers one model matters only once it is tighter than the week that covers them all.
const shownWindows = ({ windows }) => {
  const week = windows.find(({ id }) => id === '7d');
  return windows.filter(window => !window.model || !week || window.leftPercent < week.leftPercent);
};

// The Gemini numbers are Antigravity's own, so people read that in the name. Programs keep the plan's plain name.
const shownName = ({ id, name }) => (id === 'gemini' ? 'Antigravity Gemini' : name);

const windowLabel = window => (window.model ? `${window.model}, 7 days` : WINDOW_NAMES[window.id] ?? window.id);

const asOfClock = (at, now, timeZone) => {
  const ms = timestampMs(at);
  if (ms === -Infinity) return null;
  return clock(ms, timeZone, now - ms > DAY_MS / 2 ? { weekday: 'short' } : {});
};

const staleTag = (plan, now, timeZone) => {
  const when = asOfClock(plan.at, now, timeZone);
  return when ? `as of ${when}` : 'stale';
};

// What the numbers do not say by themselves: a plan that could not be read, and one whose numbers are stale or failed to refresh.
// Antigravity's two pools fail together, so the same words are said once.
function asides({ plans }, now, timeZone, { concise = false } = {}) {
  const items = list(plans);
  const gemini = items.find(({ id }) => id === 'gemini');
  const other = items.find(({ id }) => id === 'antigravity-other');
  const combinedAntigravityStale = gemini && other
    && isStalePlan(gemini, now) && isStalePlan(other, now)
    && gemini.at === other.at && gemini.problem === other.problem;
  return [...new Set(items.flatMap(plan => {
    if (!plan.windows.length) return [plan.problem ?? expiredProblem(plan)];
    if (!isStalePlan(plan, now)) return [];
    const name = combinedAntigravityStale && (plan.id === 'gemini' || plan.id === 'antigravity-other') ? 'Antigravity' : shownName(plan);
    const when = asOfClock(plan.at, now, timeZone);
    if (plan.problem) {
      return [concise
        ? `${name} stale${when ? ` (as of ${when})` : ''}.`
        : `${name} stale${when ? ` (as of ${when})` : ''}: ${plan.problem}`];
    }
    return [`${name} as of ${when ?? 'earlier'}.`];
  }))];
}

function gaugeOf({ leftPercent, resetAt }, now, timeZone) {
  return {
    value: leftPercent,
    text: leftPercent < 1 ? '<1%' : `${leftPercent}%`,
    ...(resetAt ? { note: resetTime(resetAt, now, timeZone) } : {}),
    tone: toneOf(leftPercent),
  };
}

function statusRowOf(entry, now, timeZone) {
  if (entry.state === 'limited') {
    const resetAt = resetOf(entry.resetAt);
    return {
      label: entry.name,
      status: resetAt && resetAt > now ? `Monthly limit reached · resets ${resetTime(resetAt, now, timeZone)}` : 'Monthly limit reached',
      tone: 'bad',
    };
  }
  return { label: entry.name, status: 'Limit not reached, status unknown', tone: 'quiet' };
}

/** The plans as a widget for Home: one line a plan, its five hours beside its seven days, each bar full when nothing is spent. */
export function planGauges(reading, now, timeZone) {
  const metered = list(reading.plans);
  const plans = metered.filter(plan => plan.windows.length);
  const columns = Object.keys(WINDOW_NAMES).filter(id => plans.some(plan => plan.windows.some(window => window.id === id)));
  const rows = [
    ...plans.map(plan => ({
      label: shownName(plan),
      cells: columns.map(id => {
        const window = plan.windows.find(window => window.id === id);
        return window ? gaugeOf(window, now, timeZone) : null;
      }),
      ...(isStalePlan(plan, now) ? { stale: staleTag(plan, now, timeZone) } : {}),
    })),
    ...list(reading.unmetered).map(entry => statusRowOf(entry, now, timeZone)),
  ];
  const hasStale = plans.some(plan => isStalePlan(plan, now));
  const hasFresh = plans.some(plan => !isStalePlan(plan, now));
  const hasUnavailable = metered.some(plan => !plan.windows.length);
  const freshness = !plans.length && hasUnavailable
    ? 'unavailable'
    : (hasStale || hasUnavailable)
      ? (hasFresh ? 'partial' : 'stale')
      : undefined;
  const note = asides(reading, now, timeZone, { concise: true }).join(' ');
  if (!columns.length) {
    const lines = [...list(reading.unmetered).map(entry => {
      const row = statusRowOf(entry, now, timeZone);
      return `${row.label}: ${row.status}`;
    }), ...(note ? [note] : [])];
    return { view: 'text', text: lines.join('\n'), ...(freshness ? { freshness } : {}) };
  }
  return {
    view: 'gauges',
    columns: columns.map(id => ({ label: WINDOW_NAMES[id], text: 'left', note: 'resets' })),
    rows,
    ...(freshness ? { freshness } : {}),
    ...(note ? { note } : {}),
  };
}

export function formatPlans(reading, now, timeZone) {
  const rows = [
    ...reading.plans.flatMap(plan => shownWindows(plan).map(window => [`${shownName(plan)} · ${windowLabel(window)}`, leftAndReset(window, now, timeZone)])),
    ...list(reading.unmetered).map(entry => {
      const row = statusRowOf(entry, now, timeZone);
      return [row.label, row.status.charAt(0).toLowerCase() + row.status.slice(1)];
    }),
  ];
  const width = Math.max(0, ...rows.map(([label]) => label.length));
  return `${[...rows.map(([label, words]) => `${label.padEnd(width)}  ${words}`), ...asides(reading, now, timeZone)].join('\n')}\n`;
}

export async function runUsageCommand(root, args, { now = Date.now(), run, fetchOpenai, agentDir, env = process.env } = {}) {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0])) return `${USAGE_HELP}\n`;
  const flags = new Set(args);
  if (flags.size !== args.length || args.some(flag => !['--json', '--widget', '--fresh'].includes(flag)) || flags.has('--json') && flags.has('--widget')) throw Error(USAGE_HELP);
  const fresh = flags.has('--fresh') || env?.HOBKIN_WIDGET_REFRESH === '1';
  const reading = await readPlans(root, { now, run, fetchOpenai, fresh, agentDir });
  if (flags.has('--json')) return `${JSON.stringify(reading, null, 2)}\n`;
  return flags.has('--widget') ? `${JSON.stringify(planGauges(reading, now))}\n` : formatPlans(reading, now);
}
