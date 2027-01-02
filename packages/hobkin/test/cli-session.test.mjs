import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { lockHome } from '../src/cli/home-lock.mjs';
import { main, parseArguments } from '../src/cli/main.mjs';
import { startKeptSession, startSessionJob, takeSessionRequests } from '../src/cli/session-jobs.mjs';
import { teamsSettingsFile } from '../src/cli/teams-tiers.mjs';
import { sessionsToWake } from '../src/cli/session-log.mjs';
import { readBrief, sessionHelp, startSession } from '../src/cli/session.mjs';

const dataFolder = t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-session-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

const requestsIn = root => {
  const folder = join(root, 'runtime', 'session-requests');
  return readdirSync(folder).map(file => JSON.parse(readFileSync(join(folder, file), 'utf8')));
};

test('the running Hobkin starts the session as a job of its own, and the command returns at once', async t => {
  const root = dataFolder(t);

  const started = await startSession({ root, title: 'Review routines', brief: 'Review my routines.', wake: true, cwd: root });

  assert.match(started.name, /^hobkin-review-routines-[0-9a-f]{4}$/);
  assert.ok(started.name.length <= 32);
  assert.match(started.watch, /agents list/);
  assert.deepEqual(readdirSync(join(root, 'runtime', 'session-requests')), [`${started.name}.json`]);
  assert.deepEqual(requestsIn(root), [{ name: started.name, title: 'Review routines', cwd: root, wake: true }]);
  assert.ok(readFileSync(join(root, 'runtime', 'handoffs', `${started.name}.md`), 'utf8').includes(started.report), 'its brief says where the report goes');
});

test('a brief of any length reaches the agent as a private file', async t => {
  const root = dataFolder(t);
  const brief = 'Everything the conversation established. '.repeat(2000);

  const { name } = await startSession({ root, cwd: root, brief });

  const file = join(root, 'runtime', 'handoffs', `${name}.md`);
  assert.ok(readFileSync(file, 'utf8').startsWith(brief));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.stringify(requestsIn(root)).includes('Everything'), false, 'only the name travels in the request');
});

test('a kept session asks for a durable Hobkin, and says what to tell the user', async t => {
  const root = dataFolder(t);

  const kept = await startSession({ root, title: 'Plan the move', brief: 'Carry on from here.', keep: true, cwd: root, tier: 'high' });

  assert.deepEqual(requestsIn(root), [{ name: kept.name, title: 'Plan the move', cwd: root, wake: false, keep: true, tier: 'high' }]);
  assert.match(kept.note, /durable hobkin/);
  assert.equal('report' in kept, false, 'a durable Hobkin writes no report');
  assert.equal(parseArguments(['session', '--keep']).keep, true);
  await assert.rejects(startSession({ root, brief: 'Go.', keep: true, wake: true, cwd: root }), /--wake/);
});

test('Chat handoffs do not register branches in Work Mode', async t => {
  const root = dataFolder(t);
  const briefOf = name => readFileSync(join(root, 'runtime', 'handoffs', `${name}.md`), 'utf8');

  const job = await startSession({ root, title: 'Fix totals', brief: 'Fix the totals.', cwd: root });
  const kept = await startSession({ root, title: 'Plan the move', brief: 'Plan the move.', keep: true, cwd: root });

  const jobBrief = briefOf(job.name);
  const keptBrief = briefOf(kept.name);
  for (const brief of [jobBrief, keptBrief]) {
    assert.ok(brief.includes('belongs to the session and its parent, not Work Mode'));
    assert.ok(brief.includes('unless the user explicitly chose that route'));
    assert.equal(brief.includes('Register each finished branch'), false);
  }
  assert.ok(jobBrief.includes(job.report));
  assert.ok(keptBrief.startsWith('Plan the move.'));
  assert.equal(keptBrief.includes('.report.md'), false, 'it writes no report');
  assert.notEqual(keptBrief.slice('Plan the move.'.length), jobBrief.slice('Fix the totals.'.length));
});

