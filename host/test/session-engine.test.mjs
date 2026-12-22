import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { HobkinApplication } from 'hobkin/src/cli/application.mjs';
import { atomicJson, initialize } from 'hobkin/src/cli/config.mjs';
import { readEvents } from 'hobkin/src/cli/events.mjs';
import { closeKept, runHarness as piRunHarness } from 'hobkin/src/cli/harnesses.mjs';
import { main } from 'hobkin/src/cli/main.mjs';
import { sessionsToWake } from 'hobkin/src/cli/session-log.mjs';
import { fakePi } from '../../packages/hobkin/test/helpers/pi-session.mjs';
import { CLAUDE_CODE_DEFAULTS } from '../../shared/protocol/claude-code.ts';
import { ANTIGRAVITY_DEFAULTS } from '../../shared/protocol/antigravity.ts';
import { agentHarness } from '../src/claude-code/agents.ts';
import { resolveKeptSessionEngine, routeHarness } from '../src/claude-code/route.ts';
import { ClaudeRuns } from '../src/claude-code/runs.ts';

// No account or real model. Record the native argv, await a steering message, then report a model different from the alias.
const standIn = `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const value = flag => args[args.indexOf(flag) + 1];
const session_id = value('--session-id');
let started = false;
for await (const line of console) {
  const input = JSON.parse(line);
  if (input.type !== 'user') continue;
  if (!started) {
    appendFileSync('launches', JSON.stringify([value('--model'), value('--effort'), value('--permission-mode'), process.env.HOBKIN_CANVAS_RUN]) + '\\n');
    started = true;
  } else {
    console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id, model: 'observed-model' }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id, result: 'Useful: Fixture finished.' }));
  }
}`;

const pin = ['--engine', 'claude', '--model', 'fable', '--effort', 'xhigh'];

