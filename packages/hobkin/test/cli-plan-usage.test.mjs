import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { main } from '../src/cli/main.mjs';
import {
  antigravityPlans, claudePlan, fetchOpenaiUsage, googleAiUltraStatus, hasGoogleAiUltraAuth, isStalePlan, lastPlans,
  openaiPlan, openaiUsageReading, formatPlans, planGauges, readPlans, runUsageCommand,
} from '../src/cli/plan-usage.mjs';
import { readGoogleAiUltra, readSubscription, recordGoogleAiUltra } from '../src/cli/work/usage.mjs';
import { bodyOf } from '../src/cli/widget-shapes.mjs';

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.parse('2026-06-01T12:00:00Z');
const iso = at => new Date(at).toISOString();

const claudeOutput = limits => [
  { type: 'system', subtype: 'init' },
  { type: 'assistant', message: { content: [] }, usage_report: { rate_limits: limits === null ? null : { limits } } },
  { type: 'result', subtype: 'success' },
].map(line => JSON.stringify(line)).join('\n');
const claudeLimits = [
  { kind: 'session', group: 'session', percent: 7, resets_at: iso(now + 4 * HOUR), scope: null },
  { kind: 'weekly_all', group: 'weekly', percent: 8, resets_at: iso(now + 2 * DAY), scope: null },
  { kind: 'weekly_scoped', group: 'weekly', percent: 0, resets_at: iso(now + 2 * DAY), scope: { model: { display_name: 'Fable' } } },
];
const bucket = (window, remaining, resetAt) => ({ id: window, window, remaining_fraction: remaining, ...(resetAt ? { reset_time: iso(resetAt) } : {}) });
const agyOutput = JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
  { name: 'Gemini Models', buckets: [bucket('weekly', 0.0064, now + HOUR), bucket('5h', 1, now + 5 * HOUR)] },
  { name: 'Claude and GPT models', buckets: [bucket('weekly', 1), bucket('5h', 1)] },
] } } });
const openaiReading = { at: iso(now - 8 * MINUTE), primary: { usedPercent: 35, windowMinutes: 10080, resetAt: now + 4 * DAY } };
const freshOpenaiReading = { at: iso(now - MINUTE), primary: { usedPercent: 35, windowMinutes: 10080, resetAt: now + 4 * DAY } };
const saveCodexAuth = (root, entry = {}) => writeFileSync(join(root, 'pi-agent', 'auth.json'), JSON.stringify({
  'openai-codex': { type: 'oauth', access: 'stub-access-token', refresh: 'stub-refresh-token', expires: now + HOUR, accountId: 'acct-stub', ...entry },
}));

function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-plans-')));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'pi-agent');
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, 'work'));
  mkdirSync(join(root, 'pi-agent'));
  return root;
}
const saveUltraAuth = (root, entry = { type: 'oauth', access: 'stub' }) => writeFileSync(join(root, 'pi-agent', 'auth.json'), JSON.stringify({ 'google-ai-ultra': entry }));
const saveOpenai = root => writeFileSync(join(root, 'work', 'subscription.json'), JSON.stringify(openaiReading));
const windowsOf = plan => plan.windows.map(({ id, leftPercent }) => [id, leftPercent]);

test('Claude says what is left of its five hours and its week, and names a week that covers one model', () => {
  const plan = claudePlan(claudeOutput(claudeLimits), now);
  assert.deepEqual(windowsOf(plan), [['5h', 93], ['7d', 92], ['7d:Fable', 100]]);
  assert.equal(plan.windows[1].resetAt, now + 2 * DAY);
  assert.equal(plan.problem, null);
});

test('an answer with no limits is a problem said in words, never a full plan', () => {
  for (const output of [null, '', 'not json', claudeOutput(null), claudeOutput([])]) {
    const plan = claudePlan(output, now);
    assert.deepEqual(plan.windows, []);
    assert.match(plan.problem, /Claude/);
  }
  for (const output of [null, '{', JSON.stringify({ status: 'ERROR' })]) {
    const [gemini] = antigravityPlans(output, now);
    assert.deepEqual(gemini.windows, []);
    assert.match(gemini.problem, /Antigravity/);
  }
});

