import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HobkinApplication } from '../src/cli/application.mjs';
import { initialize } from '../src/cli/config.mjs';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { readReport } from '../src/cli/reports.mjs';
import { removeAfterTests } from './helpers/fixture-home.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const SESSION = '3e616f5a-5ce5-45f0-94c7-bf17218cd8d3';
const ROOM = '015b332d-da08-4a72-87f6-3446cd4476ae';
const PI = { kind: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'medium' };
const OPUS = { kind: 'claude', model: 'opus', effort: 'max' };
const never = () => new AbortController().signal;
const ask = (over = {}) => ({ room: ROOM, title: 'Lighting', label: 'Opening position', prompt: 'Rules of the room. State your position.', signal: never(), ...over });

async function until(check, what) {
  for (let tries = 0; tries < 400; tries++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(`never happened: ${what}`);
}

/** An application whose harness is made up. `held` words keep a turn running until `finish()` or its signal aborts. */
async function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-conference-')));
  removeAfterTests(root);
  initialize(root, { cwd: root });
  const project = join(root, 'game');
  mkdirSync(project);
  const requests = [], notes = [], held = new Set();
  const running = new Map();
  const custom = {};
  const app = await HobkinApplication.open(root, {
    createMain: fakePi(root).createMain, intervalMs: 60000,
    runHarness: async (request, options) => {
      if (request.warm) return { status: 'completed', text: '', cost: null };
      requests.push(request);
      options?.onReady?.(async note => { notes.push(note); return { status: 'queued' }; });
      const mine = custom[request.purpose];
      if (mine) return mine(request);
      if ([...held].some(words => request.prompt.includes(words))) {
        const { promise, resolve } = Promise.withResolvers();
        running.set(request.prompt, resolve);
        request.signal.addEventListener('abort', resolve, { once: true });
        await promise;
        if (request.signal.aborted) return { status: 'interrupted', text: '', error: 'Cancelled.', cost: null };
      }
      return { status: 'completed', text: `Answer to: ${request.prompt.slice(-40)}`, cost: null, sessionId: request.harness === 'claude' ? SESSION : null };
    },
  });
  t.after(() => app.close());
  const h = app.hobkins;
  const lifetime = new AbortController();
  const bridge = h.conference.bind('conference-room', lifetime.signal);
  const start = async (engine, title, cwd = project) => (await h.start({ cwd, engine, title })).id;
  const isRunning = words => [...running.keys()].some(prompt => prompt.includes(words));
  const finish = words => { for (const [prompt, resolve] of running) if (prompt.includes(words)) resolve(); };
  return { app, h, bridge, lifetime, project, requests, notes, held, custom, start, isRunning, finish, running };
}

test('lists every local agent, whatever its engine and whether it works, and locks none of them', async t => {
  const { h, bridge, project, held, start, finish, isRunning } = await setup(t);
  const ids = {
    opus: await start({ kind: 'claude', model: 'opus', effort: 'high' }, 'Opus'),
    sonnet: await start({ kind: 'claude', model: 'sonnet', effort: 'max' }, 'Sonnet'),
    plain: await start({ kind: 'claude' }, 'Plain'),
    pi: await start(PI, 'Astra'),
    tier: await start({ kind: 'tier', tier: 'high' }, 'Tier'),
    agy: await start({ kind: 'antigravity', model: 'neon', effort: 'xhigh' }, 'Neon'),
  };
  const gone = await start(PI, 'Gone');
  const remote = await start(PI, 'Remote');
  const loop = await start(PI, 'Loop');
  const dream = await start(PI, 'Dream');
  await h.change(rows => {
    rows[gone].state = 'ended';
    rows[remote].workspaceGrant = {};
    rows[loop].mode = 'autoresearch';
    rows[dream].origin = 'dream';
    rows[ids.sonnet].cwd = h.home;
    rows[ids.opus].context = { tokens: 41, window: 200 };
    rows[ids.plain].turns = 2;
  });
  held.add('Busy work');
  await h.say(ids.pi, { text: 'Busy work' });
  await until(() => isRunning('Busy work'), 'the user turn');

  const rows = Object.fromEntries(bridge.list().map(row => [row.id, row]));
  assert.deepEqual(Object.keys(rows).sort(), Object.values(ids).sort());
  assert.deepEqual(rows[ids.opus], { id: ids.opus, name: 'Opus', project, engine: 'claude', model: 'opus', effort: 'high', state: 'waiting', percent: 21, turns: 0 });
  assert.equal(rows[ids.sonnet].project, '');
  assert.deepEqual([rows[ids.sonnet].model, rows[ids.sonnet].effort], ['sonnet', 'max']);
  assert.deepEqual([rows[ids.plain].model, rows[ids.plain].effort, rows[ids.plain].percent], ['default', 'default', 100]);
  assert.deepEqual([rows[ids.pi].engine, rows[ids.pi].effort, rows[ids.pi].state, rows[ids.pi].turns], ['pi', 'medium', 'working', 1]);
  const high = h.binding({ kind: 'tier', tier: 'high' });
  assert.deepEqual([rows[ids.tier].engine, rows[ids.tier].model, rows[ids.tier].effort], ['pi', high.model, high.effort]);
  assert.deepEqual([rows[ids.agy].engine, rows[ids.agy].model, rows[ids.agy].effort], ['antigravity', 'neon', 'xhigh']);
  assert.ok(Object.values(h.records).every(row => !row.readOnlyHold));
  finish('Busy work');
  await h.ending.get(ids.pi);
});