test('one owned high job pins Claude without changing high=Astra, its permissions, or its parent wake', { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-session-choice-'));
  const claude = join(root, 'claude');
  let app;
  try {
    const config = initialize(root, { cwd: root });
    config.main.model = 'fixture/local';
    config.tiers = { high: { model: 'openai-codex/gpt-6-astra', effort: 'high' } };
    atomicJson(join(root, 'config.json'), config);
    writeFileSync(claude, standIn, { mode: 0o700 });
    const rows = new ClaudeRuns();
    const native = await agentHarness({ settings: () => ({ ...CLAUDE_CODE_DEFAULTS, permissions: 'ask' }), findClaude: () => claude,
      ask: async () => null, runs: rows }, async id => Object.values((await app.runtime.state()).runs).find(run => run.harnessId === id));
    const ordinary = [];
    let ready = Promise.withResolvers();
    app = await HobkinApplication.open(root, {
      fetch: () => { throw Error('Fixture has no network'); },
      createMain: fakePi(root).createMain, intervalMs: 60_000, claudeSessionPins: true,
      runHarness: (request, options) => {
        if (request.harness !== 'pi') return native(request, { ...options, onReady(send) { options.onReady(send); ready.resolve(); } });
        if (request.env?.HOBKIN_CANVAS_RUN?.startsWith('session:')) ordinary.push([request.model, request.effort]);
        return Promise.resolve({ status: 'completed', text: 'Tier job finished.', cost: null });
      },
    });
    const queue = async flags => {
      let json = '';
      await main(['session', '--home', root, '--cwd', root, '--tier', 'high', ...flags], { write: s => { json += s; } },
        { env: {}, input: Readable.from(['Check the fixture.']) });
      return JSON.parse(json);
    };
    const pinned = await queue([...pin, '--wake']);
    const id = `session:${pinned.name}`;
    const tick = app.tickSessions();
    await Promise.race([ready.promise, tick.then(() => { throw Error('No native runner admitted'); })]);
    const live = rows.mark(await app.refresh()).runs.find(run => run.id === id);
    assert.deepEqual([live.state, live.onClaudeCode, live.model, live.effort], ['running', true, undefined, undefined]);
    await app.runner.messageCheck({ scheduleId: `session.${pinned.name}`, runId: id, message: 'Finish now.' });
    await tick;
    const run = (await app.runtime.state()).runs[id];
    assert.equal(run.status, 'completed', run.result?.error);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'launches'), 'utf8')), ['fable', 'xhigh', 'default', id]);
    assert.equal(run.model, undefined, 'the pin is not an observed model');
    assert.deepEqual([run.result.model, run.result.effort, run.performance.effort], ['claude-code/observed-model', undefined, null]);
    const [shown] = rows.mark({ runs: [run] }).runs;
    assert.deepEqual([shown.model, shown.effort], ['claude-code/observed-model', undefined]);
    assert.equal(readFileSync(pinned.report, 'utf8'), 'Useful: Fixture finished.');
    assert.deepEqual(sessionsToWake(root).map(s => s.name), [pinned.name]);

    ready = Promise.withResolvers();
    const stopped = await queue([...pin, '--wake']);
    const ending = app.tickSessions();
    await Promise.race([ready.promise, ending.then(() => { throw Error('No native runner to stop'); })]);
    assert.equal(await app.runner.kill(`session:${stopped.name}`, { source: 'user', reason: 'Stop the fixture.' }), true);
    await ending;
    const cutOff = (await app.runtime.state()).runs[`session:${stopped.name}`];
    assert.deepEqual([cutOff.status, cutOff.result.model, cutOff.result.effort], ['interrupted', undefined, undefined]);
    assert.equal(sessionsToWake(root).find(s => s.name === stopped.name).stopRunId, cutOff.id);

    await queue([]);
    await app.tickSessions();
    assert.deepEqual(ordinary, [['openai-codex/gpt-6-astra', 'high']]);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'config.json'))).tiers, config.tiers);
    await app.close();
    app = null;
    await assert.rejects(queue(pin), /host.*activate/i, 'a stale host receipt must not accept new pins');
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// Fake Pi RPC process that records argv (--model, --thinking), clamps "max" -> "xhigh" to simulate model limits,
// and records whether any prompt command ever arrived.
const fakePiRpcProgram = logFile => `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const arg = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const modelArg = arg('--model') ?? 'fixture/neon';
const [provider, id] = modelArg.split('/');
const requestedThinking = arg('--thinking');
const effectiveThinking = requestedThinking === 'max' ? 'xhigh' : requestedThinking;
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ event: 'spawn', model: modelArg, requestedThinking, effectiveThinking }) + '\\n');
let input = '';
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  let nl;
  while ((nl = input.indexOf('\\n')) >= 0) {
    const cmd = JSON.parse(input.slice(0, nl));
    input = input.slice(nl + 1);
    const reply = data => send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data });
    if (cmd.type === 'get_state') {
      reply({ sessionId: 'pi-eff-session', thinkingLevel: effectiveThinking, model: { provider, id }, autoCompactionEnabled: true });
    } else if (cmd.type === 'get_session_stats') {
      reply({ sessionId: 'pi-eff-session', cost: 0.01, tokens: { input: 5, output: 3 } });
    } else if (cmd.type === 'get_commands') {
      reply({ commands: [] });
    } else if (cmd.type === 'prompt') {
      appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ event: 'prompt', model: modelArg, effectiveThinking }) + '\\n');
      reply({ disposition: 'started' });
      send({ type: 'agent_start' });
      send({ type: 'message_end', message: { role: 'assistant', provider, model: id, timestamp: Date.now(), stopReason: 'stop', content: [{ type: 'text', text: 'Useful: Ran ' + modelArg + ' at ' + effectiveThinking }], usage: { input: 5, output: 3 } } });
      send({ type: 'agent_end', messages: [] });
      send({ type: 'agent_settled' });
    }
  }
});
`;