test('Antigravity keeps Gemini apart from its other models, five hours first, and never rounds a sliver up', () => {
  const [gemini, others] = antigravityPlans(agyOutput, now);
  assert.deepEqual([gemini.id, others.id], ['gemini', 'antigravity-other']);
  assert.deepEqual(windowsOf(gemini), [['5h', 100], ['7d', 0]]);
  assert.deepEqual(windowsOf(others), [['5h', 100], ['7d', 100]]);
  assert.equal(others.windows[0].resetAt, null);
});

test('OpenAI, through Pi, comes from the last reply a job saw, with its age, and only the windows its plan reports', () => {
  const plan = openaiPlan(openaiReading, now);
  assert.deepEqual(windowsOf(plan), [['7d', 65]]);
  assert.equal(plan.at, openaiReading.at);
  assert.match(openaiPlan(null, now).problem, /OpenAI/);
  assert.match(openaiPlan({ ...openaiReading, primary: { ...openaiReading.primary, resetAt: now - 1 } }, now).problem, /OpenAI/);
});

test('plans are read once for two minutes, side by side, and again when asked fresh', async t => {
  const root = home(t);
  saveOpenai(root);
  const calls = [];
  const run = async file => { calls.push(file); return file === 'claude' ? claudeOutput(claudeLimits) : agyOutput; };

  const first = await readPlans(root, { now, run });
  assert.deepEqual(first.plans.map(plan => plan.id), ['claude', 'openai', 'gemini', 'antigravity-other']);
  await readPlans(root, { now: now + MINUTE, run });
  assert.deepEqual(calls.toSorted(), ['agy', 'claude']);
  await readPlans(root, { now: now + 3 * MINUTE, run });
  await readPlans(root, { now: now + 3 * MINUTE, run, fresh: true });
  assert.equal(calls.length, 6);
});

test('a source that fails keeps its last numbers with their time, until their window resets', async t => {
  const root = home(t);
  await readPlans(root, { now, run: async file => (file === 'claude' ? claudeOutput(claudeLimits) : agyOutput) });

  const later = await readPlans(root, { now: now + 10 * MINUTE, run: async () => null });
  const claude = later.plans.find(plan => plan.id === 'claude');
  assert.deepEqual(windowsOf(claude), [['5h', 93], ['7d', 92], ['7d:Fable', 100]]);
  assert.equal(claude.at, iso(now));
  assert.match(claude.problem, /Claude/);

  const muchLater = await readPlans(root, { now: now + 5 * HOUR, run: async () => null });
  assert.deepEqual(windowsOf(muchLater.plans.find(plan => plan.id === 'claude')), [['7d', 92], ['7d:Fable', 100]]);
});

test('Home gets one line a subscription, its five hours beside its week', async t => {
  const root = home(t);
  writeFileSync(join(root, 'work', 'subscription.json'), JSON.stringify(freshOpenaiReading));
  const reading = await readPlans(root, { now, run: async file => (file === 'claude' ? claudeOutput(claudeLimits) : agyOutput) });
  const view = planGauges(reading, now, 'UTC');

  assert.deepEqual(bodyOf(JSON.stringify(view)).rows.length, 4, 'the widget draws what the command prints');
  assert.deepEqual(view.columns, [{ label: '5 hours', text: 'left', note: 'resets' }, { label: '7 days', text: 'left', note: 'resets' }]);
  const [claude, openai, gemini] = view.rows;
  assert.deepEqual(claude, { label: 'Claude', cells: [{ value: 93, text: '93%', note: 'in 4h', tone: 'ok' }, { value: 92, text: '92%', note: 'Wed 12:00', tone: 'ok' }] });
  assert.deepEqual(openai, { label: 'OpenAI', cells: [null, { value: 65, text: '65%', note: 'Fri 12:00', tone: 'ok' }] });
  assert.deepEqual(gemini.cells[1], { value: 0, text: '<1%', note: 'in 1h', tone: 'bad' });
  assert.equal(view.note, undefined, 'the bars need no words under them');
  assert.equal(view.freshness, undefined, 'all providers fresh means no partial or stale freshness tag');

  const tight = planGauges({ plans: [claudePlan(claudeOutput([claudeLimits[1], { ...claudeLimits[2], percent: 85 }]), now), claudePlan(null, now)] }, now, 'UTC');
  assert.deepEqual(tight.columns.map(({ label }) => label), ['7 days'], 'a window no subscription has takes no room');
  assert.equal(tight.freshness, 'partial');
  assert.match(tight.note, /^Claude Code did not say what is left\./, 'only a plan with no line gets words');

  const blind = planGauges({ plans: [claudePlan(null, now)] }, now, 'UTC');
  assert.equal(blind.view, 'text');
  assert.equal(blind.freshness, 'unavailable');
  assert.match(formatPlans({ plans: [claudePlan(null, now)] }, now, 'UTC'), /Claude/);
  assert.match(formatPlans(reading, now, 'UTC'), /^Claude · 5 hours +93% left · resets in 4h\n/);
});

