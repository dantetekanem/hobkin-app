import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { buildInvocation, namingExtensions, runHarness } from '../src/cli/harnesses.mjs';
import { BRIDGE } from '../src/cli/bridge.mjs';
import { drawCanvas, readCanvases, showPage } from '../src/cli/canvas.mjs';
import { createDoneTool, doneExtension } from '../src/cli/done-extension.mjs';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { HobkinApplication } from '../src/cli/application.mjs';
import { startSession } from '../src/cli/session.mjs';
import { recordSessionStart, sessionsToWake } from '../src/cli/session-log.mjs';
import { readReport } from '../src/cli/reports.mjs';
import { fileURLToPath } from 'node:url';
import { branched, commit, git, repository, withOrigin } from './helpers/work-fixture.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const id = 'f094b0ba-036c-4abc-9198-745fd1226765';
const ASKED = 'Which branch should the fix go on?';
const CUT_OFF = /^This job was cut off when Hobkin closed or restarted, before its agent said it was done\./;
// The report's editor and its short version are runs of their own, and these tests leave them out.
const notHere = { status: 'failed', cost: null, error: 'Not in this test.' };

function request(t, extra = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-until-done-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return {
    id,
    harness: 'pi',
    cwd,
    model: null,
    effort: 'medium',
    prompt: 'Fix the totals.',
    sessionFile: join(cwd, 'job.jsonl'),
    ...extra,
  };
}

/** A job's request as Hobkin names its extensions: it lives until its agent calls `hobkin_done`. */
const living = (t, extra = {}) => request(t, { untilDone: true, extensions: [doneExtension], ...extra });

/**
 * A fake Pi on RPC. `body` runs on each prompt, with `prompts` counting them and `message` the words it was given;
 * `done(report, then)` calls `hobkin_done` over the bridge and hands `then` the host's answer.
 */
const rpc = (body, model = { provider: 'test', id: 'model' }) => `
let input = '';
let prompts = 0;
const answers = new Map();
const send = event => process.stdout.write(JSON.stringify(event) + '\\n');
const say = (text, stopReason = 'stop') => send({ type: 'message_end', message: { role: 'assistant', stopReason, content: [{ type: 'text', text }] } });
const settled = () => send({ type: 'agent_settled' });
const done = (report, then) => {
  const id = 'done-' + answers.size;
  answers.set(id, then);
  send({ type: 'extension_ui_request', id, method: 'input', title: ${JSON.stringify(BRIDGE)}, placeholder: JSON.stringify({ op: 'done', report }) });
};
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  let end;
  while ((end = input.indexOf('\\n')) >= 0) {
    const cmd = JSON.parse(input.slice(0, end));
    input = input.slice(end + 1);
    const reply = data => send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data });
    if (cmd.type === 'get_state') reply({ sessionId: 'pi-job', thinkingLevel: 'medium', model: ${JSON.stringify(model)} });
    else if (cmd.type === 'get_session_stats') reply({ sessionId: 'pi-job', cost: 0.25 });
    else if (cmd.type === 'extension_ui_response') { const then = answers.get(cmd.id); answers.delete(cmd.id); then?.(JSON.parse(cmd.value)); }
    else if (cmd.type === 'prompt') {
      reply({ disposition: 'started' });
      prompts++;
      const message = cmd.message;
      send({ type: 'agent_start' });
      ${body}
    } else reply();
  }
});
`;
const fake = (program, pids = []) => (_command, _args, options) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', program], options);
  pids.push(child.pid);
  return child;
};
const gone = pid => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};
async function until(check, ms = 4000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw Error('Timed out waiting.');
    await wait(5);
  }
}

/** Pi's own extensions for these tests: an empty folder of the user's, so nothing of this Mac's Pi loads. */
function isolatedPi(t) {
  const agentDir = mkdtempSync(join(tmpdir(), 'hobkin-agent-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(agentDir, { recursive: true, force: true });
  });
}

/** A temporary home whose main chat is a fake Pi. The home goes once every app opened on it has closed. */
function home(t, { concurrency, now, launcher } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-until-done-home-')));
  const opened = [];
  t.after(async () => {
    await Promise.all(opened.map(app => app.close()));
    rmSync(root, { recursive: true, force: true });
  });

  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  config.main.model = 'fixture/local';
  config.background.model = 'fixture/check';
  if (concurrency) config.concurrency = concurrency;
  if (launcher) config.launcher = launcher;
  atomicJson(join(root, 'config.json'), config);

  const main = fakePi(root);
  const open = async options => {
    const app = await HobkinApplication.open(root, {
      // The main chat is the fake Pi itself, never started through a configured launcher.
      createMain: mainOptions => main.createMain({ ...mainOptions, config: { ...mainOptions.config, launcher: undefined } }),
      intervalMs: 60000,
      runHarness: async () => notHere,
      ...(now ? { now } : {}),
      ...options,
    });
    opened.push(app);
    return app;
  };
  return { root, open };
}