test('kept sessions count against a burst like any other', async t => {
  const root = dataFolder(t);
  for (let count = 0; count < 3; count++) await startSession({ root, title: `kept ${count}`, brief: 'Go.', keep: true, cwd: root });

  await assert.rejects(startSession({ root, brief: 'Go.', keep: true, cwd: root }), /show the user the exact list/i);
  await startSession({ root, brief: 'Go.', keep: true, cwd: root, approved: true });
  assert.equal(requestsIn(root).length, 4);
});

test('a long brief survives being cut mid-character', async () => {
  const text = Buffer.from('Reforma do módulo de relatórios. ✅');
  const cut = text.indexOf(Buffer.from('✅')) + 1;

  const brief = await readBrief(Readable.from([text.subarray(0, cut), text.subarray(cut)]));

  assert.equal(brief, 'Reforma do módulo de relatórios. ✅');
});

test('a burst of sessions stops at three until the user has said yes to the list', async t => {
  const root = dataFolder(t);
  const start = options => startSession({ root, brief: 'Go.', cwd: root, ...options });
  for (let count = 0; count < 3; count++) await start({ title: `one ${count}` });

  await assert.rejects(start({ title: 'one more' }), /show the user the exact list/i);
  assert.equal(requestsIn(root).length, 3);

  await start({ title: 'one more', approved: true });
  assert.equal(requestsIn(root).length, 4);
});

test('sessions from long ago do not count against a new one', async t => {
  const root = dataFolder(t);
  const start = now => startSession({ root, brief: 'Go.', cwd: root, now });
  const earlier = Date.now() - 3600000;
  for (let count = 0; count < 3; count++) await start(earlier);
  const folder = join(root, 'runtime', 'handoffs');
  for (const name of readdirSync(folder)) utimesSync(join(folder, name), new Date(earlier), new Date(earlier));

  await start(Date.now());
});

test('--approved reaches a session', () => {
  assert.equal(parseArguments(['session', '--approved']).approved, true);
  assert.throws(() => parseArguments(['status', '--approved']), /Unknown or incomplete option/);
});

test('a session carries the tier its work needs, and a tier Hobkin does not have is refused', async t => {
  const root = dataFolder(t);
  assert.equal(parseArguments(['session', '--tier', 'high']).tier, 'high');
  assert.throws(() => parseArguments(['status', '--tier', 'high']), /Unknown or incomplete option/);

  const started = await startSession({ root, title: 'Fix totals', brief: 'Fix the totals.', cwd: root, tier: 'high' });
  assert.deepEqual(requestsIn(root), [{ name: started.name, title: 'Fix totals', cwd: root, wake: false, tier: 'high' }]);
  await assert.rejects(startSession({ root, brief: 'Go.', cwd: root, tier: 'huge' }), /tier must be one of fast, mid, high, max/);
  assert.equal(requestsIn(root).length, 1, 'nothing is asked for a tier that does not exist');
});

test('the command asks for a tier by name, with what each is for, so every job is given one on purpose', async t => {
  const root = dataFolder(t);
  const run = args => main(['session', '--home', root, '--title', 'Fix totals', '--cwd', root, ...args], { write() {} }, { input: Readable.from(['Fix the totals.']) });
  await assert.rejects(run([]), error => {
    assert.match(error.message, /^Name the tier this job needs with --tier:/);
    for (const tier of ['fast', 'mid', 'high', 'max']) assert.match(error.message, new RegExp(`\\b${tier}\\b`));
    return true;
  });
  assert.equal(await run(['--tier', 'mid']), 0);
  assert.equal(requestsIn(root)[0].tier, 'mid');
});