test('a bar on Home is green from half left, orange under it and red under a fifth', () => {
  const toneAt = percent => planGauges({ plans: [claudePlan(claudeOutput([{ ...claudeLimits[1], percent: 100 - percent }]), now)] }, now, 'UTC').rows[0].cells[0].tone;
  assert.deepEqual([100, 50, 49, 20, 19, 0].map(toneAt), ['ok', 'ok', 'warn', 'warn', 'bad', 'bad']);
});

test('Home names both Antigravity pools, each with its own numbers, whatever the tiers use', async t => {
  const root = home(t);
  initialize(root, { cwd: root });
  const at = Date.now();
  const keep = groups => writeFileSync(join(root, 'work', 'plan-usage.json'), JSON.stringify({ at: iso(at), plans: [claudePlan(claudeOutput([{ kind: 'session', percent: 7 }]), at), ...antigravityPlans(JSON.stringify({ status: 'SUCCESS', command: { data: { groups } } }), at)] }));
  const widget = async () => JSON.parse(await runUsageCommand(root, ['--widget']));
  const gemini = { name: 'Gemini Models', buckets: [bucket('5h', 0.54, at + HOUR), bucket('weekly', 0.6)] };
  keep([gemini, { name: 'Claude and GPT models', buckets: [bucket('5h', 1), bucket('weekly', 0.98)] }]);
  const values = ({ label, cells }) => [label, ...cells.map(cell => cell?.value ?? null)];
  assert.deepEqual((await widget()).rows.map(values), [['Claude', 93, null], ['Antigravity Gemini', 54, 60], ['Antigravity others', 100, 98]]);
  assert.match(await runUsageCommand(root, []), /^Antigravity Gemini · 5 hours +54% left/m);
  assert.deepEqual(JSON.parse(await runUsageCommand(root, ['--json'])).plans.map(({ id, name }) => [id, name]).slice(-2),
    [['gemini', 'Gemini'], ['antigravity-other', 'Antigravity others']], 'programs that choose a model read the same names as before');

  keep([gemini]);
  const alone = await widget();
  assert.deepEqual(alone.rows.map(({ label }) => label), ['Claude', 'Antigravity Gemini'], 'a pool with no numbers gets no made-up bar');
  assert.match(alone.note, /Antigravity gave no limits for its other models\./);
});

test('Antigravity that cannot be read is said once, not once a pool', () => {
  const blind = planGauges({ plans: antigravityPlans(null, now) }, now, 'UTC');
  assert.equal(blind.text.match(/Antigravity did not say/g).length, 1);
  assert.equal(formatPlans({ plans: antigravityPlans(null, now) }, now, 'UTC').match(/Antigravity did not say/g).length, 1);
});