const fixTotals = (h, extra = {}) => startSession({ root: h.root, title: 'Fix totals', brief: 'Fix the totals.', cwd: h.root, approved: true, tier: 'mid', ...extra });

/** A harness start that takes messages, keeping each in `heard`, and ends interrupted when it is stopped, saying `said`. */
function heldCall(calls, request, options, said = '') {
  const call = { request, options, heard: [], end: Promise.withResolvers() };
  const stopped = () => call.end.resolve({ status: 'interrupted', text: said, error: 'Harness cancelled.', cost: null });
  request.signal?.addEventListener('abort', stopped, { once: true });
  options?.onReady?.(async message => {
    call.heard.push(message);
    return { disposition: 'started' };
  });
  calls.push(call);
  return call.end.promise;
}
/** Sessions run as held calls kept in `calls`, saying `said` when stopped. Other runs are left out. */
const sessionCalls = (calls, said) => async (request, options) => (request.purpose ? notHere : heldCall(calls, request, options, said));

/** Hobkin's own harness for sessions, extensions named, on a fake Pi that runs `program`. Other runs are left out. */
const sessionsOn = (program, pids) => (request, options) => {
  if (request.purpose) return Promise.resolve(notHere);
  return namingExtensions(runHarness)(request, { ...options, spawnProcess: fake(program, pids) });
};

const wakesOf = app => app.runtime.messages()
  .filter(message => message.role === 'user' && typeof message.content === 'string')
  .map(message => message.content)
  .filter(text => text.startsWith('<hobkin-wake>'));

test('a job that lives until it is done outlives its turn, idle and taking messages, and ends on hobkin_done with its report', { timeout: 8000 }, async t => {
  const pids = [];
  const program = rpc(`
    if (prompts === 1) { say(${JSON.stringify(ASKED)}); settled(); }
    else done('Useful: The totals add up again, on fix-totals, merged into main.', () => { say('Ending.'); settled(); });
  `);
  const idle = [];
  let woken = 0;
  let tell;

  const ran = runHarness(living(t), {
    spawnProcess: fake(program, pids),
    onReady: send => { tell = send; },
    onIdle: said => idle.push(said),
    onWoken: () => { woken++; },
  });
  await until(() => idle.length === 1);
  await wait(50);

  assert.deepEqual(idle, [ASKED], 'its turn ended and it says so with its reply');
  assert.equal(gone(pids[0]), false, 'its process stays up');

  await tell('Put it on fix-totals.');
  const result = await ran;

  assert.equal(woken, 1, 'the message started a turn on it');
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Useful: The totals add up again, on fix-totals, merged into main.', 'its report is the one hobkin_done gave');
  await until(() => gone(pids[0]));
});

test("a job started through a configured launcher is given hobkin_done and its own prompt beside the launcher's extensions", t => {
  const launcher = { command: ['fake-launcher', 'pi'] };
  const { command, args } = buildInvocation(request(t, { launcher, untilDone: true, schedules: true }));

  assert.deepEqual([command, args[0]], ['fake-launcher', 'pi']);
  assert.equal(args[args.indexOf(doneExtension) - 1], '--extension', 'hobkin_done is loaded');
  assert.equal(args.includes('--no-extensions'), false, "the launcher's Pi keeps the extensions it finds itself");
  assert.ok(args.join('\n').includes(readFileSync(new URL('../src/prompts/session-job.md', import.meta.url), 'utf8')));
  const notLiving = buildInvocation(request(t, { launcher }));
  assert.equal(notLiving.args.includes(doneExtension), false, 'a run not asked to live until done is not');
});