test('a conference turn is an ordinary turn on the real session, with every tool, and says which room asked', async t => {
  const { h, bridge, requests, start } = await setup(t);
  const opus = await start(OPUS, 'Artist'), pi = await start(PI, 'Developer');
  for (const id of [opus, pi]) {
    await h.say(id, { text: 'Research' });
    await h.ending.get(id);
  }
  const count = h.records[opus].count;
  await h.change(rows => { rows[opus].integrationReturn = 'Earlier outcome'; });
  for (const id of [opus, pi]) {
    const result = await bridge.send(id, ask());
    assert.equal(result.status, 'completed');
    assert.match(result.text, /State your position/);
    assert.equal(result.error, undefined);
    const request = requests.at(-1);
    assert.equal(request.purpose, 'durable');
    assert.equal(request.conferenceTurn, undefined);
    assert.equal(request.schedules, true);
    assert.equal(request.prompt, ask().prompt);
    assert.equal(request.sessionFile, h.records[id].sessionFile);
    const turn = (await h.read(id)).turns.at(-1);
    assert.equal(turn.asked, 'Opening position');
    assert.deepEqual(turn.from, { kind: 'conference', id: ROOM, title: 'Lighting' });
    assert.equal(h.records[id].state, 'waiting');
    assert.equal(h.records[id].turns, 2);
    assert.equal(h.records[id].readOnlyHold, undefined);
  }
  const [claude, own] = requests.slice(-2);
  assert.equal(claude.resume, SESSION);
  assert.deepEqual(claude.claude, { model: 'opus', effort: 'max' });
  assert.equal(h.records[opus].engineSession, SESSION);
  // Neither the user's message budget nor what waits for their next message is spent by the room.
  assert.equal(h.records[opus].count, count);
  assert.equal(h.records[opus].integrationReturn, 'Earlier outcome');
  const { args } = buildInvocation(own, h.root);
  for (const flag of ['--no-tools', '--no-extensions', '--no-context-files']) assert.ok(!args.includes(flag), flag);
  assert.equal(args[args.indexOf('--session') + 1], h.records[pi].sessionFile);
});

test('a room with no title is called Conference Room', async t => {
  const { h, bridge, start } = await setup(t);
  const pi = await start(PI, 'Developer');
  await bridge.send(pi, ask({ title: '' }));
  assert.equal((await h.read(pi)).turns.at(-1).from.title, 'Conference Room');
});

test('a busy agent finishes for the user first, then takes the conference turn', async t => {
  const { h, bridge, requests, notes, held, start, isRunning, finish } = await setup(t);
  const pi = await start(PI, 'Developer');
  held.add('User work');
  await h.say(pi, { text: 'User work' });
  await until(() => isRunning('User work'), 'the user turn');
  const sent = bridge.send(pi, ask());
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(requests.length, 1);
  assert.deepEqual(notes, []);
  finish('User work');
  assert.equal((await sent).status, 'completed');
  const { turns } = await h.read(pi);
  assert.deepEqual(turns.map(turn => [turn.status, turn.from.kind]), [['completed', 'user'], ['completed', 'conference']]);
});