test('hobkin usage refuses a flag it does not know and explains itself', async t => {
  const root = home(t);
  let text = '';
  const output = { write: chunk => { text += chunk; } };
  assert.equal(await main(['usage', '--help', '--home', root], output), 0);
  assert.match(text, /Usage: hobkin usage/);
  await assert.rejects(main(['usage', '--nope', '--home', root], output), /Usage: hobkin usage/);
});

test('Gemini in Pi shows a muted status row when Google AI Ultra is signed in, flips red when its monthly limit is reached, and clears on recovery', async t => {
  const root = home(t);
  saveOpenai(root);
  const run = async file => (file === 'claude' ? claudeOutput(claudeLimits) : agyOutput);
  assert.equal(hasGoogleAiUltraAuth(), false);
  assert.equal(googleAiUltraStatus({ signedIn: false, state: null }, now), null);

  // Non-OAuth entry (e.g. paid API key only) does not produce a Gemini in Pi subscription row.
  writeFileSync(join(root, 'pi-agent', 'auth.json'), JSON.stringify({ google: { type: 'api_key', key: 'stub' } }));
  assert.equal(hasGoogleAiUltraAuth(), false);

  saveUltraAuth(root);
  assert.equal(hasGoogleAiUltraAuth(), true);

  const okReading = await readPlans(root, { now, run, fresh: true });
  assert.deepEqual(okReading.plans.map(plan => plan.id), ['claude', 'openai', 'gemini', 'antigravity-other']);
  assert.equal(okReading.unmetered.length, 1);
  assert.equal(okReading.unmetered[0].state, 'ok');

  const okWidget = planGauges(okReading, now, 'UTC');
  assert.deepEqual(bodyOf(JSON.stringify(okWidget)).rows.at(-1), {
    label: 'Gemini in Pi',
    status: 'Limit not reached, status unknown',
    tone: 'quiet',
  });
  assert.match(formatPlans(okReading, now, 'UTC'), /^Gemini in Pi +limit not reached, status unknown$/m);

  // Reaching the monthly third-party allowance flips the row red with its reset date.
  const resetAt = now + 14 * DAY;
  recordGoogleAiUltra(root, {
    harness: 'pi',
    model: 'google-ai-ultra/gemini-4-neon',
    status: 'failed',
    result: { handoff: { target: 'antigravity', reason: 'google-ai-ultra-allowance' }, quota: { resetAt } },
  }, now);
  assert.deepEqual(readGoogleAiUltra(root), { at: iso(now), limited: true, resetAt });

  const limitedReading = await readPlans(root, { now, run });
  const limitedWidget = planGauges(limitedReading, now, 'UTC');
  assert.deepEqual(bodyOf(JSON.stringify(limitedWidget)).rows.at(-1), {
    label: 'Gemini in Pi',
    status: 'Monthly limit reached · resets Jun 15',
    tone: 'bad',
  });
  assert.match(formatPlans(limitedReading, now, 'UTC'), /^Gemini in Pi +monthly limit reached · resets Jun 15$/m);

  // Once the reset time passes, the limit state expires automatically back to unknown/not reached.
  const afterReset = await readPlans(root, { now: resetAt + MINUTE, run });
  assert.equal(planGauges(afterReset, resetAt + MINUTE, 'UTC').rows.at(-1).tone, 'quiet');

  // A subsequent successful Google AI Ultra run clears the recorded limit immediately.
  recordGoogleAiUltra(root, { harness: 'pi', model: 'google-ai-ultra/gemini-4-neon', status: 'completed' }, now + HOUR);
  assert.equal(readGoogleAiUltra(root).limited, false);
  const recovered = await readPlans(root, { now: now + HOUR, run });
  assert.deepEqual(planGauges(recovered, now + HOUR, 'UTC').rows.at(-1), {
    label: 'Gemini in Pi',
    status: 'Limit not reached, status unknown',
    tone: 'quiet',
  });

  // When no metered subscription has bars, Gemini in Pi still renders cleanly as text.
  const ultraOnly = planGauges({ plans: [claudePlan(null, now)], unmetered: okReading.unmetered }, now, 'UTC');
  assert.equal(ultraOnly.view, 'text');
  assert.match(ultraOnly.text, /^Gemini in Pi: Limit not reached, status unknown\nClaude Code/);
});