test('unsupported or incomplete per-job choices fail before any brief or request is written', async t => {
  const root = dataFolder(t);
  const pin = ['--engine', 'claude', '--model', 'fable', '--effort', 'xhigh'];
  const run = flags => main(['session', '--tier', 'high', '--home', root, ...flags], { write() {} }, { env: {}, input: Readable.from(['Go.']) });
  for (const [flags, reason] of [
    [['--engine', 'pi', ...pin.slice(2)], /engine.*claude/i],
    [['--model', 'fable'], /Hobkin must be running/], [pin.slice(0, 4), /--effort/],
    [['--engine', 'claude', '--model', 'other', '--effort', 'xhigh'], /model.*fable/],
    [[...pin.slice(0, 5), 'unsupported'], /effort.*xhigh/],
    [['--engine', 'antigravity', '--model', 'Bad Model!'], /lowercase Antigravity model slug/],
    [['--engine', 'antigravity', '--effort', 'minimal'], /--effort must be one of/],
    [[...pin, '--machine', 'any'], /--machine/],
    [['--engine', 'antigravity', '--machine', 'any'], /--machine/],
    [pin, /host.*(activate|restart|reload)/i],
    [[...pin, '--keep'], /host.*(activate|restart|reload)/i],
    [['--engine', 'antigravity'], /host.*(activate|restart|reload)/i],
    [['--engine', 'antigravity', '--keep'], /host.*(activate|restart|reload)/i],
  ]) await assert.rejects(run(flags), reason);
  assert.deepEqual(readdirSync(root), []);
});

test('a malformed queued pin cannot spend a tier slot or turn itself into a kept session', async t => {
  const root = dataFolder(t);
  const started = await startSession({ root, brief: 'Go.', cwd: root, tier: 'high', wake: true });
  const file = join(root, 'runtime', 'session-requests', started.name);
  const queued = JSON.parse(readFileSync(`${file}.json`, 'utf8'));
  writeFileSync(`${file}.json`, JSON.stringify({ ...queued, keep: true, selection: { engine: 'claude', model: 'fable', effort: 'xhigh' } }));
  renameSync(`${file}.json`, `${file}.pin`);
  assert.deepEqual(takeSessionRequests(root, 0, true), []);
  assert.deepEqual(readdirSync(join(root, 'runtime', 'session-requests')), [`${started.name}.pin`]);
  assert.deepEqual(takeSessionRequests(root, 1, true), []);
  assert.match(readFileSync(started.report, 'utf8'), /Invalid local pinned session/);
  assert.equal(sessionsToWake(root)[0].outcome, 'failed');
});

test('a session needs a brief, since nobody is there to give it one', async () => {
  await assert.rejects(startSession({ brief: '  \n' }), /brief/);
});

test('per-job Pi effort overrides work for ordinary and --keep delegations using isolated .effort requests and preserve defaults', async t => {
  const root = dataFolder(t);
  const config = initialize(root, { cwd: root });
  config.tiers = {
    mid: { model: 'google-ai-ultra/gemini-4-neon', effort: 'medium' },
    high: { model: 'google-ai-ultra/gemini-4-neon', effort: 'xhigh' },
  };
  atomicJson(join(root, 'config.json'), config);

  assert.deepEqual(parseArguments(['session', '--tier', 'high', '--effort', 'high']), {
    command: 'session', root: parseArguments(['session']).root, explicitRoot: false, plain: false, args: [],
    tier: 'high', effort: 'high',
  });
  assert.throws(() => parseArguments(['session', '--tier', 'high', '--effort', 'high', '--effort', 'low']), /Duplicate session option: --effort/);

  // Lower effort override on high tier (Neon: xhigh -> high) for ordinary job.
  const lowered = await startSession({ root, title: 'Lower Neon', brief: 'Inspect.', cwd: root, tier: 'high', effort: 'high', wake: true });
  assert.equal(lowered.requestedEffort, 'high');
  // Higher effort override on mid tier (Neon: medium -> xhigh) for durable --keep session.
  const raised = await startSession({ root, title: 'Raise Neon', brief: 'Keep going.', cwd: root, tier: 'mid', effort: 'xhigh', keep: true });
  assert.equal(raised.requestedEffort, 'xhigh');
  assert.match(raised.note, /durable hobkin/);
  // Unchanged default session without --effort still writes .json and returns no requestedEffort override field.
  const unchanged = await startSession({ root, title: 'Default high', brief: 'Default.', cwd: root, tier: 'high' });
  assert.equal('requestedEffort' in unchanged, false);

  const files = readdirSync(join(root, 'runtime', 'session-requests')).sort();
  assert.deepEqual(files, [`${unchanged.name}.json`, `${lowered.name}.effort`, `${raised.name}.effort`].sort());

  // Kept .effort request takes no ordinary capacity slot, while ordinary .effort does.
  const takenWithZeroCap = takeSessionRequests(root, 0, false);
  assert.deepEqual(takenWithZeroCap.map(({ name, tier, effort, keep }) => ({ name, tier, effort, keep })), [
    { name: raised.name, tier: 'mid', effort: 'xhigh', keep: true },
  ]);
  const takenRest = takeSessionRequests(root, 2, false);
  assert.deepEqual(
    takenRest.map(({ name, tier, effort }) => ({ name, tier, effort })).sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: lowered.name, tier: 'high', effort: 'high' },
      { name: unchanged.name, tier: 'high', effort: undefined },
    ].sort((a, b) => a.name.localeCompare(b.name)),
  );
  // Persistent tiers in config.json stay completely unchanged.
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')).tiers, config.tiers);
});

