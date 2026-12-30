import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HobkinApplication } from '../src/cli/application.mjs';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { fakePi } from './helpers/pi-session.mjs';
import { HandoffQuestions } from '../src/cli/handoff-questions.mjs';
import { createQuestionTool, readAnswers } from '../src/cli/questions.mjs';
import { answerDecision, filePutOff, openDecisions } from '../src/cli/decisions.mjs';

const question = { question: 'Publish the docs?', choices: [{ value: 'no', label: 'Keep local' }, { value: 'yes', label: 'Publish' }] };
const iso = ms => new Date(ms).toISOString();

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'handoff-questions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const clock = { now: Date.now(), waits: [] };
  const pause = (ms, signal) => new Promise(resolve => {
    clock.waits.push({ ms, finish() { clock.now += ms; resolve(); } });
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
  const reply = { id: 'run', routineId: 'session.docs', since: iso(clock.now - 10_000) };
  const record = { count: 'origin', state: 'waiting', last: { at: iso(clock.now - 5_000) } };
  const mail = { from: 'docs', id: 'one', count: record.count, at: iso(clock.now - 20_000) };
  const app = {
    now: () => clock.now, runtime: { directory: root },
    runner: { idle: new Map([[reply.id, reply]]), pendingNotes: new Map(), latestJobNotes: new Map() },
    hobkins: { records: { docs: record }, sending: new Map(), mail: {} },
  };
  const shown = [];
  let active;
  const sheet = Object.assign(async request => { shown.push(request); return 'answer' in app ? app.answer : 'no'; }, { handoff: () => active });
  const ask = (params = {}, signal) => createQuestionTool(sheet, root).execute('call', { ...question, ...params }, signal).then(result => result.details);
  const wake = sources => active = new HandoffQuestions(app, sources, () => app.context !== false, pause);
  return { clock, app, root, reply, record, mail, ask, wake, shown };
}

test('only handoff tools wait: direct and urgent prompts stay immediate; a current idle reply gets the remainder of a minute', async t => {
  const { ask, wake, clock, reply, shown } = fixture(t);
  assert.equal((await ask()).status, 'answered');
  wake({ jobs: [reply] });
  assert.equal((await ask({ urgent: true, question: 'Stop the leak?' })).status, 'answered');
  const pending = ask({ question: 'Keep the draft?' });
  assert.equal(shown.length, 2);
  assert.deepEqual(clock.waits.map(w => w.ms), [50_000]);
  clock.waits[0].finish();
  assert.equal((await pending).answer.value, 'no');
  assert.equal(shown.length, 3);
});

test('a new job turn, a direct reply or a changed durable origin invalidates the old question, not a yes or Later', async t => {
  for (const change of ['job', 'note', 'origin', 'working', 'mail']) {
    const { app, ask, wake, clock, reply, mail, record, shown, root } = fixture(t);
    wake(change === 'job' || change === 'note' ? { jobs: [reply] } : { messages: [mail] });
    const pending = ask();
    if (change === 'job') app.runner.idle.set(reply.id, { ...reply });
    if (change === 'note') app.runner.latestJobNotes.set(reply.id, { text: 'Done' });
    if (change === 'origin') record.count = 'direct';
    if (change === 'working') record.state = 'working';
    if (change === 'mail') app.hobkins.mail.new = { to: 'main', from: { id: 'docs' } };
    clock.waits[0].finish();
    assert.equal((await pending).status, 'suppressed', change);
    assert.deepEqual([shown, readAnswers(root), openDecisions(root)], [[], [], []]);
  }
});

test('a durable finishing during the wait gets a minute from completion; other agents and unrelated work do not move it', async t => {
  const { ask, wake, clock, mail, record, app, shown } = fixture(t);
  record.state = 'working';
  record.last.at = iso(clock.now - 90_000);
  wake({ messages: [mail, { ...mail, from: 'other', at: iso(clock.now) }] });
  assert.equal((await ask()).status, 'recheck', 'ambiguous batch must name its source');
  const pending = ask({ source: 'docs' });
  assert.equal(clock.waits[0].ms, 40_000);
  record.state = 'waiting';
  record.last.at = iso(clock.now + 25_000);
  app.hobkins.sending.set('other', 1);
  clock.waits[0].finish();
  await Promise.resolve();
  assert.equal(clock.waits[1].ms, 45_000);
  assert.equal(shown.length, 0);
  clock.waits[1].finish();
  assert.equal((await pending).status, 'answered');
  assert.equal(shown.length, 1);
});

test('a user turn replying to the same durable question suppresses it even before the agent sends the handoff', async t => {
  for (const direct of [true, false]) {
    const { ask, wake, clock, record, mail, shown, app, root } = fixture(t);
    record.turns = 2;
    app.runtime.document = async () => ({ runs: {
      'hobkin:docs:1': { status: 'completed', result: { text: 'All tests passed.\nPublish the docs?' } },
      'hobkin:docs:2': { hobkin: { id: 'docs', asked: 'Yes', ...(!direct ? { from: { kind: 'main' } } : {}) } },
    } });
    wake({ messages: [mail] });
    const pending = ask();
    clock.waits[0].finish();
    const result = await pending;
    assert.equal(result.status, direct ? 'suppressed' : 'answered');
    assert.equal(shown.length, Number(!direct));
    assert.equal(readAnswers(root).length, Number(!direct));
    assert.notEqual(result.answer?.value, 'yes');
  }
});

test('pending or human-answered decisions rechecked at expiry; an unrelated source does not settle this one', async t => {
  for (const state of ['open', 'answered', 'other']) {
    const { ask, wake, reply, clock, root, shown } = fixture(t);
    wake({ jobs: [reply] });
    const pending = ask();
    const { id } = filePutOff(root, { ...question, source: state === 'other' ? 'session.other' : reply.routineId }, clock.now);
    if (state === 'answered') answerDecision(root, id, 'yes', clock.now);
    clock.waits[0].finish();
    const result = await pending;
    assert.equal(result.status, state === 'other' ? 'answered' : 'suppressed');
    assert.equal(shown.length, Number(state === 'other'));
    assert.notEqual(result.answer?.value, 'yes');
    assert.equal(openDecisions(root).length, Number(state !== 'answered'));
  }
});

test('in-flight and repeated asks do not duplicate the sheet, including after Later; abort files nothing', async t => {
  const { ask, wake, reply, clock, app, root, shown } = fixture(t);
  wake({ jobs: [reply] });
  const stop = new AbortController();
  const cancelled = ask({}, stop.signal);
  stop.abort();
  assert.equal((await cancelled).status, 'cancelled');
  assert.deepEqual(openDecisions(root), []);
  app.answer = null;
  const first = ask();
  assert.equal((await ask()).status, 'suppressed');
  clock.waits.at(-1).finish();
  assert.equal((await first).status, 'later');
  wake({ jobs: [reply] });
  const repeated = ask();
  clock.waits.at(-1).finish();
  assert.equal((await repeated).status, 'suppressed');
  assert.equal(openDecisions(root).length, 1);
  wake({ sessions: [{ name: 'docs', endedAt: iso(clock.now) }] });
  const completed = ask();
  clock.waits.at(-1).finish();
  assert.equal((await completed).status, 'suppressed', 'the session end and its idle job share the deferred item');
  assert.equal(shown.length, 1);
});

test('mixed rows keep the unanswered step, even with a different source using the same words', async t => {
  const { ask, wake, reply, clock, root, shown } = fixture(t);
  wake({ jobs: [reply] });
  const second = { ...question, question: 'Send the newsletter?' };
  const pending = ask({ question: undefined, choices: undefined, questions: [{ ...question, header: 'Docs' }, { ...second, header: 'News' }] });
  filePutOff(root, { ...question, source: reply.routineId });
  filePutOff(root, { ...second, source: 'session.other' });
  clock.waits[0].finish();
  const result = await pending;
  assert.deepEqual(result.suppressed, [question.question]);
  assert.deepEqual(shown, [{ ...second, other: true }]);
  assert.equal(openDecisions(root).length, 2);
  const again = ask(second);
  clock.waits.at(-1).finish();
  assert.equal((await again).status, 'suppressed');
});

test('old session updates have only the context pause, rechecking occupancy and publication at the boundary', async t => {
  const { ask, app, wake, clock, shown } = fixture(t);
  wake({ sessions: [{ name: 'docs', endedAt: iso(clock.now - 100_000) }] });
  const pending = ask();
  assert.equal(clock.waits[0].ms, 2_000);
  app.presence = () => ({ occupied: true });
  clock.waits[0].finish();
  assert.equal((await pending).status, 'recheck');
  app.presence = () => ({ occupied: false });
  const again = ask();
  app.context = false;
  clock.waits[1].finish();
  assert.equal((await again).status, 'recheck');
  assert.equal(shown.length, 0);
});

test('a real job wake binds the gate to that main turn only and publishes the explanation before opening', async t => {
  const root = mkdtempSync(join(tmpdir(), 'handoff-app-'));
  const clock = { now: Date.now() };
  const config = initialize(root, { cwd: root, now: iso(clock.now) });
  config.main.model = 'fixture/local';
  config.background.model = 'fixture/check';
  atomicJson(join(root, 'config.json'), config);
  const pi = fakePi(root);
  const shown = [];
  let tool;
  const app = await HobkinApplication.open(root, {
    createMain: options => { tool = createQuestionTool(options.askQuestion, root); return pi.createMain(options); },
    now: () => clock.now, intervalMs: 60000,
    askQuestion: async request => { shown.push(request); return 'no'; },
    runHarness: async () => { throw Error('No provider'); },
  });
  const control = pi.controls.get(app.runtime.main.sessionId);
  control.gate = Promise.withResolvers();
  control.started = Promise.withResolvers();
  t.after(async () => {
    control.gate.resolve();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  app.runner.jobIdle({ id: 'run', scheduleId: 'session.docs', title: 'Docs' }, 'Ready to publish.');
  const waking = app.tickWakes();
  await control.started.promise;
  const ask = () => tool.execute('q', question).then(result => result.details.status);
  assert.equal(await ask(), 'recheck', 'the hidden wake is not an explanation');
  const messages = app.runtime.messages();
  messages.push({ role: 'assistant', content: [{ type: 'text', text: 'The local docs passed all checks.' }], timestamp: clock.now });
  t.mock.method(app.runtime, 'messages', () => messages);
  const gate = app.runtime.mainTurn.handoff;
  gate.pause = async ms => { clock.now += ms; };
  assert.equal(await ask(), 'recheck', 'session text alone has not reached the dashboard');
  await app.refresh();
  assert.equal(await ask(), 'answered');
  // The model cannot read steering until the tool yields. Exercise native turn admission with a real abortable delay.
  Object.assign(app.runtime.main, { isStreaming: true, steer: async () => 'queued' });
  gate.pause = (_ms, signal) => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  const waiting = ask();
  const sent = await app.runtime.send('Already handled.', 'new-input');
  assert.equal(sent.queued, true);
  assert.equal(await waiting, 'suppressed');
  control.gate.resolve();
  await waking;
  assert.equal(await ask(), 'answered', 'ordinary requests do not inherit the wake');
  assert.equal(shown.length, 2);
});

test('context, steering and a prior direct user reply never turn into permission', async t => {
  const { ask, wake, reply, app, clock, shown } = fixture(t);
  const handoff = wake({ jobs: [reply] });
  app.context = false;
  assert.equal((await ask()).status, 'recheck');
  app.context = true;
  const waiting = ask();
  handoff.interrupt();
  assert.equal((await waiting).status, 'suppressed');
  reply.latestUserNote = { text: 'Already handled.', inReplyTo: question.question };
  wake({ jobs: [reply] });
  const repeated = ask();
  clock.waits.at(-1).finish();
  assert.equal((await repeated).status, 'suppressed');
  assert.equal(shown.length, 0);
});