test('OpenAI refresh reads live Codex usage windows, distinguishes 5h and 7d, never assumes 100%, and updates subscription.json monotonically', async t => {
  const root = home(t);
  saveCodexAuth(root);
  // Stale 10%-left reading from an hour earlier with a future resetAt (the exact regression scenario).
  writeFileSync(join(root, 'work', 'subscription.json'), JSON.stringify({
    at: iso(now - HOUR),
    primary: { usedPercent: 90, windowMinutes: 10080, resetAt: now + DAY },
  }));

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    return new Response(JSON.stringify({
      email: 'private@example.com',
      plan_type: 'pro',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 1, limit_window_seconds: 604800, reset_at: Math.floor((now + 7 * DAY) / 1000) },
        secondary_window: null,
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const live = await fetchOpenaiUsage({ now, fetchImpl });
  assert.equal(live.status, 'ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://chatgpt.com/backend-api/wham/usage');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].headers['chatgpt-account-id'], 'acct-stub');
  assert.equal(calls[0].headers.originator, 'pi');

  const refreshed = await readPlans(root, {
    now,
    fresh: true,
    run: async file => (file === 'claude' ? claudeOutput(claudeLimits) : agyOutput),
    fetchOpenai: () => fetchOpenaiUsage({ now, fetchImpl }),
  });
  const openai = refreshed.plans.find(plan => plan.id === 'openai');
  assert.deepEqual(windowsOf(openai), [['7d', 99]], '7d-only Pro plan never invents a 5h window');
  assert.equal(openai.at, iso(now));
  assert.equal(openai.problem, null);
  assert.equal(isStalePlan(openai, now), false);
  assert.equal(readSubscription(root).primary.usedPercent, 1, 'subscription.json is updated with the fresh reading');
  assert.equal(JSON.stringify(refreshed).includes('stub-access-token'), false, 'tokens are never disclosed');
  assert.equal(JSON.stringify(refreshed).includes('private@example.com'), false, 'account emails are never disclosed');

  // Dual 5h + 7d windows are distinguished accurately by limit_window_seconds.
  const dual = openaiUsageReading({
    rate_limit: {
      primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_at: Math.floor((now + 3 * HOUR) / 1000) },
      secondary_window: { used_percent: 60, limit_window_seconds: 604800, reset_at: Math.floor((now + 5 * DAY) / 1000) },
    },
  }, now);
  assert.deepEqual(windowsOf(openaiPlan(dual, now)), [['5h', 75], ['7d', 40]]);

  // Empty rate_limit payload never assumes 100%.
  assert.equal(openaiUsageReading({ rate_limit: { primary_window: null, secondary_window: null } }, now), null);
  const emptyResult = await fetchOpenaiUsage({
    now,
    fetchImpl: async () => new Response(JSON.stringify({ rate_limit: { primary_window: null, secondary_window: null } }), { status: 200 }),
  });
  assert.equal(emptyResult.status, 'error');
  assert.match(emptyResult.problem, /no active|not report/i);
});