test('per-job Pi effort overrides flow through ordinary and durable delegations, expose requested vs effective evidence, reject clamps without fallback, and leave defaults and chat untouched', { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-session-effort-e2e-'));
  const logFile = join(root, 'pi-rpc.jsonl');
  const scriptFile = join(root, 'fake-pi.mjs');
  writeFileSync(scriptFile, fakePiRpcProgram(logFile));
  const readLog = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  let app;
  const openedSessionFiles = new Set();
  try {
    const config = initialize(root, { cwd: root });
    config.main.model = 'fixture/local';
    config.main.effort = 'xhigh';
    config.tiers = {
      mid: { model: 'fixture/neon', effort: 'medium' },
      high: { model: 'fixture/neon', effort: 'xhigh' },
    };
    atomicJson(join(root, 'config.json'), config);
    const savedConfigBefore = readFileSync(join(root, 'config.json'), 'utf8');

    const spawnProcess = (_command, args, options) => spawn(process.execPath, [scriptFile, ...args], options);
    const open = () => HobkinApplication.open(root, {
      fetch: () => { throw Error('Fixture has no network'); },
      createMain: fakePi(root).createMain,
      intervalMs: 60_000,
      runHarness: (request, options) => {
        if (request.sessionFile) openedSessionFiles.add(request.sessionFile);
        return piRunHarness({ ...request, untilDone: false }, { ...options, spawnProcess });
      },
    });
    app = await open();
    const queue = async flags => {
      let json = '';
      await main(['session', '--home', root, '--cwd', root, '--approved', ...flags], { write: s => { json += s; } },
        { env: {}, input: Readable.from(['Check effort override.']) });
      return JSON.parse(json);
    };

    // 1. Ordinary Pi job lowered: high tier (default xhigh) overridden to high.
    const lowered = await queue(['--tier', 'high', '--effort', 'high', '--wake', '--title', 'Lower high']);
    assert.equal(lowered.requestedEffort, 'high');
    await app.tickSessions();
    const loweredRun = (await app.runtime.state()).runs[`session:${lowered.name}`];
    assert.equal(loweredRun.status, 'completed', loweredRun.result?.error);
    assert.deepEqual([loweredRun.tier, loweredRun.model, loweredRun.requestedEffort, loweredRun.effectiveEffort], ['high', 'fixture/neon', 'high', 'high']);
    assert.deepEqual([loweredRun.result.requestedEffort, loweredRun.result.effectiveEffort, loweredRun.result.performance.requestedEffort, loweredRun.result.performance.effort], ['high', 'high', 'high', 'high']);
    const loweredWake = sessionsToWake(root).find(item => item.name === lowered.name);
    assert.deepEqual([loweredWake.requestedEffort, loweredWake.effectiveEffort], ['high', 'high']);
    const loweredEvent = readEvents(root).find(event => event.type === 'run_finished' && event.id === `session:${lowered.name}`);
    assert.deepEqual([loweredEvent.requestedEffort, loweredEvent.effectiveEffort, loweredEvent.effort], ['high', 'high', 'high']);

    // 2. Ordinary Pi job raised: mid tier (default medium) overridden to xhigh.
    const raised = await queue(['--tier', 'mid', '--effort', 'xhigh', '--wake', '--title', 'Raise mid']);
    assert.equal(raised.requestedEffort, 'xhigh');
    await app.tickSessions();
    const raisedRun = (await app.runtime.state()).runs[`session:${raised.name}`];
    assert.equal(raisedRun.status, 'completed', raisedRun.result?.error);
    assert.deepEqual([raisedRun.tier, raisedRun.model, raisedRun.requestedEffort, raisedRun.effectiveEffort], ['mid', 'fixture/neon', 'xhigh', 'xhigh']);

    // 3. Runtime clamp rejection (requested max, Pi clamps to xhigh): fails before prompt submission with honest evidence.
    const promptsBeforeClamp = readLog().filter(entry => entry.event === 'prompt').length;
    const clamped = await queue(['--tier', 'high', '--effort', 'max', '--wake', '--title', 'Clamped max']);
    await app.tickSessions();
    const clampedRun = (await app.runtime.state()).runs[`session:${clamped.name}`];
    assert.equal(clampedRun.status, 'failed');
    assert.equal(readLog().filter(entry => entry.event === 'prompt').length, promptsBeforeClamp, 'zero prompts submitted when runtime clamps');
    assert.deepEqual([clampedRun.requestedEffort, clampedRun.effectiveEffort], ['max', 'xhigh']);
    assert.deepEqual([clampedRun.result.requestedEffort, clampedRun.result.effectiveEffort], ['max', 'xhigh']);
    assert.match(clampedRun.result.error, /requested effort \(max; effective: xhigh\)/);
    const clampedWake = sessionsToWake(root).find(item => item.name === clamped.name);
    assert.deepEqual([clampedWake.outcome, clampedWake.requestedEffort, clampedWake.effectiveEffort], ['failed', 'max', 'xhigh']);

    // 4. Durable Pi delegation (--keep --tier high --effort high): runs at high across turns and survives restart.
    const durable = await queue(['--tier', 'high', '--effort', 'high', '--keep', '--title', 'Durable lower']);
    assert.equal(durable.requestedEffort, 'high');
    await app.tickSessions();
    await app.hobkins.idle();
    const durableSummary = (await app.refresh()).hobkins.find(item => item.title === 'Durable lower');
    assert.deepEqual(durableSummary.engine, { kind: 'tier', tier: 'high', effort: 'high' });
    const durableRead1 = await app.hobkins.read(durableSummary.id);
    assert.deepEqual([durableRead1.turns[0].status, durableRead1.turns[0].requestedEffort, durableRead1.turns[0].effectiveEffort], ['completed', 'high', 'high']);

    // Second turn on the same durable hobkin retains the overridden effort.
    await app.hobkins.say(durableSummary.id, { text: 'Second turn.' });
    await app.hobkins.idle();
    const durableRead2 = await app.hobkins.read(durableSummary.id);
    assert.deepEqual([durableRead2.turns[1].status, durableRead2.turns[1].requestedEffort, durableRead2.turns[1].effectiveEffort], ['completed', 'high', 'high']);

    // Durable Pi delegation with runtime-clamped effort (max -> xhigh) fails before prompt submission.
    const promptsBeforeDurableClamp = readLog().filter(entry => entry.event === 'prompt').length;
    await queue(['--tier', 'high', '--effort', 'max', '--keep', '--title', 'Durable clamped']);
    await app.tickSessions();
    await app.hobkins.idle();
    const clampedDurable = (await app.refresh()).hobkins.find(item => item.title === 'Durable clamped');
    const clampedDurableRead = await app.hobkins.read(clampedDurable.id);
    assert.equal(readLog().filter(entry => entry.event === 'prompt').length, promptsBeforeDurableClamp, 'durable turn must not submit prompt on clamp');
    assert.deepEqual([clampedDurableRead.turns[0].status, clampedDurableRead.turns[0].requestedEffort, clampedDurableRead.turns[0].effectiveEffort], ['failed', 'max', 'xhigh']);

    // 5. Unchanged defaults: ordinary and durable jobs without --effort still use tier default (high -> xhigh).
    const defaultJob = await queue(['--tier', 'high', '--title', 'Default high']);
    await queue(['--tier', 'high', '--keep', '--title', 'Default durable']);
    await app.tickSessions();
    await app.hobkins.idle();
    const defaultRun = (await app.runtime.state()).runs[`session:${defaultJob.name}`];
    assert.deepEqual([defaultRun.status, defaultRun.requestedEffort, defaultRun.effectiveEffort], ['completed', 'xhigh', 'xhigh']);
    const defaultDurable = (await app.refresh()).hobkins.find(item => item.title === 'Default durable');
    assert.deepEqual(defaultDurable.engine, { kind: 'tier', tier: 'high' });
    const defaultDurableRead = await app.hobkins.read(defaultDurable.id);
    assert.deepEqual([defaultDurableRead.turns[0].status, defaultDurableRead.turns[0].requestedEffort, defaultDurableRead.turns[0].effectiveEffort], ['completed', 'xhigh', 'xhigh']);

    // 6. Persistent tiers, config.json, and current chat remain completely untouched; durable override survives restart.
    assert.equal(readFileSync(join(root, 'config.json'), 'utf8'), savedConfigBefore);
    assert.equal(app.runtime.main.thinkingLevel, 'xhigh');
    await app.close();
    app = await open();
    const reopened = (await app.refresh()).hobkins.find(item => item.id === durableSummary.id);
    assert.deepEqual(reopened.engine, { kind: 'tier', tier: 'high', effort: 'high' });
  } finally {
    await app?.close();
    for (const file of openedSessionFiles) await closeKept(file);
    rmSync(root, { recursive: true, force: true });
  }
});

