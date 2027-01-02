import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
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
const BACKOFF_BASE_MS = 2 * MINUTE_MS;
const BACKOFF_MAX_MS = 60 * MINUTE_MS;
const MAX_RETRY_AFTER_MS = DAY_MS;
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
const CLAUDE_UNAVAILABLE = 'Claude Code did not say what is left. Check that claude is installed and signed in.';
const NO_SUBSCRIPTIONS_TEXT = 'No subscriptions connected yet.';
const UNAUTH_PATTERN = /not logged in|not signed in|please log in|please sign in|run .*login|auth login|unauthenticated|authentication required|no credentials/i;
const TRANSIENT_PATTERN = /\b429\b|rate.?limit|too many requests|\b50[0234]\b|temporarily unavailable|timed? out/i;
const OPENAI_AUTH_PROBLEM_PATTERN = /did not accept|expired and could not be refreshed|\/login openai-codex/i;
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
const unconfiguredPlan = (id, name) => ({ id, name, at: null, windows: [], problem: null, unconfigured: true });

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
  return planOf('claude', 'Claude', windows, new Date(now).toISOString(), CLAUDE_UNAVAILABLE);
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

const searchPath = (env = process.env) => [
  env?.PATH,
  join(env?.HOME || homedir(), '.local', 'bin'),
  join(env?.HOME || homedir(), '.claude', 'local'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
].filter(Boolean).join(delimiter);

/** Finds an optional usage CLI (`claude` or `agy`) without spawning it when missing. */
export function findUsageBinary(file, env = process.env) {
  return Bun.which(file, { PATH: searchPath(env) });
}

function parseRetryAfterMs(headerValue, now) {
  const raw = text(headerValue);
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const ms = Math.round(Number(raw) * SECOND_MS);
    return Number.isFinite(ms) ? Math.max(0, Math.min(MAX_RETRY_AFTER_MS, ms)) : null;
  }
  const dateMs = Date.parse(raw);
  if (!Number.isFinite(dateMs)) return null;
  return Math.max(0, Math.min(MAX_RETRY_AFTER_MS, dateMs - now));
}

function backoffDelayMs(attempts, { retryAfterMs = null, random = Math.random } = {}) {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
  const jitter = Math.max(0, Math.min(1, Number(random()) || 0));
  const jittered = Math.min(BACKOFF_MAX_MS, Math.round(base * (1 + 0.25 * jitter)));
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(jittered, Math.round(retryAfterMs)));
  }
  return jittered;
}

const runProgram = (file, args, { which = findUsageBinary, env = process.env } = {}) => new Promise(resolve => {
  const bin = which(file, env);
  if (!bin) {
    resolve({ status: 'unconfigured', stdout: null, stderr: '' });
    return;
  }
  const options = { cwd: tmpdir(), timeout: READ_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, encoding: 'utf8', env: { ...env, PATH: searchPath(env) } };
  const child = execFile(bin, args, options, (error, stdout, stderr) => {
    const out = String(stdout ?? '');
    const err = String(stderr ?? '');
    if (!error) {
      resolve({ status: 'ok', stdout: out, stderr: err });
      return;
    }
    if (error.code === 'ENOENT') {
      resolve({ status: 'unconfigured', stdout: null, stderr: '' });
      return;
    }
    const combined = `${out}\n${err}\n${error.message ?? ''}`;
    if (UNAUTH_PATTERN.test(combined)) {
      resolve({ status: 'unauth', stdout: out, stderr: err });
      return;
    }
    if (TRANSIENT_PATTERN.test(combined)) {
      resolve({ status: 'backoff', stdout: null, stderr: err });
      return;
    }
    resolve({ status: 'error', stdout: null, stderr: err });
  });
  child.stdin?.end();
});

function normalizeRunResult(raw) {
  if (typeof raw === 'string') return { status: 'ok', stdout: raw, retryAfterMs: null };
  if (raw === null || raw === undefined) return { status: 'error', stdout: null, retryAfterMs: null };
  if (isObject(raw)) {
    return {
      status: text(raw.status) ?? (typeof raw.stdout === 'string' ? 'ok' : 'error'),
      stdout: typeof raw.stdout === 'string' ? raw.stdout : null,
      retryAfterMs: Number.isFinite(raw.retryAfterMs) ? raw.retryAfterMs : null,
    };
  }
  return { status: 'error', stdout: null, retryAfterMs: null };
}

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