test('OpenAI refresh failure keeps stale cached windows with source timestamp and non-null problem, or marks unavailable when expired', async t => {
  const root = home(t);
  const oldAt = iso(now - HOUR);
  writeFileSync(join(root, 'work', 'subscription.json'), JSON.stringify({
    at: oldAt,
    primary: { usedPercent: 90, windowMinutes: 10080, resetAt: now + DAY },
  }));
  const run = async file => (file === 'claude' ? claudeOutput(claudeLimits) : agyOutput);

  const staleReading = await readPlans(root, {
    now,
    fresh: true,
    run,
    fetchOpenai: async () => ({ status: 'error', problem: 'OpenAI did not say what is left. Check your connection or openai-codex sign-in in Pi.' }),
  });
  const openai = staleReading.plans.find(plan => plan.id === 'openai');
  assert.deepEqual(windowsOf(openai), [['7d', 10]]);
  assert.equal(openai.at, oldAt, 'source timestamp stays at the cached reading time');
  assert.match(openai.problem, /OpenAI did not say what is left/);
  assert.equal(isStalePlan(openai, now), true);

  // Dashboard widget marks partial freshness, tags only the stale provider row, and explains it in the note.
  const widget = planGauges(staleReading, now, 'UTC');
  assert.equal(widget.freshness, 'partial');
  assert.equal(widget.rows[0].stale, undefined, 'fresh Claude row has no stale label');
  assert.equal(widget.rows[1].stale, 'as of 11:00', 'stale OpenAI row shows its source clock time');
  assert.match(widget.note, /OpenAI stale \(as of 11:00\)\./);
  assert.match(formatPlans(staleReading, now, 'UTC'), /OpenAI stale \(as of 11:00\): OpenAI did not say what is left/);

  // Cached lastPlans preserves the stale problem until a newer passive Pi capture arrives.
  assert.match(lastPlans(root, now).plans.find(plan => plan.id === 'openai').problem, /OpenAI did not say what is left/);
  writeFileSync(join(root, 'work', 'subscription.json'), JSON.stringify({
    at: iso(now + MINUTE),
    primary: { usedPercent: 2, windowMinutes: 10080, resetAt: now + 7 * DAY },
  }));
  const updatedViaPi = lastPlans(root, now + MINUTE).plans.find(plan => plan.id === 'openai');
  assert.deepEqual(windowsOf(updatedViaPi), [['7d', 98]]);
  assert.equal(updatedViaPi.problem, null);

  // Once expired and refresh fails, OpenAI is unavailable (never assumed 100%).
  const expiredAt = now + 8 * DAY;
  const unavailable = await readPlans(root, {
    now: expiredAt,
    fresh: true,
    run,
    fetchOpenai: async () => ({ status: 'error', problem: 'OpenAI did not accept the saved sign-in. Run /login openai-codex in Pi.' }),
  });
  const unavailableOpenai = unavailable.plans.find(plan => plan.id === 'openai');
  assert.deepEqual(unavailableOpenai.windows, []);
  assert.match(unavailableOpenai.problem, /Run \/login openai-codex in Pi/);
  const unavailableWidget = planGauges(unavailable, expiredAt, 'UTC');
  assert.equal(unavailableWidget.freshness, 'partial');
  assert.equal(unavailableWidget.rows.some(row => row.label === 'OpenAI'), false, 'unavailable provider gets no fake bar');
  assert.match(unavailableWidget.note, /Run \/login openai-codex in Pi/);
});

test('concurrent readPlans calls coalesce across providers and HOBKIN_WIDGET_REFRESH forces a fresh read', async t => {
  const root = home(t);
  let claudeCalls = 0;
  let agyCalls = 0;
  let openaiCalls = 0;
  const gate = Promise.withResolvers();
  const run = async file => {
    if (file === 'claude') claudeCalls += 1;
    else agyCalls += 1;
    await gate.promise;
    return file === 'claude' ? claudeOutput(claudeLimits) : agyOutput;
  };
  const fetchOpenai = async () => {
    openaiCalls += 1;
    await gate.promise;
    return { status: 'ok', reading: { at: iso(now), primary: { usedPercent: 5, windowMinutes: 10080, resetAt: now + 7 * DAY } } };
  };

  const pending = Promise.all([
    readPlans(root, { now, run, fetchOpenai }),
    readPlans(root, { now, run, fetchOpenai, fresh: true }),
    readPlans(root, { now, run, fetchOpenai }),
  ]);
  gate.resolve();
  const [a, b, c] = await pending;
  assert.deepEqual([claudeCalls, agyCalls, openaiCalls], [1, 1, 1], 'three concurrent callers trigger one probe per provider');
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);

  // Within two minutes, a plain widget call uses cache (zero extra probes).
  await runUsageCommand(root, ['--widget'], { now: now + MINUTE, run, fetchOpenai, env: {} });
  assert.deepEqual([claudeCalls, agyCalls, openaiCalls], [1, 1, 1]);

  // Manual widget refresh sets HOBKIN_WIDGET_REFRESH=1 and forces one fresh probe per provider.
  await runUsageCommand(root, ['--widget'], { now: now + MINUTE, run, fetchOpenai, env: { HOBKIN_WIDGET_REFRESH: '1' } });
  assert.deepEqual([claudeCalls, agyCalls, openaiCalls], [2, 2, 2]);
});

