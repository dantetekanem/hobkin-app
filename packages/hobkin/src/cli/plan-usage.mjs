import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { atomicJson } from './config.mjs';
import { readKeptJson } from './work/store.mjs';
import { openWindows, readGoogleAiUltra, readSubscription } from './work/usage.mjs';
import { withSample } from './agent-choices/outlook.mjs';

export const USAGE_HELP = `Usage: hobkin usage [--json | --widget] [--fresh]
What is left of each subscription, in its five-hour and seven-day windows: Claude, OpenAI (which Pi signs in to) and Antigravity's two pools, Gemini and its other models. Reading it spends no tokens.
  --json    the same as JSON, for programs that choose a model
  --widget  one line a subscription, as a widget for Home
  --fresh   read again now, instead of answers up to two minutes old`;

const MINUTE_MS = 60000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 31 * DAY_MS;
const KEPT_MS = 2 * MINUTE_MS;
const READ_TIMEOUT_MS = 20000;
const MAX_OUTPUT = 1024 * 1024;
// Under half left is orange and under a fifth is red, as the user reads the widget.
const LOW_PERCENT = 50;
const EMPTY_PERCENT = 20;
const WINDOW_NAMES = { '5h': '5 hours', '7d': '7 days' };

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = value => (Array.isArray(value) ? value.filter(isObject) : []);
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
const parsed = raw => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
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

/** The OpenAI plan Pi signs in to, as the last reply to a job stated it. There is no free way to ask, so `at` can be old. */
export function openaiPlan(reading, now) {
  const windows = openWindows(reading, now).map(({ usedPercent, windowMinutes, resetAt }) => {
    const id = windowMinutes === 300 ? '5h' : windowMinutes === 10080 ? '7d' : `${Math.round((windowMinutes ?? 0) / 60)}h`;
    return windowOf(id, 100 - usedPercent, resetAt);
  });
  return planOf('openai', 'OpenAI', windows, reading?.at ?? null, 'No OpenAI reply in Pi has said what is left since its window reset.');
}

const searchPath = () => [process.env.PATH, join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(delimiter);

const runProgram = (file, args) => new Promise(resolve => {
  const options = { cwd: tmpdir(), timeout: READ_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, encoding: 'utf8', env: { ...process.env, PATH: searchPath() } };
  const child = execFile(file, args, options, (error, stdout) => resolve(error ? null : stdout));
  child.stdin?.end();
});

// The user's own hooks and MCP servers have no part in asking for a number.
const CLAUDE_ARGS = ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'];

const openOf = (plan, now) => plan.windows.filter(window => !window.resetAt || window.resetAt > now);

// A source that fails keeps what it last said, with the time it said it, for the windows that have not reset since.
function orLast(plan, kept, now) {
  const last = plan.problem && list(kept?.plans).find(({ id }) => id === plan.id);
  const windows = last ? openOf(last, now) : [];
  return windows.length ? { ...plan, windows, at: last.at } : plan;
}

const piAuthFile = agentDir => join(agentDir ?? process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent'), 'auth.json');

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
const withOpenai = (root, now, [claude, ...others]) => [claude, openaiPlan(readSubscription(root), now), ...others];

/** What was last read, asking no program: every plan with its windows still open, and how much each had over the last hours. */
export function lastPlans(root, now = Date.now(), { agentDir } = {}) {
  const kept = readKeptJson(fileOf(root), null);
  const plans = kept?.plans?.length ? withOpenai(root, now, kept.plans.map(plan => ({ ...plan, windows: openOf(plan, now) }))) : [];
  const unmetered = unmeteredOf(root, now, agentDir);
  return { at: kept?.at ?? null, plans, ...(unmetered.length ? { unmetered } : {}), samples: list(kept?.samples) };
}

/** Every plan and what is left of it. The programs are asked at most every two minutes. The OpenAI reading Pi keeps is read each time. */
export async function readPlans(root, { now = Date.now(), run = runProgram, fresh = false, agentDir } = {}) {
  const last = lastPlans(root, now, { agentDir });
  const age = now - Date.parse(last.at);
  if (!fresh && age >= 0 && age < KEPT_MS && last.plans.length) {
    return { at: last.at, plans: last.plans, ...(last.unmetered?.length ? { unmetered: last.unmetered } : {}) };
  }
  const [claude, antigravity] = await Promise.all([run('claude', CLAUDE_ARGS), run('agy', ['usage', '--json'])]);
  // Read again: another command may have asked while this one waited.
  const kept = readKeptJson(fileOf(root), null);
  const asked = [claudePlan(claude, now), ...antigravityPlans(antigravity, now)].map(plan => orLast(plan, kept, now));
  const at = new Date(now).toISOString();
  const plans = withOpenai(root, now, asked);
  const unmetered = unmeteredOf(root, now, agentDir);
  atomicJson(fileOf(root), { at, plans: asked, samples: withSample(list(kept?.samples), plans, now) });
  return { at, plans, ...(unmetered.length ? { unmetered } : {}) };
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

// What the numbers do not say by themselves: a plan that could not be read, and one whose numbers are not from now.
// Antigravity's two pools fail together, so the same words are said once.
const asides = ({ plans }, now, timeZone) => [...new Set(plans.flatMap(plan => {
  if (!plan.windows.length) return [plan.problem];
  return now - Date.parse(plan.at) > KEPT_MS ? [`${shownName(plan)} as of ${clock(Date.parse(plan.at), timeZone, now - Date.parse(plan.at) > DAY_MS / 2 ? { weekday: 'short' } : {})}.`] : [];
}))];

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
  const plans = reading.plans.filter(plan => plan.windows.length);
  const columns = Object.keys(WINDOW_NAMES).filter(id => plans.some(plan => plan.windows.some(window => window.id === id)));
  const rows = [
    ...plans.map(plan => ({ label: shownName(plan), cells: columns.map(id => {
      const window = plan.windows.find(window => window.id === id);
      return window ? gaugeOf(window, now, timeZone) : null;
    }) })),
    ...list(reading.unmetered).map(entry => statusRowOf(entry, now, timeZone)),
  ];
  // The bars speak for themselves. Words come only for a plan that has no line, and `hobkin usage` says the rest.
  const note = [...new Set(reading.plans.filter(plan => !plan.windows.length).map(plan => plan.problem))].join(' ');
  if (!columns.length) {
    const lines = [...list(reading.unmetered).map(entry => {
      const row = statusRowOf(entry, now, timeZone);
      return `${row.label}: ${row.status}`;
    }), ...(note ? [note] : [])];
    return { view: 'text', text: lines.join('\n') };
  }
  return { view: 'gauges', columns: columns.map(id => ({ label: WINDOW_NAMES[id], text: 'left', note: 'resets' })), rows, ...(note ? { note } : {}) };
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

export async function runUsageCommand(root, args, { now = Date.now(), run, agentDir } = {}) {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0])) return `${USAGE_HELP}\n`;
  const flags = new Set(args);
  if (flags.size !== args.length || args.some(flag => !['--json', '--widget', '--fresh'].includes(flag)) || flags.has('--json') && flags.has('--widget')) throw Error(USAGE_HELP);
  const reading = await readPlans(root, { now, run, fresh: flags.has('--fresh'), agentDir });
  if (flags.has('--json')) return `${JSON.stringify(reading, null, 2)}\n`;
  return flags.has('--widget') ? `${JSON.stringify(planGauges(reading, now))}\n` : formatPlans(reading, now);
}