test('kept sessions follow Antigravity tier overrides, honor explicit --engine antigravity (with and without --keep), and fail closed if agy is missing', { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-session-agy-'));
  let app;
  let agyBinary = '/fake/agy';
  const agyRuns = [];
  const piRuns = [];
  try {
    const config = initialize(root, { cwd: root });
    config.main.model = 'fixture/local';
    config.tiers = {
      mid: { model: 'fixture/mid', effort: 'medium' },
      high: { model: 'google-ai-ultra/gemini-4-neon', effort: 'xhigh' },
    };
    atomicJson(join(root, 'config.json'), config);

    const hooks = {
      settings: () => ({ ...CLAUDE_CODE_DEFAULTS, tiers: {} }),
      findClaude: () => null,
      antigravity: {
        settings: () => ({ ...ANTIGRAVITY_DEFAULTS, tiers: { high: { model: 'gemini-4-neon', effort: 'xhigh' } } }),
        findAgy: () => agyBinary,
      },
    };
    const routed = routeHarness({
      pi: async request => {
        if (request.purpose === 'durable' || request.env?.HOBKIN_CANVAS_RUN?.startsWith('session:')) piRuns.push(request);
        return { status: 'completed', text: 'Pi finished.', cost: null };
      },
      claude: async () => { throw Error('Unexpected Claude call'); },
      settings: hooks.settings,
      findClaude: hooks.findClaude,
      runFor: async id => Object.values((await app.runtime.state()).runs).find(run => run.harnessId === id),
      directions: () => '',
      antigravity: {
        settings: hooks.antigravity.settings,
        findAgy: hooks.antigravity.findAgy,
        directions: () => '',
        run: async (request, _options, launch) => {
          agyRuns.push({
            harness: request.harness,
            purpose: request.purpose,
            durable: launch.durable ?? false,
            model: launch.settings.model,
            effort: launch.settings.effort,
          });
          return {
            id: request.id,
            harness: 'antigravity',
            status: 'completed',
            text: 'Useful: Ran on Antigravity.',
            cost: null,
            model: `antigravity/${launch.settings.model}`,
            effort: launch.settings.effort,
            sessionId: 'agy-session-1',
            freshSession: true,
          };
        },
      },
    });

    app = await HobkinApplication.open(root, {
      fetch: () => { throw Error('Fixture has no network'); },
      createMain: fakePi(root).createMain,
      intervalMs: 60_000,
      claudeSessionPins: true,
      sessionEnginePins: true,
      resolveKeptEngine: input => resolveKeptSessionEngine(hooks, input),
      runHarness: routed,
    });

    const queue = async flags => {
      let json = '';
      await main(['session', '--home', root, '--cwd', root, '--approved', ...flags], { write: s => { json += s; } },
        { env: {}, input: Readable.from(['Work on Adjustable Blur.']) });
      return JSON.parse(json);
    };

    // 1. `hobkin session --tier high --keep` resolves the `high -> antigravity` tier override instead of starting Pi.
    await queue(['--tier', 'high', '--keep', '--title', 'Kept High Tier']);
    await app.tickSessions();
    await app.hobkins.idle();
    const keptTier = (await app.refresh()).hobkins.find(item => item.title === 'Kept High Tier');
    assert.deepEqual(keptTier.engine, { kind: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh', tier: 'high' });
    assert.equal(piRuns.length, 0, 'kept high-tier session must never silently fall back to Pi');
    assert.deepEqual(agyRuns.at(-1), { harness: 'antigravity', purpose: 'durable', durable: true, model: 'gemini-4-neon', effort: 'xhigh' });

    // 2. Explicit `hobkin session --engine antigravity --keep` (without --tier) starts a durable Antigravity hobkin.
    await queue(['--engine', 'antigravity', '--keep', '--title', 'Explicit Agy Kept']);
    await app.tickSessions();
    await app.hobkins.idle();
    const explicitKept = (await app.refresh()).hobkins.find(item => item.title === 'Explicit Agy Kept');
    assert.deepEqual(explicitKept.engine, { kind: 'antigravity' });
    assert.equal(agyRuns.at(-1).durable, true);

    // 3. Explicit `hobkin session --engine antigravity --model gemini-4-neon --effort high --wake` runs an ordinary job on Antigravity.
    const agyJob = await queue(['--engine', 'antigravity', '--model', 'gemini-4-neon', '--effort', 'high', '--wake', '--title', 'Explicit Agy Job']);
    await app.tickSessions();
    assert.equal(readFileSync(agyJob.report, 'utf8'), 'Useful: Ran on Antigravity.');
    assert.deepEqual(agyRuns.at(-1), { harness: 'antigravity', purpose: undefined, durable: false, model: 'gemini-4-neon', effort: 'high' });

    // 4. When `agy` is missing, `hobkin session --tier high --keep` fails closed without starting a Pi durable hobkin.
    agyBinary = null;
    const missingAgy = await queue(['--tier', 'high', '--keep', '--title', 'Missing Agy']);
    await app.tickSessions();
    await app.hobkins.idle();
    assert.equal((await app.refresh()).hobkins.some(item => item.title === 'Missing Agy'), false);
    assert.equal(piRuns.length, 0, 'missing agy must never fall back to Pi');
    assert.match(readFileSync(join(root, 'runtime', 'handoffs', `${missingAgy.name}.report.md`), 'utf8'), /Antigravity CLI is not installed/);
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('each job runs on the model of its tier the agent named, whatever engine the tier itself is sent to, and the choice is kept', { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-tier-models-'));
  const teamsHome = mkdtempSync(join(tmpdir(), 'hobkin-tier-models-home-'));
  let app;
  const ran = [];
  try {
    const config = initialize(root, { cwd: root });
    config.main.model = 'fixture/local';
    config.tiers = { mid: { model: 'openai-codex/gpt-6.2-sol', effort: 'medium' } };
    atomicJson(join(root, 'config.json'), config);
    // The whole tier is sent to Claude Code, and the shared list adds one model on Pi and one on Antigravity CLI.
    const claudeSettings = { ...CLAUDE_CODE_DEFAULTS, tiers: { mid: { model: 'sonnet', effort: 'medium' } } };
    atomicJson(join(root, 'client', 'claude-code.json'), claudeSettings);
    atomicJson(join(teamsHome, '.pi', 'agent', 'pi-extended-teams', 'settings.json'), {
      tiers: { mid: [{ model: 'private/large', thinking: 'high' }, { harness: 'carbon' }] },
      externalHarnesses: { carbon: { kind: 'agy', args: ['--model', 'gemini-4-carbon', '--effort', 'high'] } },
    });
    const finished = (request, model) => ({ id: request.id, harness: request.harness, status: 'completed', text: 'Useful: Done.', cost: null, model, sessionId: 's', freshSession: true, usage: { input: 5, output: 3 } });
    const hooks = {
      settings: () => claudeSettings,
      findClaude: () => '/fixture/claude',
      antigravity: { settings: () => ({ ...ANTIGRAVITY_DEFAULTS, tiers: {} }), findAgy: () => '/fixture/agy', directions: () => '' },
    };
    const routed = routeHarness({
      ...hooks,
      directions: () => '',
      runFor: async id => Object.values((await app.runtime.state()).runs).find(run => run.harnessId === id),
      pi: async request => {
        if (request.env?.HOBKIN_CANVAS_RUN?.startsWith('session:')) ran.push(['pi', request.model, request.effort]);
        return finished(request, request.model);
      },
      claude: async (request, _options, launch) => {
        ran.push(['claude', launch.settings.model, launch.settings.effort]);
        return finished(request, `claude-code/${launch.settings.model}`);
      },
      antigravity: { ...hooks.antigravity, run: async (request, _options, launch) => {
        ran.push(['antigravity', launch.settings.model, launch.settings.effort]);
        return finished(request, `antigravity/${launch.settings.model}`);
      } },
    });
    app = await HobkinApplication.open(root, {
      fetch: () => { throw Error('Fixture has no network'); },
      createMain: fakePi(root).createMain, intervalMs: 60_000, claudeSessionPins: true, sessionEnginePins: true, teamsHome,
      resolveKeptEngine: input => resolveKeptSessionEngine(hooks, input), runHarness: routed,
    });
    const job = async (...flags) => {
      let json = '';
      await main(['session', '--home', root, '--cwd', root, '--approved', '--tier', 'mid', '--title', 'Private name', ...flags], { write: s => { json += s; } },
        { env: {}, input: Readable.from(['Check the fixture.']) });
      await app.tickSessions();
      return JSON.parse(json);
    };

    await job();
    const large = await job('--model', 'large');
    const carbon = await job('--model', 'carbon', '--replaces', large.name);
    assert.deepEqual(ran, [['claude', 'sonnet', 'medium'], ['pi', 'private/large', 'high'], ['antigravity', 'gemini-4-carbon', 'high']]);
    assert.equal(readFileSync(carbon.report, 'utf8'), 'Useful: Done.');

    const kept = async (model, title) => {
      await job('--keep', '--model', model, '--title', title);
      await app.hobkins.idle();
      return (await app.refresh()).hobkins.find(item => item.title === title).engine;
    };
    assert.deepEqual(await kept('large', 'Kept on Pi'), { kind: 'pi', model: 'private/large', effort: 'high' });

    const folder = join(teamsHome, '.pi', 'agent', 'pi-extended-teams', 'choices');
    const saved = readdirSync(folder).map(file => readFileSync(join(folder, file), 'utf8')).join('');
    const rows = saved.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => [row.type, row.tier, row.model, row.ended]), [
      ['job', 'mid', 'claude/sonnet', 'finished'], ['job', 'mid', 'private/large', 'finished'],
      ['replaced', undefined, undefined, undefined], ['job', 'mid', 'agy/gemini-4-carbon', 'finished'],
    ]);
    assert.equal(rows[2].id, rows[1].id);
    assert.doesNotMatch(saved, /private name|private-name|check the fixture/i, 'no title, folder or prompt is kept');
    assert.equal(saved.includes(root), false);
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(teamsHome, { recursive: true, force: true });
  }
});