test('expired OpenAI OAuth token refreshes through Pi auth handler and never discloses credentials on failure', async t => {
  const root = home(t);
  saveCodexAuth(root, { access: 'expired-secret-token', expires: now - MINUTE });
  let refreshCalls = 0;
  let seenAuthHeader = null;
  const result = await fetchOpenaiUsage({
    now,
    refreshAuth: async () => {
      refreshCalls += 1;
      return { access: 'fresh-secret-token', accountId: 'acct-refreshed' };
    },
    fetchImpl: async (_url, init) => {
      seenAuthHeader = init.headers.Authorization;
      return new Response(JSON.stringify({
        rate_limit: { primary_window: { used_percent: 4, limit_window_seconds: 604800, reset_at: Math.floor((now + 7 * DAY) / 1000) } },
      }), { status: 200 });
    },
  });
  assert.equal(refreshCalls, 1);
  assert.equal(seenAuthHeader, 'Bearer fresh-secret-token');
  assert.equal(result.status, 'ok');
  assert.equal(result.reading.primary.usedPercent, 4);

  const failedRefresh = await fetchOpenaiUsage({
    now,
    refreshAuth: async () => { throw Error('refresh failed with expired-secret-token'); },
    fetchImpl: async () => { throw Error('should not fetch when refresh failed'); },
  });
  assert.equal(failedRefresh.status, 'error');
  assert.equal(failedRefresh.kind, 'auth');
  assert.equal(failedRefresh.problem.includes('expired-secret-token'), false);
  assert.match(failedRefresh.problem, /openai-codex/);
});

test('fresh Mac with unconfigured optional claude/agy CLIs renders a clean neutral state without unavailable/partial errors', async t => {
  const root = home(t);
  const spawned = [];
  const reading = await readPlans(root, {
    now,
    which: () => null,
    run: async file => { spawned.push(file); return null; },
  });
  assert.deepEqual(spawned, [], 'never spawns missing optional CLIs');
  const view = planGauges(reading, now, 'UTC');
  assert.deepEqual(view, { view: 'text', text: 'No subscriptions connected yet.' });
  assert.equal(view.freshness, undefined);
  assert.equal(formatPlans(reading, now, 'UTC'), 'No subscriptions connected yet.\n');

  // When OpenAI is configured and working, missing optional claude/agy produce clean gauges with no partial/error note.
  saveCodexAuth(root);
  const partial = await readPlans(root, {
    now: now + 5 * MINUTE,
    which: () => null,
    run: async file => { spawned.push(file); return null; },
    fetchOpenai: async () => ({
      status: 'ok',
      reading: { at: iso(now + 5 * MINUTE), primary: { usedPercent: 10, windowMinutes: 10080, resetAt: now + 7 * DAY } },
    }),
  });
  assert.deepEqual(spawned, []);
  const gauges = planGauges(partial, now + 5 * MINUTE, 'UTC');
  assert.equal(gauges.view, 'gauges');
  assert.equal(gauges.freshness, undefined);
  assert.equal(gauges.note, undefined);
  assert.deepEqual(gauges.rows.map(row => row.label), ['OpenAI']);
});