test('per-job Pi effort preflight rejects unsupported efforts, arbitrary models, --machine, external routes, and old live hosts without writing files', async t => {
  const root = dataFolder(t);
  const config = initialize(root, { cwd: root });
  config.tiers = {
    high: { model: 'google-ai-ultra/gemini-4-neon', effort: 'xhigh' },
  };
  atomicJson(join(root, 'config.json'), config);
  const run = flags => main(['session', '--tier', 'high', '--home', root, '--cwd', root, ...flags], { write() {} }, { env: {}, input: Readable.from(['Go.']) });

  // Syntactically invalid effort, Neon-unsupported catalog efforts (max, off), --machine, arbitrary model/provider.
  for (const [flags, reason] of [
    [['--effort', 'bogus'], /--effort must be one of/],
    [['--effort', 'default'], /--effort must be one of/],
    [['--effort', 'max'], /google-ai-ultra\/gemini-4-neon.*does not support effort "max".*low, medium, high, xhigh/],
    [['--effort', 'off'], /google-ai-ultra\/gemini-4-neon.*does not support effort "off"/],
    [['--effort', 'high', '--keep', '--wake'], /--wake/],
    [['--effort', 'high', '--machine', 'any'], /--machine/],
    [['--model', 'openai-codex/gpt-5', '--effort', 'high'], /--model names one of the tier's models/],
    [['--engine', 'pi', '--effort', 'high'], /--engine claude/],
    [['--engine', 'codex', '--effort', 'high'], /--engine claude/],
  ]) await assert.rejects(run(flags), reason);

  // Missing --tier is still rejected even when --effort is supplied.
  await assert.rejects(
    main(['session', '--effort', 'high', '--home', root, '--cwd', root], { write() {} }, { env: {}, input: Readable.from(['Go.']) }),
    /Name the tier this job needs with --tier:/,
  );

  // External tier override (Claude Code / Antigravity) rejects Pi effort overrides without silent fallback.
  mkdirSync(join(root, 'client'), { recursive: true });
  writeFileSync(join(root, 'client', 'claude-code.json'), JSON.stringify({ tiers: { high: { model: 'opus', effort: 'xhigh' } } }));
  await assert.rejects(run(['--effort', 'high']), /routed to Claude Code/);
  await assert.rejects(run(['--effort', 'high', '--keep']), /routed to Claude Code/);
  writeFileSync(join(root, 'client', 'claude-code.json'), JSON.stringify({ enabled: true, kinds: { sessions: true } }));
  await assert.rejects(run(['--effort', 'high']), /Sessions are routed to Claude Code/);
  rmSync(join(root, 'client', 'claude-code.json'));

  // An older live host holding runtime.lock without sessionEffortOverrides refuses new overrides.
  const runtimeDir = join(root, 'runtime');
  mkdirSync(runtimeDir, { recursive: true });
  const releaseOld = await lockHome(runtimeDir, { onCompromised: () => {}, claudeSessionPins: false, sessionEffortOverrides: false });
  t.after(() => releaseOld());
  assert.match(sessionHelp(root), /needs a host with per-job effort override support/);
  await assert.rejects(run(['--effort', 'high']), /needs a host with per-job effort override support/);

  // None of the rejected attempts created briefs or request files.
  assert.equal(readdirSync(runtimeDir).includes('handoffs'), false);
  assert.equal(readdirSync(runtimeDir).includes('session-requests'), false);
});

test('session --help documents per-job Pi effort overrides and live host support', async t => {
  const root = dataFolder(t);
  const runtimeDir = join(root, 'runtime');
  mkdirSync(runtimeDir, { recursive: true });
  const release = await lockHome(runtimeDir, { onCompromised: () => {}, claudeSessionPins: true, sessionEffortOverrides: true });
  t.after(() => release());
  let help = '';
  assert.equal(await main(['session', '--help', '--home', root], { write: chunk => { help += chunk; } }), 0);
  assert.match(help, /--effort off\|minimal\|low\|medium\|high\|xhigh\|max/);
  assert.match(help, /also with --keep; no --machine/);
  assert.match(help, /This host supports per-job Pi effort overrides\./);
  assert.match(help, /This host supports pinned jobs\./);
});

test('malformed queued .effort or smuggled effort in .json fails cleanly without falling back', async t => {
  const root = dataFolder(t);
  const smuggled = await startSession({ root, brief: 'Go.', cwd: root, tier: 'high', wake: true });
  const smuggledPath = join(root, 'runtime', 'session-requests', `${smuggled.name}.json`);
  const queued = JSON.parse(readFileSync(smuggledPath, 'utf8'));
  writeFileSync(smuggledPath, JSON.stringify({ ...queued, effort: 'high' }));
  assert.deepEqual(takeSessionRequests(root, 1, true), []);
  assert.match(readFileSync(smuggled.report, 'utf8'), /Invalid local effort override/);
  const wakeSmuggled = sessionsToWake(root).find(item => item.name === smuggled.name);
  assert.deepEqual([wakeSmuggled.outcome, wakeSmuggled.requestedEffort, wakeSmuggled.effectiveEffort], ['failed', 'high', null]);

  const badEffort = await startSession({ root, brief: 'Go.', cwd: root, tier: 'high', effort: 'high', wake: true });
  const badPath = join(root, 'runtime', 'session-requests', `${badEffort.name}.effort`);
  const badQueued = JSON.parse(readFileSync(badPath, 'utf8'));
  writeFileSync(badPath, JSON.stringify({ ...badQueued, effort: 'unsupported' }));
  assert.deepEqual(takeSessionRequests(root, 1, true), []);
  assert.match(readFileSync(badEffort.report, 'utf8'), /--effort must be one of/);
  const wakeBad = sessionsToWake(root).find(item => item.name === badEffort.name);
  assert.deepEqual([wakeBad.outcome, wakeBad.requestedEffort, wakeBad.effectiveEffort], ['failed', 'unsupported', null]);
});

test('antigravity and durable engine pins work without --tier, isolate .keep-pin files, and respect host capabilities', async t => {
  const root = dataFolder(t);
  const runtimeDir = join(root, 'runtime');
  mkdirSync(runtimeDir, { recursive: true });
  const release = await lockHome(runtimeDir, { onCompromised: () => {}, claudeSessionPins: true, sessionEnginePins: true, sessionEffortOverrides: true });
  t.after(() => release());

  const run = async flags => {
    let out = '';
    assert.equal(await main(['session', '--home', root, '--cwd', root, ...flags], { write: chunk => { out += chunk; } }, { env: {}, input: Readable.from(['Continue on Antigravity.']) }), 0);
    return JSON.parse(out);
  };

  // Explicit --engine antigravity --keep needs no --tier, writes isolated .keep-pin, and consumes no ordinary slot.
  const keptAgy = await run(['--engine', 'antigravity', '--keep', '--title', 'Adjustable Blur']);
  assert.match(keptAgy.note, /durable hobkin/);
  // Explicit --engine antigravity with model/effort as a background job writes .pin.
  const jobAgy = await run(['--engine', 'antigravity', '--model', 'gemini-4-neon', '--effort', 'xhigh', '--wake', '--title', 'Agy Job']);
  // Explicit --engine claude --keep also writes .keep-pin.
  const keptClaude = await run(['--engine', 'claude', '--model', 'opus', '--effort', 'high', '--keep', '--title', 'Claude Kept']);

  const files = readdirSync(join(root, 'runtime', 'session-requests')).sort();
  assert.deepEqual(files, [`${keptAgy.name}.keep-pin`, `${keptClaude.name}.keep-pin`, `${jobAgy.name}.pin`].sort());

  // With capacity 0, only .keep-pin requests are taken; .pin waits for a free job slot.
  const takenKept = takeSessionRequests(root, 0, true, true);
  assert.deepEqual(
    takenKept.map(({ name, keep, selection }) => ({ name, keep, selection })).sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: keptAgy.name, keep: true, selection: { engine: 'antigravity' } },
      { name: keptClaude.name, keep: true, selection: { engine: 'claude', model: 'opus', effort: 'high' } },
    ].sort((a, b) => a.name.localeCompare(b.name)),
  );
  const takenJob = takeSessionRequests(root, 1, true, true);
  assert.deepEqual(takenJob.map(({ name, keep, selection }) => ({ name, keep, selection })), [
    { name: jobAgy.name, keep: undefined, selection: { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' } },
  ]);
});

test('a job names one of its tier\'s models, and the running Hobkin gets exactly that one', async t => {
  const root = dataFolder(t);
  const home = dataFolder(t);
  initialize(root, { cwd: root });
  atomicJson(join(root, 'config.json'), { ...JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')), tiers: { mid: { model: 'openai-codex/gpt-6.2-sol', effort: 'medium' } } });
  atomicJson(join(home, '.pi', 'agent', 'pi-extended-teams', 'settings.json'), {
    tiers: { mid: [{ harness: 'sonnet' }, { harness: 'carbon' }, { model: 'private/large', thinking: 'high' }] },
    externalHarnesses: { sonnet: { kind: 'claude', args: ['--model', 'sonnet', '--effort', 'medium'] }, carbon: { kind: 'agy', args: ['--model', 'gemini-4-carbon', '--effort', 'high'] } },
  });
  const job = { root, cwd: root, brief: 'Go.', approved: true, tier: 'mid' };
  await assert.rejects(startSession({ ...job, model: 'sonnet' }), /Hobkin must be running/);

  mkdirSync(join(root, 'runtime'), { recursive: true });
  const release = await lockHome(join(root, 'runtime'), { claudeSessionPins: true, sessionEnginePins: true, teamsHome: home });
  t.after(() => release());
  const took = async options => {
    const started = await startSession({ ...job, ...options });
    const [taken] = takeSessionRequests(root, Infinity, true, true);
    assert.equal(taken.name, started.name);
    return { started, taken };
  };
  const { started, taken } = await took({ model: 'Sonnet', wake: true });
  assert.equal(started.model, 'sonnet');
  assert.deepEqual([taken.tier, taken.wake, taken.selection], ['mid', true, { engine: 'claude', model: 'sonnet', effort: 'medium' }]);
  assert.deepEqual((await took({ model: 'carbon' })).taken.selection, { engine: 'antigravity', model: 'gemini-4-carbon', effort: 'high' });
  assert.deepEqual((await took({ model: 'large' })).taken.selection, { engine: 'pi', model: 'private/large', effort: 'high' });
  assert.deepEqual((await took({ model: 'large', keep: true })).taken.selection, { engine: 'pi', model: 'private/large', effort: 'high' });
  assert.equal((await took({ model: 'sol' })).taken.selection, undefined, 'the tier\'s own model is the plain tier job');
  assert.equal((await took({ replaces: started.name })).taken.replaces, started.name);

  await assert.rejects(startSession({ ...job, model: 'opus' }), /The mid tier has no model named "opus"\. It has sol, sonnet, carbon, large\./);
  await assert.rejects(startSession({ ...job, model: 'sonnet', effort: 'high' }), /--model names one of the tier's models/);
  await assert.rejects(startSession({ ...job, model: 'sonnet', machine: 'any' }), /--model names one of the tier's models/);
  await assert.rejects(startSession({ ...job, replaces: '../etc' }), /--replaces/);
  await assert.rejects(startSession({ ...job, tier: undefined, selection: { engine: 'pi', model: 'a/b', effort: 'low' } }), /--engine claude or --engine antigravity/);
  assert.deepEqual(takeSessionRequests(root), [], 'nothing refused was asked for');
});

test('a specialty pins the requested model and effort for jobs and durable conversations, independent of later settings', async t => {
  const root = dataFolder(t);
  const home = dataFolder(t);
  initialize(root, { cwd: root });
  const roles = [
    { id: 'research', label: 'Research', models: [{ model: 'private/finder', thinking: 'xhigh' }, { harness: 'opus', name: 'editor' }] },
    { id: 'lead', label: 'Lead', models: [{ model: 'private/lead', thinking: 'max' }] },
    { id: 'images', label: 'Images', models: [{ harness: 'gemini' }] },
    { id: 'quality-check', label: 'Quality check', models: [{ model: 'private/check', thinking: 'off' }] },
  ];
  atomicJson(teamsSettingsFile(home), {
    specialists: { mode: 'specialists', balance: true, roles },
    externalHarnesses: {
      opus: { kind: 'claude', args: ['--model', 'opus', '--effort', 'max'] },
      gemini: { kind: 'agy', args: ['--model', 'gemini-4-carbon', '--effort', 'high'] },
    },
  });
  const runtime = join(root, 'runtime');
  mkdirSync(runtime, { recursive: true });
  const release = await lockHome(runtime, { sessionEnginePins: true, teamsHome: home });
  t.after(() => release());
  const run = async (...flags) => {
    let out = '';
    const options = ['session', '--home', root, '--cwd', root, '--approved', '--specialty', ...flags];
    assert.equal(await main(options, { write: chunk => { out += chunk; } }, { env: {}, input: Readable.from(['Go.']) }), 0);
    return JSON.parse(out);
  };
  const preferred = await run('research', '--wake');
  assert.deepEqual([preferred.specialty, preferred.model], ['research', 'finder']);
  const named = await run('research', '--model', 'Editor', '--keep');
  assert.equal(named.model, 'editor');
  const lead = await run('lead');
  const images = await run('images');
  const custom = await run('quality-check', '--keep');
  atomicJson(teamsSettingsFile(home), {});
  const requests = takeSessionRequests(root, Infinity, false, true);
  const take = ({ name }) => requests.find(request => request.name === name);
  assert.deepEqual([take(lead).tier, take(lead).selection], ['max', { engine: 'pi', model: 'private/lead', effort: 'max' }]);
  assert.deepEqual(take(images).selection, { engine: 'antigravity', model: 'gemini-4-carbon', effort: 'high' });
  assert.deepEqual([take(custom).tier, take(custom).selection], ['high', { engine: 'pi', model: 'private/check', effort: 'off' }]);
  const job = take(preferred);
  assert.deepEqual([job.tier, job.wake], ['mid', true]);
  let admitted;
  const runner = { inboxes: new Map(), startTracked: request => {
    admitted = request;
    return { work: Promise.resolve({ status: 'completed' }) };
  } };
  await startSessionJob({ root, tier: job.tier, runner, model: 'different/tier', effort: 'low' }, job);
  assert.deepEqual([admitted.harness, admitted.model, admitted.effort], ['pi', 'private/finder', 'xhigh']);
  const kept = take(named);
  assert.equal(kept.keep, true);
  const started = await startKeptSession({ root, tier: kept.tier, hobkins: { start: request => request } }, kept);
  assert.deepEqual(started.engine, { kind: 'claude', model: 'opus', effort: 'max' });
});

test('specialty errors never dispatch a tier job, a different role or a substitute model', async t => {
  const root = dataFolder(t);
  const home = dataFolder(t);
  const runtime = join(root, 'runtime');
  const run = (...flags) => main(['session', '--home', root, '--specialty', ...flags], { write() {} }, { env: {}, input: Readable.from(['Go.']) });
  assert.match(sessionHelp(root), /--specialty <slug>/);
  assert.throws(() => parseArguments(['status', '--specialty', 'debug']), /Unknown or incomplete option/);
  assert.throws(() => parseArguments(['session', '--specialty']), /Unknown or incomplete option/);
  assert.throws(() => parseArguments(['session', '--specialty', 'coding', '--specialty', 'debug']), /Duplicate session option/);
  for (const flags of [['--tier', 'high'], ['--machine', 'any'], ['--engine', 'antigravity'], ['--effort', 'low']]) {
    await assert.rejects(run('coding', ...flags), /--specialty/);
  }
  await assert.rejects(run('coding'), /Hobkin must be running/);
  mkdirSync(runtime, { recursive: true });
  const release = await lockHome(runtime, { sessionEnginePins: true, teamsHome: home });
  t.after(() => release());
  const valid = { model: 'private/finder', thinking: 'medium' };
  const roles = [
    { id: 'coding', label: 'Coding', models: [{ harness: 'missing' }, valid] },
    { id: 'design', label: 'Design', models: [valid] },
    { id: 'bad_slug', label: 'Bad slug', models: [valid] },
    { id: 'lead', label: 'Lead', models: [valid, { ...valid, model: 'private/other' }] },
    { id: 'debug', label: 'Debug', models: [{ harness: 'broken' }] },
    { id: 'writing', label: 'Writing', models: [{ model: 'private/large', thinking: 'unsupported' }] },
  ];
  atomicJson(teamsSettingsFile(home), {
    specialists: { mode: 'specialists', balance: false, roles },
    externalHarnesses: { broken: { kind: 'claude', args: ['--model', 'opus', '--effort'] } },
  });
  await assert.rejects(run('coding'), /coding/);
  await assert.rejects(run('debug'), /debug/);
  await assert.rejects(run('writing'), /writing/);
  await assert.rejects(run('design', '--model', 'other'), /other/);
  await assert.rejects(run('general'), /general/);
  await assert.rejects(run('bad_slug'), /specialty/);
  await assert.rejects(run('lead'), /lead/);
  atomicJson(teamsSettingsFile(home), { specialists: { mode: 'tiers', balance: false, roles } });
  await assert.rejects(run('design'), /specialists mode/i);
  assert.deepEqual(readdirSync(runtime), ['lock-holder.json']);
});

test('without --engine, --model and --effort are the tier\'s', () => {
  const chosen = parseArguments(['session', '--tier', 'mid', '--model', 'carbon', '--replaces', 'hobkin-a-0001']);
  assert.deepEqual([chosen.tier, chosen.model, chosen.replaces, chosen.selection], ['mid', 'carbon', 'hobkin-a-0001', undefined]);
  assert.deepEqual(parseArguments(['session', '--engine', 'claude', '--model', 'opus', '--effort', 'high']).selection, { engine: 'claude', model: 'opus', effort: 'high' });
});