function readAuthMtime(agentDir) {
  try {
    return statSync(piAuthFile(agentDir)).mtimeMs;
  } catch {
    return null;
  }
}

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
      if (!refreshed?.access) return { status: 'error', kind: 'auth', problem: OPENAI_AUTH_EXPIRED };
      access = refreshed.access;
      accountId = refreshed.accountId ?? accountId;
    } catch {
      return { status: 'error', kind: 'auth', problem: OPENAI_AUTH_EXPIRED };
    }
  }
  try {
    const response = await fetchImpl(OPENAI_USAGE_URL, {
      method: 'GET',
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${access}`,
        ...(accountId ? { 'chatgpt-account-id': accountId } : {}),
        originator: 'pi',
        accept: 'application/json',
      },
      signal,
    });
    if (response.status === 401 || response.status === 403) {
      return { status: 'error', kind: 'auth', statusCode: response.status, problem: OPENAI_AUTH_REJECTED };
    }
    if (response.status === 429 || response.status >= 500) {
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'), now);
      return {
        status: 'error',
        kind: 'backoff',
        statusCode: response.status,
        ...(retryAfterMs !== null ? { retryAfterMs } : {}),
        problem: OPENAI_UNAVAILABLE,
      };
    }
    if (!response.ok) return { status: 'error', kind: 'backoff', statusCode: response.status, problem: OPENAI_UNAVAILABLE };
    const reading = openaiUsageReading(await response.json(), now);
    if (!reading) return { status: 'error', problem: OPENAI_NO_WINDOWS };
    return { status: 'ok', reading };
  } catch {
    return { status: 'error', kind: 'backoff', problem: OPENAI_UNAVAILABLE };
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
  if (plan.unconfigured === true && !windows.length) {
    return { ...plan, windows: [], problem: null, unconfigured: true };
  }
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

function mergeOpenaiPlans(root, now, keptPlans, agentDir) {
  const normalized = keptPlans.map(plan => normalizeKeptPlan(plan, now));
  const sub = readSubscription(root);
  const subPlan = openaiPlan(sub, now);
  const index = normalized.findIndex(({ id }) => id === 'openai');
  if (index < 0) {
    const entry = subPlan.windows.length || readStoredOpenaiCodexAuth(agentDir)
      ? subPlan
      : unconfiguredPlan('openai', 'OpenAI');
    const [claude, ...others] = normalized;
    return claude ? [claude, entry, ...others] : [entry];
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
  const plans = kept?.plans?.length ? mergeOpenaiPlans(root, now, kept.plans, agentDir) : [];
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
  if (openaiResult?.status === 'unconfigured' && !subPlan.windows.length && !sub) {
    return unconfiguredPlan('openai', 'OpenAI');
  }
  return subPlan;
}

function activeCooldown(entry, now, currentAuthMtime) {
  if (!isObject(entry)) return null;
  if (entry.kind === 'auth') {
    const savedMtime = entry.authMtime ?? null;
    return savedMtime === currentAuthMtime ? entry : null;
  }
  if (Number.isFinite(entry.cooldownUntil) && now < entry.cooldownUntil) return entry;
  return null;
}

async function probeCli(file, args, { run, which, cooldown }) {
  if (cooldown) return { skipped: true, cooldown };
  if (run === runProgram) return runProgram(file, args, { which });
  if (which && !which(file)) return { status: 'unconfigured', stdout: null, retryAfterMs: null };
  return normalizeRunResult(await run(file, args));
}

async function refreshPlansNow(root, { now, run, fetchOpenai, agentDir, which, random }) {
  const initialKept = readKeptJson(fileOf(root), null);
  const prevCooldowns = isObject(initialKept?.cooldowns) ? initialKept.cooldowns : {};
  const currentAuthMtime = readAuthMtime(agentDir);

  const claudeCooldown = activeCooldown(prevCooldowns.claude, now, currentAuthMtime);
  const agyCooldown = activeCooldown(prevCooldowns.agy, now, currentAuthMtime);
  const openaiCooldown = activeCooldown(prevCooldowns.openai, now, currentAuthMtime);

  const [claudeProbe, agyProbe, openaiProbe] = await Promise.all([
    probeCli('claude', CLAUDE_ARGS, { run, which, cooldown: claudeCooldown }),
    probeCli('agy', ['usage', '--json'], { run, which, cooldown: agyCooldown }),
    openaiCooldown
      ? Promise.resolve({ skipped: true, cooldown: openaiCooldown })
      : Promise.resolve().then(() => fetchOpenai({ agentDir, now })).catch(() => ({ status: 'error', kind: 'backoff', problem: OPENAI_UNAVAILABLE })),
  ]);

  // Read again: another command or Pi turn may have written while this one waited.
  const kept = readKeptJson(fileOf(root), null);
  const sub = readSubscription(root);
  const nextCooldowns = {};

  const hadPriorClaude = Boolean(list(kept?.plans).find(({ id }) => id === 'claude')?.at);
  let askedClaude;
  if (claudeProbe.skipped) {
    nextCooldowns.claude = claudeProbe.cooldown;
    askedClaude = orLast(planOf('claude', 'Claude', [], new Date(now).toISOString(), claudeProbe.cooldown.problem ?? CLAUDE_UNAVAILABLE), kept, now);
  } else if (claudeProbe.status === 'unconfigured' || (claudeProbe.status === 'unauth' && !hadPriorClaude)) {
    askedClaude = unconfiguredPlan('claude', 'Claude');
  } else {
    const parsedClaude = claudePlan(claudeProbe.stdout, now);
    if (!parsedClaude.windows.length && !hadPriorClaude && UNAUTH_PATTERN.test(claudeProbe.stdout ?? '')) {
      askedClaude = unconfiguredPlan('claude', 'Claude');
    } else {
      askedClaude = orLast(parsedClaude, kept, now);
      if (parsedClaude.problem) {
        const attempts = (prevCooldowns.claude?.attempts ?? 0) + 1;
        nextCooldowns.claude = {
          kind: 'backoff',
          attempts,
          cooldownUntil: now + backoffDelayMs(attempts, { retryAfterMs: claudeProbe.retryAfterMs, random }),
          problem: parsedClaude.problem,
        };
      }
    }
  }

  const hadPriorAgy = list(kept?.plans).some(({ id, at }) => (id === 'gemini' || id === 'antigravity-other') && Boolean(at));
  let askedAntigravity;
  if (agyProbe.skipped) {
    nextCooldowns.agy = agyProbe.cooldown;
    askedAntigravity = antigravityPlans(null, now).map(plan => orLast(plan, kept, now));
  } else if (agyProbe.status === 'unconfigured' || (agyProbe.status === 'unauth' && !hadPriorAgy)) {
    askedAntigravity = [unconfiguredPlan('gemini', 'Gemini'), unconfiguredPlan('antigravity-other', 'Antigravity others')];
  } else {
    const parsedAgy = antigravityPlans(agyProbe.stdout, now);
    if (parsedAgy.every(plan => !plan.windows.length) && !hadPriorAgy && UNAUTH_PATTERN.test(agyProbe.stdout ?? '')) {
      askedAntigravity = [unconfiguredPlan('gemini', 'Gemini'), unconfiguredPlan('antigravity-other', 'Antigravity others')];
    } else {
      askedAntigravity = parsedAgy.map(plan => orLast(plan, kept, now));
      if (parsedAgy.every(plan => Boolean(plan.problem))) {
        const attempts = (prevCooldowns.agy?.attempts ?? 0) + 1;
        nextCooldowns.agy = {
          kind: 'backoff',
          attempts,
          cooldownUntil: now + backoffDelayMs(attempts, { retryAfterMs: agyProbe.retryAfterMs, random }),
          problem: parsedAgy[0].problem,
        };
      }
    }
  }

  let askedOpenai;
  if (openaiProbe.skipped) {
    nextCooldowns.openai = openaiProbe.cooldown;
    askedOpenai = resolveOpenaiPlan(root, { status: 'error', problem: openaiProbe.cooldown.problem ?? OPENAI_UNAVAILABLE }, kept, sub, now);
  } else {
    askedOpenai = resolveOpenaiPlan(root, openaiProbe, kept, sub, now);
    if (openaiProbe?.status === 'error') {
      const problem = text(openaiProbe.problem) ?? OPENAI_UNAVAILABLE;
      const isAuth = openaiProbe.kind === 'auth' || OPENAI_AUTH_PROBLEM_PATTERN.test(problem);
      const attempts = (prevCooldowns.openai?.attempts ?? 0) + 1;
      if (isAuth) {
        nextCooldowns.openai = {
          kind: 'auth',
          attempts,
          cooldownUntil: null,
          authMtime: currentAuthMtime,
          problem,
        };
      } else {
        nextCooldowns.openai = {
          kind: 'backoff',
          attempts,
          cooldownUntil: now + backoffDelayMs(attempts, { retryAfterMs: openaiProbe.retryAfterMs ?? null, random }),
          authMtime: currentAuthMtime,
          problem,
        };
      }
    }
  }

  const at = new Date(now).toISOString();
  const plans = [askedClaude, askedOpenai, ...askedAntigravity];
  const unmetered = unmeteredOf(root, now, agentDir);
  atomicJson(fileOf(root), {
    at,
    plans,
    samples: withSample(list(kept?.samples), plans, now),
    ...(Object.keys(nextCooldowns).length ? { cooldowns: nextCooldowns } : {}),
  });
  return { at, plans, ...(unmetered.length ? { unmetered } : {}) };
}

/**
 * Every plan and what is left of it. External providers are asked at most every two minutes unless `fresh` is set,
 * and concurrent calls for the same home coalesce into a single refresh.
 */
export async function readPlans(root, { now = Date.now(), run = runProgram, fetchOpenai = fetchOpenaiUsage, fresh = false, agentDir, which, random = Math.random } = {}) {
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
  const pending = refreshPlansNow(root, { now, run, fetchOpenai, agentDir, which, random }).finally(() => {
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

// What the numbers do not say by themselves: a configured plan that could not be read, and one whose numbers are stale or failed to refresh.
// Unconfigured optional providers are omitted so a fresh Mac stays quiet. Antigravity's two pools fail together, so the same words are said once.
function asides({ plans }, now, timeZone, { concise = false } = {}) {
  const items = list(plans).filter(plan => !plan.unconfigured || plan.windows.length);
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
  const configured = metered.filter(plan => !plan.unconfigured || plan.windows.length);
  const plans = configured.filter(plan => plan.windows.length);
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
  const hasUnavailable = configured.some(plan => !plan.windows.length);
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
    if (!lines.length) return { view: 'text', text: NO_SUBSCRIPTIONS_TEXT };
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
  const notes = asides(reading, now, timeZone);
  if (!rows.length && !notes.length) return `${NO_SUBSCRIPTIONS_TEXT}\n`;
  const width = Math.max(0, ...rows.map(([label]) => label.length));
  return `${[...rows.map(([label, words]) => `${label.padEnd(width)}  ${words}`), ...notes].join('\n')}\n`;
}

export async function runUsageCommand(root, args, { now = Date.now(), run, fetchOpenai, agentDir, env = process.env, which, random } = {}) {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0])) return `${USAGE_HELP}\n`;
  const flags = new Set(args);
  if (flags.size !== args.length || args.some(flag => !['--json', '--widget', '--fresh'].includes(flag)) || flags.has('--json') && flags.has('--widget')) throw Error(USAGE_HELP);
  const fresh = flags.has('--fresh') || env?.HOBKIN_WIDGET_REFRESH === '1';
  const reading = await readPlans(root, { now, run, fetchOpenai, fresh, agentDir, which, random });
  if (flags.has('--json')) return `${JSON.stringify(reading, null, 2)}\n`;
  return flags.has('--widget') ? `${JSON.stringify(planGauges(reading, now))}\n` : formatPlans(reading, now);
}