test('OpenAI 429/5xx persists exponential backoff honoring Retry-After, and 401/403 pauses until auth.json mtime changes', async t => {
  const root = home(t);
  saveCodexAuth(root);
  const authPath = join(root, 'pi-agent', 'auth.json');

  // 429 with Retry-After: 300s (5 minutes) persists cooldownUntil and skips calls until elapsed.
  let openaiCalls = 0;
  let statusToReturn = 429;
  let retryAfter = '300';
  const fetchImpl = async () => {
    openaiCalls += 1;
    if (statusToReturn === 200) {
      return new Response(JSON.stringify({
        rate_limit: { primary_window: { used_percent: 12, limit_window_seconds: 604800, reset_at: Math.floor((now + 7 * DAY) / 1000) } },
      }), { status: 200 });
    }
    return new Response('rate limited', { status: statusToReturn, headers: retryAfter ? { 'retry-after': retryAfter } : {} });
  };
  const fetchOpenai = ({ agentDir, now: at }) => fetchOpenaiUsage({ agentDir, now: at, fetchImpl });

  await readPlans(root, { now, which: () => null, fetchOpenai, random: () => 0 });
  assert.equal(openaiCalls, 1);
  const savedAfter429 = JSON.parse(readFileSync(join(root, 'work', 'plan-usage.json'), 'utf8'));
  assert.equal(savedAfter429.cooldowns.openai.attempts, 1);
  assert.equal(savedAfter429.cooldowns.openai.cooldownUntil, now + 5 * MINUTE);

  // 3 minutes later (past 2m cache, still inside 5m Retry-After cooldown): must NOT hit OpenAI again.
  await readPlans(root, { now: now + 3 * MINUTE, which: () => null, fetchOpenai, random: () => 0 });
  assert.equal(openaiCalls, 1);

  // 6 minutes later (past Retry-After): retries and gets 503 -> exponential backoff doubles to 4m (attempts=2).
  statusToReturn = 503;
  retryAfter = '';
  await readPlans(root, { now: now + 6 * MINUTE, which: () => null, fetchOpenai, random: () => 0 });
  assert.equal(openaiCalls, 2);
  const savedAfter503 = JSON.parse(readFileSync(join(root, 'work', 'plan-usage.json'), 'utf8'));
  assert.equal(savedAfter503.cooldowns.openai.attempts, 2);
  assert.equal(savedAfter503.cooldowns.openai.cooldownUntil, now + 10 * MINUTE);

  // 9 minutes (still inside 4m exponential backoff): skipped.
  await readPlans(root, { now: now + 9 * MINUTE, which: () => null, fetchOpenai, random: () => 0 });
  assert.equal(openaiCalls, 2);

  // 11 minutes later (past 4m backoff): retries and gets 401 -> pauses on authMtime!
  statusToReturn = 401;
  await readPlans(root, { now: now + 11 * MINUTE, which: () => null, fetchOpenai, random: () => 0 });
  assert.equal(openaiCalls, 3);
  const savedAfter401 = JSON.parse(readFileSync(join(root, 'work', 'plan-usage.json'), 'utf8'));
  assert.equal(savedAfter401.cooldowns.openai.kind, 'auth');
  assert.equal(savedAfter401.cooldowns.openai.cooldownUntil, null);
  assert.equal(typeof savedAfter401.cooldowns.openai.authMtime, 'number');

  // Even hours later while auth.json is unchanged: remains paused (0 extra calls).
  await readPlans(root, { now: now + 2 * HOUR, which: () => null, fetchOpenai, random: () => 0 });
  assert.equal(openaiCalls, 3);

  // Updating auth.json (new login with fresh token & mtime) clears the auth pause immediately and succeeds!
  statusToReturn = 200;
  saveCodexAuth(root, { access: 'relogged-access-token', expires: now + 6 * HOUR });
  const bumped = new Date(Date.now() + 10_000);
  utimesSync(authPath, bumped, bumped);
  const recovered = await readPlans(root, { now: now + 2 * HOUR + 3 * MINUTE, which: () => null, fetchOpenai, random: () => 0 });
  assert.equal(openaiCalls, 4);
  assert.deepEqual(windowsOf(recovered.plans.find(plan => plan.id === 'openai')), [['7d', 88]]);
  const savedAfterOk = JSON.parse(readFileSync(join(root, 'work', 'plan-usage.json'), 'utf8'));
  assert.equal(savedAfterOk.cooldowns, undefined, 'successful refresh clears cooldowns');
});