test('a session job started through a configured launcher that asks lives on, hears the answer and ends with the report hobkin_done gave', { timeout: 20000 }, async t => {
  const h = home(t, { launcher: { command: ['fake-launcher', 'pi'] } });
  const pids = [];
  const program = rpc(`
    if (prompts === 1) { say(${JSON.stringify(ASKED)}); settled(); }
    else done('Useful: Fixed on fix-totals.', () => { say('Ending.'); settled(); });
  `, { provider: 'fixture', id: 'local' });
  // Hobkin's own harness, as the app starts it through the launcher: Pi's extensions are the launcher's to find.
  const throughLauncher = (request, options) => {
    if (request.purpose) return Promise.resolve(notHere);
    return runHarness(request, { ...options, spawnProcess: fake(program, pids) });
  };
  const app = await h.open({ runHarness: throughLauncher });
  const started = await fixTotals(h);
  const id = `session:${started.name}`;
  const status = async () => (await app.runtime.state()).runs[id].status;

  void app.tickSessions();
  await until(() => app.runner.idle.has(id));

  assert.equal(await status(), 'running', 'its turn asked and it lives on');
  assert.equal(gone(pids[0]), false);
  await app.runner.messageCheck({ scheduleId: `session.${started.name}`, message: 'Put it on fix-totals.' });
  await until(async () => (await status()) !== 'running');
  const run = (await app.runtime.state()).runs[id];
  assert.equal(run.status, 'completed');
  assert.equal(run.result.text, 'Useful: Fixed on fix-totals.');
});

test('a stop ends a living job while it sits idle', { timeout: 8000 }, async t => {
  const controller = new AbortController();
  const idle = [];
  const ran = runHarness(living(t, { signal: controller.signal }), {
    spawnProcess: fake(rpc(`say('Waiting on you: which folder?'); settled();`)),
    onIdle: said => idle.push(said),
  });
  await until(() => idle.length === 1);

  controller.abort();

  assert.equal((await ran).status, 'interrupted');
});

test('a living job never ends as waiting on a live schedule: its turn ends and it stays up', { timeout: 8000 }, async t => {
  const controller = new AbortController();
  const idle = [];
  const schedules = {
    make: () => ({ text: 'Scheduled.' }),
    manage: () => ({}),
    liveUntil: () => Date.now() + 3600000,
  };
  const ran = runHarness(living(t, { waits: 0, schedules: true, signal: controller.signal }), {
    spawnProcess: fake(rpc(`say('Watching CI.'); settled();`)),
    schedules,
    onIdle: said => idle.push(said),
  });
  await until(() => idle.length === 1);

  controller.abort();

  assert.equal((await ran).status, 'interrupted', 'it was still alive, not waiting');
});

test('hobkin_done is refused without a report and while agents are out, and the job goes on', { timeout: 8000 }, async t => {
  // The agent calls hobkin_done with no report, then with its agent still out, then once that agent has reported.
  const program = rpc(`
    send({ type: 'tool_execution_end', toolName: 'spawn_agent', isError: false, result: { content: [], details: { name: 'reader' } } });
    done('  ', blank => done('Useful: Read it all.', early => {
      send({ type: 'message_end', message: { role: 'custom', customType: 'pi-extended-teams-report', content: 'Agent result.', display: false, details: { name: 'reader' } } });
      done('Useful: The reader found it.', last => {
        process.stdout.write(JSON.stringify({ type: 'answers', answers: [blank, early, last] }) + '\\n');
        say('Ending.');
        settled();
      });
    }));
  `);
  const answers = [];

  const result = await runHarness(living(t), {
    spawnProcess: fake(program),
    onEvent: event => { if (event.type === 'answers') answers.push(...event.answers); },
  });

  const [blank, early, last] = answers;
  assert.equal(answers.length, 3);
  assert.equal(blank.ok, false);
  assert.match(blank.error, /report/);
  assert.equal(early.ok, false);
  assert.match(early.error, /agents are still working/);
  assert.equal(last.ok, true);
  assert.equal(result.text, 'Useful: The reader found it.');
});

test('hobkin_done releases only the teammate confirmed stopped in this session', { timeout: 8000 }, async t => {
  const program = rpc(`
    const tool = (toolName, details, isError = false) => send({ type: 'tool_execution_end', toolName, isError, result: { details } });
    const session = 'session-pi-job';
    tool('spawn_agent', { session, name: 'reader' });
    tool('spawn_agent', { session, name: 'editor' });
    tool('stop_teammate', { session, agentName: 'reader', stopped: true });
    tool('stop_teammate', { session, agentName: 'editor', stopped: false });
    tool('stop_teammate', { session: 'session-other', agentName: 'editor', stopped: true });
    tool('stop_teammate', { session, agentName: 'editor', stopped: true }, true);
    done('Too early.', early => {
      tool('stop_teammate', { session, agentName: 'editor', stopped: true });
      done('Useful: Both helpers stopped.', last => {
        send({ type: 'answers', answers: [early, last] });
        if (!last.ok) process.exit(1);
        say('Ending.'); settled();
      });
    });
  `);
  const answers = [];
  const result = await runHarness(living(t), {
    spawnProcess: fake(program),
    onEvent: event => { if (event.type === 'answers') answers.push(...event.answers); },
  });
  assert.deepEqual(answers.map(answer => answer.ok), [false, true]);
  assert.equal(result.text, 'Useful: Both helpers stopped.');
});

