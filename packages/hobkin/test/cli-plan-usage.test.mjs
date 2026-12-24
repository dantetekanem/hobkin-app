import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { main } from '../src/cli/main.mjs';
import { antigravityPlans, claudePlan, googleAiUltraStatus, hasGoogleAiUltraAuth, openaiPlan, formatPlans, planGauges, readPlans, runUsageCommand } from '../src/cli/plan-usage.mjs';
import { readGoogleAiUltra, recordGoogleAiUltra } from '../src/cli/work/usage.mjs';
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
  saveOpenai(root);
  const reading = await readPlans(root, { now, run: async file => (file === 'claude' ? claudeOutput(claudeLimits) : agyOutput) });
  const view = planGauges(reading, now, 'UTC');

  assert.deepEqual(bodyOf(JSON.stringify(view)).rows.length, 4, 'the widget draws what the command prints');
  assert.deepEqual(view.columns, [{ label: '5 hours', text: 'left', note: 'resets' }, { label: '7 days', text: 'left', note: 'resets' }]);
  const [claude, openai, gemini] = view.rows;
  assert.deepEqual(claude, { label: 'Claude', cells: [{ value: 93, text: '93%', note: 'in 4h', tone: 'ok' }, { value: 92, text: '92%', note: 'Wed 12:00', tone: 'ok' }] });
  assert.deepEqual(openai, { label: 'OpenAI', cells: [null, { value: 65, text: '65%', note: 'Fri 12:00', tone: 'ok' }] });
  assert.deepEqual(gemini.cells[1], { value: 0, text: '<1%', note: 'in 1h', tone: 'bad' });
  assert.equal(view.note, undefined, 'the bars need no words under them');

  const tight = planGauges({ plans: [claudePlan(claudeOutput([claudeLimits[1], { ...claudeLimits[2], percent: 85 }]), now), claudePlan(null, now)] }, now, 'UTC');
  assert.deepEqual(tight.columns.map(({ label }) => label), ['7 days'], 'a window no subscription has takes no room');
  assert.match(tight.note, /^Claude Code did not say what is left\./, 'only a plan with no line gets words');

  const blind = planGauges({ plans: [claudePlan(null, now)] }, now, 'UTC');
  assert.equal(blind.view, 'text');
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