test('two rooms asking one agent at once get a turn each', async t => {
  const { h, bridge, start } = await setup(t);
  const pi = await start(PI, 'Developer');
  const answers = await Promise.all([bridge.send(pi, ask({ prompt: 'First' })), bridge.send(pi, ask({ prompt: 'Second' }))]);
  assert.deepEqual(answers.map(answer => answer.text).sort(), ['Answer to: First', 'Answer to: Second']);
  assert.equal(h.records[pi].turns, 2);
});

test('giving up while an agent is busy starts nothing and leaves the user turn alone', async t => {
  const { h, bridge, requests, held, start, isRunning, finish } = await setup(t);
  const pi = await start(PI, 'Developer');
  held.add('User work');
  await h.say(pi, { text: 'User work' });
  await until(() => isRunning('User work'), 'the user turn');
  const stop = new AbortController();
  const sent = bridge.send(pi, ask({ signal: stop.signal }));
  stop.abort();
  await assert.rejects(sent, { name: 'AbortError' });
  assert.equal(h.records[pi].state, 'working');
  finish('User work');
  await h.ending.get(pi);
  assert.equal(h.records[pi].last.status, 'completed');
  assert.equal(requests.length, 1);
});

test('the user can steer an agent in the middle of a conference turn', async t => {
  const { h, bridge, notes, held, start, isRunning, finish } = await setup(t);
  const pi = await start(PI, 'Developer');
  held.add('State your position');
  const sent = bridge.send(pi, ask());
  await until(() => isRunning('State your position'), 'the conference turn');
  const said = await h.say(pi, { text: 'Look at the shadows too' });
  assert.equal(said.started, false);
  assert.equal(said.run, h.records[pi].run);
  assert.equal(notes.length, 1);
  finish('State your position');
  assert.equal((await sent).status, 'completed');
});

test('stopping the room stops only its own run, and the next user turn is untouched', async t => {
  const { h, bridge, held, start, isRunning, finish } = await setup(t);
  const pi = await start(PI, 'Developer');
  const stop = new AbortController();
  held.add('State your position');
  const sent = bridge.send(pi, ask({ signal: stop.signal }));
  await until(() => isRunning('State your position'), 'the conference turn');
  stop.abort();
  const result = await sent;
  assert.equal(result.status, 'interrupted');
  assert.ok(result.error);
  assert.equal(h.records[pi].state, 'waiting');
  assert.equal(h.records[pi].last.status, 'interrupted');

  // A room whose turn is over has nothing left to stop.
  held.clear();
  const late = new AbortController();
  assert.equal((await bridge.send(pi, ask({ signal: late.signal }))).status, 'completed');
  held.add('User work');
  await h.say(pi, { text: 'User work' });
  await until(() => isRunning('User work'), 'the user turn');
  late.abort();
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(h.records[pi].state, 'working');
  finish('User work');
  await h.ending.get(pi);
  assert.equal(h.records[pi].last.status, 'completed');
});

test('a stop that comes before the run is admitted still reaches it', async t => {
  const { h, bridge, held, start } = await setup(t);
  const pi = await start(PI, 'Developer');
  held.add('State your position');
  const stop = new AbortController();
  const startTurn = h.startTurn.bind(h);
  h.startTurn = (...args) => { startTurn(...args); stop.abort(); };
  assert.equal((await bridge.send(pi, ask({ signal: stop.signal }))).status, 'interrupted');
  assert.equal(h.records[pi].state, 'waiting');
});

test('a failed turn is told with its reason', async t => {
  const { bridge, custom, start } = await setup(t);
  const pi = await start(PI, 'Developer');
  custom.durable = () => ({ status: 'failed', text: 'Half', error: 'The model is overloaded.', cost: null });
  assert.deepEqual(await bridge.send(pi, ask()), { status: 'failed', text: 'Half', error: 'The model is overloaded.' });
});