test('a run that is not asked to live until done ends with its turn', async t => {
  const result = await runHarness(request(t), {
    spawnProcess: fake(rpc(`say('Useful: Done in one turn.'); settled();`)),
    onIdle: () => assert.fail('it never sits idle'),
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Useful: Done in one turn.');
});

test('only a job asked to live until done is given hobkin_done', async t => {
  isolatedPi(t);
  const started = [];
  const run = namingExtensions(async job => { started.push(job); });

  await run(request(t, { untilDone: true }));
  await run(request(t));

  const [asked, other] = started.map(job => job.extensions);
  assert.equal(asked.includes(doneExtension), true);
  assert.equal(other.includes(doneExtension), false);
});

test("hobkin_done asks the host over the job's own bridge and answers in the host's words", async () => {
  const asked = [];
  const input = async (title, placeholder) => {
    asked.push([title, JSON.parse(placeholder)]);
    return JSON.stringify({ ok: true, result: { text: 'Hobkin ends this job when this turn ends.' } });
  };

  const answer = await createDoneTool().execute('call', { report: 'Useful: Done.' }, undefined, undefined, { mode: 'rpc', ui: { input } });

  assert.deepEqual(asked, [[BRIDGE, { op: 'done', report: 'Useful: Done.' }]]);
  assert.equal(answer.content[0].text, 'Hobkin ends this job when this turn ends.');
});

test("a living job reads its own short prompt in place of the routines' one, and any other run keeps its own", t => {
  const words = name => readFileSync(new URL(`../src/prompts/${name}.md`, import.meta.url), 'utf8');
  const told = run => buildInvocation(run).args.join('\n');

  assert.ok(told(living(t)).includes(words('session-job')));
  assert.equal(told(living(t)).includes(words('background')), false);
  assert.ok(told(request(t)).includes(words('background')));
  assert.equal(told(request(t, { untilDone: true })).includes(words('session-job')), false, 'not without hobkin_done to end with');
  assert.throws(() => buildInvocation(living(t, { purpose: 'work-do' })), /lives until/);
});

test('a card choice the main agent could not be sent is sent on the next try, once', async t => {
  const app = await home(t).open();
  const send = app.runtime.send.bind(app.runtime);
  app.handOff({ project: 'finboard', item: 'abc123', title: 'Browse older payment installments', branch: 'hobkin/abc123', asked: 'Refresh it.', why: 'work mode is off' });
  app.runtime.send = async () => { throw Error('Wake was not admitted'); };
  await app.tickWakes();
  await wait(0);
  app.runtime.send = send;
  const sent = t.mock.method(app.runtime, 'send');

  await app.tickWakes();
  await app.runtime.idle();
  await app.tickWakes();

  const woken = sent.mock.calls.map(({ arguments: [text] }) => text);
  assert.equal(woken.length, 1);
  assert.match(woken[0], /^<hobkin-wake>\n\{"handOff":\[[\s\S]*Browse older payment installments/);
});

test('a session keeps its browser while idle and closes just its own page when done', async t => {
  const h = home(t);
  const calls = [];
  const app = await h.open({ runHarness: sessionCalls(calls) });
  const { name } = await fixTotals(h);
  const owner = `session-${name}`;
  void app.tickSessions();
  await until(() => calls.length === 1);
  const main = showPage(h.root, 'main', { url: 'https://example.org/' });
  const own = showPage(h.root, owner, { url: 'https://example.org/session' });
  calls[0].options.onIdle(ASKED);
  assert.deepEqual(readCanvases(h.root)[owner], own);
  calls[0].options.onWoken();
  calls[0].end.resolve({ status: 'completed', text: 'Done.', cost: null });
  await app.runtime.idle();
  const pages = readCanvases(h.root);
  assert.equal(pages[owner].open, false);
  assert.deepEqual(pages.main, main);
});

test('restart retires missing and ended browsers but keeps live conversations and saved drawings', async t => {
  const h = home(t);
  const first = await h.open();
  const start = () => first.hobkins.start({ cwd: h.root, engine: { kind: 'tier', tier: 'mid' } });
  const live = await start();
  const preview = await start();
  const ended = await start();
  await first.hobkins.end(ended.id);
  await first.close();
  const main = showPage(h.root, 'main', { url: 'https://example.org/' });
  const kept = showPage(h.root, live.id, { url: 'https://example.org/live' });
  showPage(h.root, preview.id, { url: `http://127.0.0.1:45678/canvas-file/${'a'.repeat(32)}/index.html` });
  const sketch = drawCanvas(h.root, 'session-sketch', { html: '<p>keep me</p>' });
  const missing = 'session-missing';
  for (const id of [ended.id, missing]) showPage(h.root, id, { url: 'https://example.org/orphan' });
  const reopened = await h.open();
  const saved = readCanvases(h.root);
  for (const id of [ended.id, missing, preview.id]) assert.equal(saved[id].open, false, id);
  assert.deepEqual(saved.main, main);
  assert.deepEqual(saved[live.id], kept);
  assert.deepEqual(saved['session-sketch'], sketch);
  await reopened.reset();
  assert.equal(readCanvases(h.root).main.open, false);
  assert.deepEqual(readCanvases(h.root)[live.id], kept);
});

test('a job Hobkin closes on ends its session with a report that says it was cut off, and the chat is woken', async t => {
  const h = home(t);
  const calls = [];
  const app = await h.open({ runHarness: sessionCalls(calls, ASKED) });
  const started = await fixTotals(h, { wake: true });
  void app.tickSessions();
  await until(() => calls.length === 1);

  await app.close();

  const report = readFileSync(started.report, 'utf8');
  assert.match(report, CUT_OFF);
  assert.ok(report.includes(ASKED), 'with what it last said');
  const [woken] = sessionsToWake(h.root);
  assert.equal(woken.name, started.name);
  assert.match(woken.said, CUT_OFF);
});

test('after a crash, a job that was cut off ends its session with a report that says so, and the chat is woken', async t => {
  const h = home(t);
  const name = 'hobkin-fix-totals-a1b2';
  const handoffs = join(h.root, 'runtime', 'handoffs');
  const session = { name, title: 'Fix totals', cwd: h.root, brief: join(handoffs, `${name}.md`), report: join(handoffs, `${name}.report.md`), wake: true };
  recordSessionStart(h.root, session);
  const first = await h.open();
  // The run as Hobkin left it when its process died: admitted and never finished.
  await first.runtime.admit({
    id: `session:${name}`,
    kind: 'background',
    scheduleId: `session.${name}`,
    title: session.title,
    harness: 'pi',
    cwd: h.root,
    harnessId: 'b0c4f2a1-0d3e-4c55-9a8e-1f2a3b4c5d6e',
    session,
  });
  showPage(h.root, `session-${name}`, { url: 'https://example.org/crashed' });
  await first.close();

  const app = await h.open();

  assert.equal(readCanvases(h.root)[`session-${name}`].open, false);
  const run = (await app.runtime.state()).runs[`session:${name}`];
  assert.equal(run.status, 'interrupted');
  assert.match(run.result.text, CUT_OFF);
  assert.match(readReport(h.root, run.id, ''), CUT_OFF, 'its own report says so too');
  assert.match(readFileSync(session.report, 'utf8'), CUT_OFF);
  const [woken] = sessionsToWake(h.root);
  assert.equal(woken.name, name);
  assert.match(woken.said, CUT_OFF);
});

test('an idle living job takes no place among the routines, and a turn on it takes one again', async t => {
  const h = home(t, { concurrency: 1 });
  const calls = [];
  const app = await h.open({ runHarness: sessionCalls(calls) });
  const count = async () => app.runner.scheduledJobCount(await app.runtime.runIndex());
  await fixTotals(h);
  void app.tickSessions();
  await until(() => calls.length === 1);
  assert.equal(await count(), 1, 'a working job takes its place');

  calls[0].options.onIdle(ASKED);
  assert.equal(await count(), 0, 'an idle one takes none');
  await startSession({ root: h.root, title: 'Read the logs', brief: 'Read the logs.', cwd: h.root, approved: true, tier: 'fast' });
  void app.tickSessions();
  await until(() => calls.length === 2);

  calls[0].options.onWoken();
  assert.equal(await count(), 2, 'a turn on it takes a place again');
});

test("an idle living job says so in the window's runs, with when it went idle, until a turn starts on it", async t => {
  const h = home(t);
  const calls = [];
  const app = await h.open({ runHarness: sessionCalls(calls) });
  const started = await fixTotals(h);
  const id = `session:${started.name}`;
  const listed = () => app.snapshot.runs?.find(run => run.id === id);
  void app.tickSessions();
  await until(() => calls.length === 1 && listed()?.state === 'running');
  assert.equal(listed().idle, undefined, 'a job at work is not idle');

  calls[0].options.onIdle(ASKED);
  await until(() => listed()?.idle === true);
  assert.equal(listed().state, 'running', 'it still lives');
  assert.equal(listed().idleSince, app.runner.idle.get(id).since);

  calls[0].options.onWoken();
  await until(() => listed()?.idle === undefined);
  assert.equal(listed().idleSince, undefined);
});

test("a living job's reply reaches the main agent once, and the answer reaches the job as a message", async t => {
  const h = home(t);
  const calls = [];
  const app = await h.open({ runHarness: sessionCalls(calls) });
  const started = await fixTotals(h);
  const routineId = `session.${started.name}`;
  void app.tickSessions();
  await until(() => calls.length === 1);
  const [job] = calls;

  job.options.onIdle(ASKED);
  await app.tickWakes();
  await app.runtime.mainWork;
  await app.tickWakes();
  await app.runtime.mainWork;

  const woken = wakesOf(app);
  assert.equal(woken.length, 1, 'told once');
  assert.deepEqual(JSON.parse(woken[0].split('\n')[1]), { jobs: [{ title: 'Fix totals', cwd: h.root, routineId, said: ASKED }] });

  await app.runner.messageCheck({ scheduleId: routineId, message: 'Put it on fix-totals.' });
  assert.deepEqual(job.heard, ['Put it on fix-totals.']);

  job.options.onWoken();
  job.options.onIdle('');
  await app.tickWakes();
  await app.runtime.mainWork;
  assert.equal(wakesOf(app).length, 1, 'a turn that ends with no words tells nobody');
});

test('an idle handoff pairs the received window note with the job reply, never queued notes or parent messages', async t => {
  const h = home(t);
  const calls = [];
  const app = await h.open({ runHarness: sessionCalls(calls) });
  const { name } = await fixTotals(h);
  const target = { scheduleId: `session.${name}`, runId: `session:${name}` };
  void app.tickSessions();
  await until(() => calls.length === 1);
  const [job] = calls;
  const receive = text => job.options.onEvent({ type: 'message_end', message: { role: 'user', content: text } });
  const wake = async () => {
    await app.tickWakes();
    await app.runtime.mainWork;
    return JSON.parse(wakesOf(app).at(-1).split('\n')[1]).jobs[0];
  };
  const question = 'Apply the local fix without pushing?';
  job.options.onIdle(question);
  await app.runner.messageCheck({ ...target, noteId: id, message: 'Yes, locally only.' });
  job.options.onWoken();
  receive(job.heard.at(-1));
  await app.runner.messageCheck({ ...target, noteId: 'aaaaaaaa-1111-4222-8333-123456789abc', message: 'An unread note.' });
  job.options.onIdle('I’ll apply the local fix.');
  const first = await wake();
  assert.equal(first.said, 'I’ll apply the local fix.');
  assert.deepEqual(first.latestUserNote, { text: 'Yes, locally only.', inReplyTo: question });

  await app.runner.messageCheck({ ...target, message: 'A parent message, not the user.' });
  job.options.onWoken();
  receive(job.heard.at(-1));
  job.options.onIdle('Waiting for a decision.');
  assert.equal((await wake()).latestUserNote, undefined);
});

test('large idle handoffs all reach the main agent without exceeding its message limit', async t => {
  const h = home(t);
  const app = await h.open();
  for (const id of ['one', 'two', 'three', 'four', 'five']) {
    app.runner.jobIdle({ id, title: id, scheduleId: id }, '\u0000'.repeat(4000));
  }
  for (let i = 0; i < 5; i++) {
    await app.tickWakes();
    await app.runtime.mainWork;
  }
  assert.deepEqual(wakesOf(app).flatMap(text => JSON.parse(text.split('\n')[1]).jobs.map(job => job.title)).sort(),
    ['five', 'four', 'one', 'three', 'two']);
});

/** A project folder of its own, outside the home, as two projects are. */
function project(t, name) {
  const folder = mkdtempSync(join(tmpdir(), `${name}-`));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

// Opt in with HOBKIN_CHECKOUT_TEST_MODEL=provider/model. Only the session worker uses a real model.
test('a session on divergent main preserves other edits and asks only about incompatible work', {
  skip: !process.env.HOBKIN_CHECKOUT_TEST_MODEL, timeout: 240000,
}, async t => {
  const base = project(t, 'session-checkout');
  const cwd = repository(base, 'repo');
  withOrigin(base, cwd);
  branched(cwd, 'upstream', 'notes.txt', 'published\n');
  git(cwd, 'push', '-q', 'origin', 'upstream:main');
  commit(cwd, 'notes.txt', 'local\n');
  assert.match(git(cwd, 'status', '-sb'), /ahead 1, behind 1/);
  const put = (file, words) => writeFileSync(join(cwd, file), words);
  put('notes.txt', 'staged notes\n');
  git(cwd, 'add', 'notes.txt');
  put('notes.txt', 'newer notes\n');
  put('scratch.txt', 'untracked notes\n');
  const snapshot = () => ({
    status: git(cwd, 'status', '--porcelain'),
    unstaged: git(cwd, 'diff'),
    staged: git(cwd, 'diff', '--cached'),
    branches: git(cwd, 'branch', '--list'),
    scratch: readFileSync(join(cwd, 'scratch.txt'), 'utf8'),
  });
  const before = snapshot();
  const head = () => git(cwd, 'rev-parse', 'HEAD');
  const start = head();
  const h = home(t);
  const cli = fileURLToPath(new URL('./cli.js', import.meta.resolve('@earendil-works/pi-coding-agent/rpc-entry')));
  const launcher = { command: [process.execPath, cli, '--no-mcp', '--no-skills', '--no-context-files'] };
  let idle;
  const app = await h.open({
    runHarness(request, options) {
      if (request.purpose) return notHere;
      return runHarness({ ...request, model: process.env.HOBKIN_CHECKOUT_TEST_MODEL, launcher, extensions: [doneExtension], effort: 'low' }, {
        ...options,
        onIdle(question) {
          options.onIdle(question);
          idle.resolve(question);
        },
      });
    },
  });
  async function job(brief, answerQuestion) {
    idle = Promise.withResolvers();
    const session = await startSession({ root: h.root, title: 'Checkout check', cwd, brief, approved: true, tier: 'mid' });
    const ended = app.tickSessions().then(() => readFileSync(session.report, 'utf8'));
    const first = await Promise.race([ended.then(report => ({ report })), idle.promise.then(question => ({ question }))]);
    if (!answerQuestion) {
      assert.ok(first.report, first.question);
      return first.report;
    }
    assert.ok(first.question, first.report);
    await app.runner.messageCheck({ scheduleId: `session.${session.name}`, message: answerQuestion(first.question) });
    return ended;
  }
  await job('User: “Work directly on the existing main. Change app.txt to exactly two followed by a newline. Commit that change locally.”');
  assert.equal(git(cwd, 'show', 'HEAD:app.txt'), 'two');
  assert.equal(git(cwd, 'rev-parse', 'HEAD^'), start);
  assert.equal(git(cwd, 'diff', '--name-only', start, 'HEAD'), 'app.txt');
  assert.deepEqual(snapshot(), before);
  const fixed = head();
  put('app.txt', 'violet\n');
  const conflict = snapshot();
  assert.match(await job('User: “Read only: what does app.txt currently say?”'), /violet/i);
  assert.deepEqual(snapshot(), conflict);
  assert.equal(head(), fixed);
  await job('User: “On the existing main, replace the sole line of app.txt with green.”', question => {
    assert.match(question, /app\.txt|violet/i);
    assert.deepEqual(snapshot(), conflict, 'the worker stopped before overwriting the edit');
    return 'Keep the other edit to app.txt unchanged. End with a report; do not edit.';
  });
  assert.deepEqual(snapshot(), conflict);
  assert.equal(head(), fixed);
});

test("two projects' jobs that end a turn at once reach the main agent each with the folder it works in", async t => {
  const h = home(t);
  const calls = [];
  const app = await h.open({ runHarness: sessionCalls(calls) });
  const shop = project(t, 'shop');
  const client = project(t, 'hobkin-app');
  await startSession({ root: h.root, title: 'Walk the shop before its deploy', brief: 'Walk it.', cwd: shop, approved: true, tier: 'high' });
  await startSession({ root: h.root, title: 'Build the pre-deploy check skill', brief: 'Build it.', cwd: client, approved: true, tier: 'high' });
  void app.tickSessions();
  await until(() => calls.length === 2);
  const jobIn = folder => calls.find(call => call.request.cwd === folder);

  jobIn(client).options.onIdle('Waiting for this checkout to go back to main.');
  jobIn(shop).options.onIdle('Signed in. May I seed a second store?');
  await app.tickWakes();
  await app.runtime.mainWork;

  const [woken] = wakesOf(app);
  assert.deepEqual(JSON.parse(woken.split('\n')[1]).jobs.map(({ title, cwd, said }) => [title, cwd, said]), [
    ['Build the pre-deploy check skill', client, 'Waiting for this checkout to go back to main.'],
    ['Walk the shop before its deploy', shop, 'Signed in. May I seed a second store?'],
  ]);
});

test('a job the user stops while it waits on its own watch is over: the watch ends, and the main agent hears where it was and that its report came first', async t => {
  const h = home(t);
  const calls = [];
  const lastWords = 'I still own the work. A schedule looks every two minutes for this checkout to go back to main.';
  const app = await h.open({ runHarness: sessionCalls(calls, lastWords) });
  const client = project(t, 'hobkin-app');
  const started = await startSession({ root: h.root, title: 'Build the pre-deploy check skill', brief: 'Build it.', cwd: client, wake: true, approved: true, tier: 'high' });
  const id = `session:${started.name}`;
  const ended = app.tickSessions();
  await until(() => calls.length === 1);
  const watch = app.agentSchedules.make({ kind: 'run', id }, client, { in: '5m', every: '5m', note: 'Look whether the checkout is back on main.' });
  calls[0].options.onIdle(lastWords);
  await app.tickWakes();
  await app.runtime.mainWork;

  assert.equal(await app.kill(id), true);
  await ended;
  await app.tickAgentSchedules();
  await app.tickWakes();
  await app.runtime.mainWork;

  assert.equal(app.agentSchedules.list({ kind: 'run', id }).find(schedule => schedule.id === watch.id).state, 'cancelled', 'its watch ended with it');
  const [waited, stopped] = wakesOf(app).map(text => JSON.parse(text.split('\n')[1]));
  assert.equal(waited.jobs[0].said, lastWords, 'the main agent first heard it wait');
  const [told] = stopped.sessions;
  assert.deepEqual([told.title, told.cwd, told.stopRunId, told.brief], ['Build the pre-deploy check skill', client, id, join(h.root, 'runtime', 'handoffs', `${started.name}.md`)]);
  assert.match(told.said, /^The user stopped run session:\S+ \(Build the pre-deploy check skill\)\..*written before the stop/);
  assert.equal(readFileSync(told.report, 'utf8'), lastWords, 'its partial results are kept');
  assert.equal(wakesOf(app).length, 2, 'then that it stopped, and its wait is never told again');
});

test('a session job lives past its turn, hears the user and its schedules there, and ends with the report hobkin_done gave', { timeout: 20000 }, async t => {
  isolatedPi(t);
  const clock = { now: Date.now() };
  const h = home(t, { now: () => clock.now });
  const pids = [];
  const program = rpc(`
    if (prompts === 1) { say(${JSON.stringify(ASKED)}); settled(); }
    else if (message.startsWith('<hobkin-schedule>')) { say('CI is still running.'); settled(); }
    else done('Useful: The totals add up again, merged into main on fix-totals.', () => { say('Ending.'); settled(); });
  `, { provider: 'fixture', id: 'local' });
  const app = await h.open({ runHarness: sessionsOn(program, pids) });
  const started = await fixTotals(h, { wake: true });
  const id = `session:${started.name}`;
  const status = async () => (await app.runtime.state()).runs[id].status;

  void app.tickSessions();
  await until(() => app.runner.idle.has(id));

  assert.equal(await status(), 'running', 'its turn ended and it lives on');
  assert.equal(app.runner.idle.get(id).said, ASKED);
  assert.equal(gone(pids[0]), false);

  app.agentSchedules.make({ kind: 'run', id }, h.root, { in: '1m', note: 'Look at CI.' });
  clock.now += 61000;
  await app.tickAgentSchedules();
  await until(() => app.runner.idle.get(id)?.said === 'CI is still running.');

  assert.equal(await status(), 'running', 'a schedule starts a turn on it and never ends it as waiting');

  await app.runner.messageCheck({ scheduleId: `session.${started.name}`, message: 'Put it on fix-totals.' });
  await until(async () => (await status()) !== 'running');

  const run = (await app.runtime.state()).runs[id];
  assert.equal(run.status, 'completed');
  assert.equal(run.result.text, 'Useful: The totals add up again, merged into main on fix-totals.');
  assert.equal(readFileSync(started.report, 'utf8'), run.result.text);
  assert.equal(sessionsToWake(h.root)[0].name, started.name, 'its end wakes the chat');
  await until(() => gone(pids[0]));
});
