import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { AgentChoices, choicesFolder, tierModelsNow } from '../src/cli/agent-choices/index.mjs';
import { withSample } from '../src/cli/agent-choices/outlook.mjs';
import { lockHome } from '../src/cli/home-lock.mjs';
import { teamsSettingsFile } from '../src/cli/teams-tiers.mjs';

const HOUR = 3600000;
const NOW = Date.parse('2026-12-22T17:00:00Z');
const iso = at => new Date(at).toISOString();
const claudeArgs = (...args) => ({ kind: 'claude', args });

function fixture(t, { teams, plans } = {}) {
  const place = () => {
    const folder = mkdtempSync(join(tmpdir(), 'hobkin-choices-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    return folder;
  };
  const root = place();
  const home = place();
  initialize(root, { cwd: root });
  atomicJson(join(root, 'config.json'), {
    ...loadConfig(root),
    main: { cwd: root, model: 'openai-codex/gpt-6.3-astra', effort: 'medium' },
    background: { harness: 'pi', model: 'openai-codex/gpt-6-luna', effort: 'low' },
  });
  atomicJson(teamsSettingsFile(home), teams ?? {
    tiers: { high: [{ harness: 'opus' }, { harness: 'neon' }] },
    externalHarnesses: { opus: claudeArgs('--model', 'opus', '--effort', 'high'), neon: { kind: 'agy', args: ['--model', 'gemini-4-neon', '--effort', 'xhigh'] } },
  });
  const clock = { now: NOW };
  const usage = { at: iso(NOW), plans: plans ?? [], samples: [] };
  const choices = new AgentChoices({ root, home, now: () => clock.now, readPlans: () => ({ ...usage, plans: usage.plans }), refreshPlans: async () => {} });
  return { root, home, clock, usage, choices, log: choicesFolder(home) };
}
const week = (leftPercent, resetInHours, more = {}) => ({ id: '7d', leftPercent, resetAt: NOW + resetInHours * HOUR, ...more });
const plan = (id, name, ...windows) => ({ id, name, at: iso(NOW), windows, problem: null });
const session = (name, more = {}) => ({ name, tier: 'high', ...more });
const opus = { engine: 'claude', model: 'opus', effort: 'high' };

test('the note says what is left, where it is heading, the models of each tier and their limits', t => {
  const { choices } = fixture(t, { plans: [
    plan('openai', 'OpenAI', week(20, 100)),
    plan('claude', 'Claude', week(88, 39), { id: '5h', leftPercent: 23, resetAt: NOW + HOUR }),
    plan('gemini', 'Gemini', week(97, 165)),
    plan('antigravity-other', 'Antigravity others', week(100, 165)),
  ] });
  const { text } = choices.note();
  assert.match(text, /^Agent choices, for the next jobs you start with `hobkin session`\. You decide the tier and the model\./);
  assert.match(text, /- OpenAI: 20% of the week left, resets in 4\.2 days; at this pace it runs out in 17 h and stays locked 3\.5 days\./);
  assert.match(text, /- Claude: 88% of the week left, resets in 39 h; at this pace 84% would go unused; 5-hour window 23% left, back in 1 h\./);
  assert.match(text, /- high: astra \(OpenAI\), opus \(Claude\), neon \(Gemini\)/);
  assert.match(text, /- fast: luna \(OpenAI\)/);
  assert.match(text, /opus \(Claude Code\), neon \(Antigravity\): may stop to ask the user before a risky step\./);
  assert.doesNotMatch(text, /Antigravity others/, 'a subscription no tier spends is left out');
});

test('an answer that pays by API key gets the models and no word on subscriptions, and nothing to choose is no note', t => {
  const teams = { tiers: { mid: [{ model: 'private/large', thinking: 'high' }] } };
  const keys = fixture(t, { teams });
  assert.doesNotMatch(keys.choices.note().text, /Subscriptions|week/);
  assert.match(keys.choices.note().text, /- mid: astra, large/);
  assert.equal(fixture(t, { teams: {} }).choices.note(), null);
});

test('the note has a new key only when the choice may change: ten points, running out, a model or a lesson', t => {
  const { choices, usage, clock } = fixture(t, { plans: [plan('claude', 'Claude', week(88, 39))] });
  const first = choices.note().key;
  usage.plans = [plan('claude', 'Claude', week(86, 38))];
  clock.now += HOUR;
  assert.equal(choices.note().key, first);
  usage.plans = [plan('claude', 'Claude', week(79, 38))];
  assert.notEqual(choices.note().key, first);
});

test('specialist notes limit choices to the configured roles and reflect balance, effort and mode changes', t => {
  const teams = {
    tiers: { mid: [{ model: 'private/tier-only', thinking: 'low' }] },
    externalHarnesses: { opus: claudeArgs('--model', 'opus', '--effort', 'max') },
    specialists: { mode: 'specialists', balance: true, roles: [
      { id: 'code-review', label: 'Review a patch', models: [
        { model: 'openai-codex/gpt-6.2-sol', thinking: 'high', name: 'inspect' },
        { harness: 'opus', name: 'review' },
        { model: 'private/large', thinking: 'low' },
      ] },
      { id: 'research', label: 'Research', models: [{ harness: 'missing' }] },
    ] },
  };
  const { choices, home, log } = fixture(t, { teams, plans: [
    plan('openai', 'OpenAI', week(20, 100)), plan('claude', 'Claude', week(88, 39)), plan('gemini', 'Gemini', week(95, 72)),
  ] });
  const first = choices.note();
  assert.match(first.text, /--specialty <slug>/);
  assert.match(first.text, /code-review \(Review a patch\): inspect .*high, OpenAI.*review .*max, Claude.*large .*quota unknown/);
  assert.match(first.text, /research: preferred model unavailable/);
  assert.match(first.text, /Balancing on:.*paid API key/);
  assert.doesNotMatch(first.text, /tier-only|astra|Gemini/);
  const run = session('hobkin-review-0001', { selection: { ...opus, effort: 'max' } });
  choices.started(run);
  choices.ended(run, { status: 'completed' });
  assert.equal(JSON.parse(readFileSync(join(log, readdirSync(log)[0]), 'utf8')).model, 'claude/opus');
  const update = () => {
    atomicJson(teamsSettingsFile(home), teams);
    return choices.note();
  };
  teams.specialists.balance = false;
  const second = update();
  assert.notEqual(second.key, first.key);
  assert.match(second.text, /Balancing off/);
  teams.specialists.roles[0].models[0].thinking = 'minimal';
  const third = update();
  assert.notEqual(third.key, second.key);
  assert.match(third.text, /minimal, OpenAI/);
  teams.specialists.roles = [{ id: 'lead', label: 'Lead', models: [{ model: 'private/solo', thinking: 'high' }] }];
  assert.match(update().text, /lead: solo/, 'even a single choice tells the main agent to delegate by specialty');
  teams.specialists.mode = 'tiers';
  teams.tiers = {};
  assert.match(update().text, /Models by tier/, 'supersedes the previous specialist note even with just one model per tier');
});

test('a job that ends leaves one line that names no job, folder or person, in the folder pi-extended-teams keeps', t => {
  const { choices, clock, log } = fixture(t, { plans: [plan('claude', 'Claude', week(88, 39))] });
  choices.started(session('hobkin-secret-plan-ab12', { selection: opus }));
  clock.now += 10 * 60000;
  choices.ended(session('hobkin-secret-plan-ab12'), { status: 'completed', result: { noModel: false } });
  const [file] = readdirSync(log);
  assert.equal(file, '2026-12.jsonl');
  const { id, ...line } = JSON.parse(readFileSync(join(log, file), 'utf8'));
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.deepEqual(line, { type: 'job', tier: 'high', model: 'claude/opus', subscription: 'claude', canEdit: true, startedAt: NOW, endedAt: NOW + 600000, tokens: null, ended: 'finished', weekLeft: [88, 88] });
  assert.equal(readFileSync(join(log, file), 'utf8').includes('secret'), false);
});

test('a model whose jobs die as they start is called out until one finishes, and Hobkin closing says nothing about it', t => {
  const { choices, clock } = fixture(t);
  const run = (name, status, ms, more) => {
    choices.started(session(name, { selection: opus }));
    clock.now += ms;
    choices.ended(session(name), { status, ...more });
  };
  run('hobkin-a-0001', 'failed', 2000);
  run('hobkin-b-0002', 'interrupted', 1000);
  assert.doesNotMatch(choices.note().text, /failed to start/);
  run('hobkin-c-0003', 'failed', 2000);
  assert.match(choices.note().text, /- Opus failed to start 2 times in a row \(last under an hour ago\)\. Skip it for now\./);
  clock.now += 7 * HOUR;
  assert.match(choices.note().text, /Before you use it again, test it with one agent\./);
  run('hobkin-d-0004', 'completed', 60000);
  assert.doesNotMatch(choices.note().text, /failed to start/);
});

test('a job done again counts against the model that did it first', t => {
  const { choices, clock } = fixture(t);
  const run = (name, selection, replaces) => {
    choices.started(session(name, { selection, replaces }));
    clock.now += 60000;
    choices.ended(session(name), { status: 'completed' });
  };
  for (let i = 0; i < 8; i++) {
    run(`hobkin-one-100${i}`, opus);
    run(`hobkin-two-200${i}`, undefined, i < 3 ? `hobkin-one-100${i}` : undefined);
  }
  assert.match(choices.note().text, /- High: Astra worked first time in 8 of 8, Opus 5 of 8\./);
});

test('a home of its own, as in a test, neither reads nor writes the person\'s choices', t => {
  const { root } = fixture(t);
  const alone = new AgentChoices({ root, home: null, now: () => NOW, readPlans: () => ({ plans: [], samples: [] }), refreshPlans: async () => {} });
  alone.started(session('hobkin-x-0001'));
  alone.ended(session('hobkin-x-0001'), { status: 'completed' });
  assert.equal(alone.note(), null);
  assert.equal(existsSync(join(root, 'choices')), false);
});

test('an agent can ask for the same facts itself, read fresh, while Hobkin runs', async t => {
  const { root, home } = fixture(t);
  await assert.rejects(tierModelsNow(root), /Hobkin must be running/);
  mkdirSync(join(root, 'runtime'), { recursive: true });
  const release = await lockHome(join(root, 'runtime'), { teamsHome: home });
  t.after(() => release());
  const asked = [];
  const text = await tierModelsNow(root, { readPlans: async folder => { asked.push(folder); throw Error('offline'); } });
  assert.deepEqual(asked, [root]);
  assert.match(text, /- high: astra, opus, neon/);
});

test('stale fallback and unavailable subscriptions are called out in agent choices and never poison pace samples', t => {
  const staleOpenai = {
    id: 'openai',
    name: 'OpenAI',
    at: iso(NOW - 10 * 60000),
    windows: [week(10, 24)],
    problem: 'OpenAI did not say what is left.',
  };
  const freshClaude = plan('claude', 'Claude', week(88, 39));
  const { choices, usage } = fixture(t, { plans: [staleOpenai, freshClaude] });

  const staleNote = choices.note();
  assert.match(staleNote.text, /- OpenAI: 10% of the week left.*stale \(refresh failed; read 10 min ago\)\./);

  // Flipping OpenAI from stale to fresh changes the note key.
  usage.plans = [plan('openai', 'OpenAI', week(10, 24)), freshClaude];
  assert.notEqual(choices.note().key, staleNote.key);

  // An unavailable spent subscription is reported explicitly instead of disappearing silently.
  usage.plans = [{ id: 'openai', name: 'OpenAI', at: null, windows: [], problem: 'OpenAI sign-in expired.' }, freshClaude];
  const unavailableNote = choices.note();
  assert.match(unavailableNote.text, /- OpenAI: unavailable \(OpenAI sign-in expired\.\)/);

  // withSample skips failed/stale fallbacks and timestamps valid samples at their source time.
  const samples = withSample([], [staleOpenai, { ...freshClaude, at: iso(NOW - 5 * 60000) }], NOW);
  assert.deepEqual(samples.map(s => [s.plan, s.at]), [['claude', NOW - 5 * 60000]]);
});