test('an agent that ended, is held read-only or waits for its limit takes no conference turn', async t => {
  const { h, bridge, project, requests, start } = await setup(t);
  const pi = await start(PI, 'Developer');
  await assert.rejects(bridge.send('nobody', ask()), /not available/);
  const group = await h.restricted.reserve('other', project, [pi]);
  await assert.rejects(bridge.send(pi, ask()), /read-only/);
  await group.release('');
  const row = h.records[pi];
  h.records[pi] = { ...row, quotaWait: { status: 'waiting' } };
  await assert.rejects(bridge.send(pi, ask()), /provider limit/);
  h.records[pi] = row;
  await h.end(pi);
  await assert.rejects(bridge.send(pi, ask()), /not available/);
  assert.equal(requests.length, 0);
});

test('listeners hear each change and everything ends with the integration', async t => {
  const { h, bridge, lifetime, start } = await setup(t);
  let heard = 0;
  bridge.subscribe(() => { throw Error('A bad listener'); });
  bridge.subscribe(() => { heard += 1; });
  const off = bridge.subscribe(() => assert.fail('it left'));
  off();
  const pi = await start(PI, 'Developer');
  assert.ok(heard > 0);
  lifetime.abort();
  const before = heard;
  await h.change(() => {});
  assert.equal(heard, before);
  assert.equal(h.conference.listeners.size, 0);
  assert.throws(() => bridge.list());
  await assert.rejects(bridge.send(pi, ask()));
  await assert.rejects(bridge.facilitate({ system: 's', prompt: 'p', signal: never() }));
  assert.throws(() => h.conference.bind('other', never()), /Only Conference Room/);
});

test('the facilitator answers on the high tier, with the room directions and no tools', async t => {
  const { h, bridge, requests, custom, start } = await setup(t);
  const pi = await start(PI, 'Developer');
  custom['conference-facilitator'] = () => ({ status: 'completed', text: ' Next: colour. ', cost: null });
  const high = h.binding({ kind: 'tier', tier: 'high' });
  const answer = await bridge.facilitate({ system: 'Keep the agenda moving.', prompt: 'What is next?', signal: never() });
  assert.deepEqual(answer, { text: 'Next: colour.', model: high.model, effort: high.effort });
  const [request] = requests;
  assert.deepEqual([request.harness, request.model, request.effort, request.cwd], ['pi', high.model, high.effort, h.root]);
  const { args } = buildInvocation(request, h.root);
  for (const flag of ['--no-tools', '--no-extensions', '--no-skills', '--no-context-files']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--system-prompt') + 1], 'Keep the agenda moving.');
  assert.equal(h.records[pi].turns, 0);

  custom['conference-facilitator'] = () => ({ status: 'completed', text: ' ', cost: null });
  await assert.rejects(bridge.facilitate({ system: 's', prompt: 'p', signal: never() }), /no answer/);
  custom['conference-facilitator'] = () => ({ status: 'failed', error: 'Overloaded.', cost: null });
  await assert.rejects(bridge.facilitate({ system: 's', prompt: 'p', signal: never() }), /Overloaded/);
  await assert.rejects(bridge.facilitate({ system: ' ', prompt: 'p', signal: never() }), /directions/);
});

test('the report is written once per room on the mid tier and shows in Reports', async t => {
  const { app, h, bridge, requests, custom } = await setup(t);
  custom['conference-report'] = () => ({ status: 'completed', text: '## Decision\n\nUse the light.', cost: null });
  const brief = {
    room: ROOM, title: 'Lighting', goal: 'Choose a cue', outputs: ['Best cue'], asOf: '2026-12-24T10:00:00Z',
    perspectives: [{ role: 'Engineer', agenda: 'Read the test' }], reviewed: 'Use the light.',
  };
  await assert.rejects(bridge.delegateReport({ ...brief, room: 'x' }, never()), /Invalid/);
  await assert.rejects(bridge.delegateReport(brief, AbortSignal.abort()));
  assert.equal(requests.length, 0);
  const id = `conference:${ROOM}`;
  await bridge.delegateReport(brief, never());
  await h.runner.jobs.get(id);
  await app.refresh();
  const mid = h.binding({ kind: 'tier', tier: 'mid' });
  assert.equal(requests[0].model, mid.model);
  assert.equal(requests[0].effort, mid.effort);
  assert.match(app.snapshot.reports.find(report => report.id === id).title, /Lighting/);
  assert.match(readReport(h.root, id, ''), /Use the light/);
  assert.deepEqual(JSON.parse(requests[0].prompt), brief);
  await assert.rejects(bridge.delegateReport(brief, never()), /not admitted/);
  assert.equal(requests.length, 1);
});
