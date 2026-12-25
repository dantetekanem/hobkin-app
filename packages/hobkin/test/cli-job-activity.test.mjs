import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { JobActivity, MOST_OUTPUT, MOST_STEPS } from '../src/cli/job-activity.mjs';
import { runStepOutput, runSteps, runStepsBefore } from '../src/cli/run-steps.mjs';
import * as activity from '../src/cli/job-activity.mjs';

const update = (type, extra = {}) => ({ type: 'message_update', assistantMessageEvent: { type, contentIndex: 0, ...extra } });

for (const [boundary, markHidden] of [
  ['event.display', event => { event.display = false; }],
  ['message.display', event => { event.message = { display: false }; }],
  ['assistantMessageEvent.display', event => { event.assistantMessageEvent.display = false; }],
  ['assistantMessageEvent.content.display', event => { event.assistantMessageEvent.content = { display: false }; }],
]) {
  test(`message updates stay hidden after ${boundary} is false`, () => {
    const feed = new JobActivity();
    feed.accept({ type: 'message_start', message: { role: 'assistant' } });
    feed.accept(update('text_delta', { delta: 'Public before' }));

    const hiddenUpdate = update('text_delta', { delta: 'HIDDEN_BOUNDARY' });
    markHidden(hiddenUpdate);
    feed.accept(hiddenUpdate);
    feed.accept(update('text_delta', { delta: 'HIDDEN_DELTA' }));
    feed.accept(update('text_end', { content: 'HIDDEN_UPDATE_FINAL' }));
    assert.deepEqual(feed.snapshot().map(entry => entry.text), ['Public before']);

    feed.accept({ type: 'message_end', message: { role: 'assistant', content: [
      { type: 'text', text: 'HIDDEN_MESSAGE_FINAL' },
    ] } });

    feed.accept({ type: 'message_start', message: { role: 'assistant' } });
    feed.accept(update('text_delta', { delta: 'Public after' }));
    feed.accept({ type: 'message_end', message: { role: 'assistant', content: [
      { type: 'text', text: 'Public after' },
    ] } });

    assert.deepEqual(feed.snapshot().map(entry => entry.text), ['Public before', 'Public after']);
  });
}

test('a snapshot is the same list while nothing in the feed changes, and a change copies only the entries it touched', () => {
  const feed = new JobActivity();
  feed.accept({ type: 'message_start', message: { role: 'assistant' } });
  feed.accept(update('text_delta', { delta: 'Looking' }));
  feed.accept({ type: 'tool_execution_start', toolCallId: 'a', toolName: 'read', args: { path: 'a' } });
  const first = feed.snapshot();
  assert.equal(feed.snapshot(), first, 'nothing changed');
  feed.accept(update('thinking_delta', { delta: 'never shown' }));
  feed.accept({ type: 'turn_start' });
  assert.equal(feed.snapshot(), first, 'events that show nothing change nothing');

  feed.accept({ type: 'tool_execution_end', toolCallId: 'a', toolName: 'read', result: { content: [{ type: 'text', text: 'A' }] } });
  const second = feed.snapshot();
  assert.notEqual(second, first);
  assert.equal(second[0], first[0], 'the words did not change');
  assert.equal(second[0].state, 'running', 'a tool finishing does not finish the assistant’s text block');
  assert.equal(second[1].state, 'completed');
  assert.equal(first[1].state, 'running', 'a list handed out is never rewritten');

  feed.accept(update('text_delta', { delta: ' around' }));
  const third = feed.snapshot();
  assert.deepEqual(third.map(entry => entry.text), ['Looking around', undefined]);
  assert.equal(third[1], second[1]);
  assert.equal(second[0].text, 'Looking');

  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Looking around' }] } });
  feed.accept({ type: 'message_start', message: { role: 'assistant' } });
  feed.accept(update('text_delta', { delta: 'Next' }));
  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'b', name: 'grep', arguments: {} }] } });
  assert.deepEqual(feed.snapshot().map(entry => entry.id), ['message:1:0', 'tool:a', 'tool:b'], 'a text its message dropped is gone');

  const bounded = new JobActivity({ most: 2 });
  for (const id of ['x', 'y']) bounded.accept({ type: 'tool_execution_start', toolCallId: id, toolName: 'read' });
  const full = bounded.snapshot();
  bounded.accept({ type: 'tool_execution_start', toolCallId: 'z', toolName: 'read' });
  assert.deepEqual(bounded.snapshot().map(entry => entry.id), ['tool:y', 'tool:z']);
  assert.equal(bounded.snapshot()[0], full[1], 'what stays keeps its copy');
});

test('each entry keeps when hobkin first saw it, and what comes after never moves it', () => {
  const start = Date.UTC(2026, 10, 14, 19, 26, 5);
  let now = start;
  const feed = new JobActivity({ now: () => now });
  feed.accept({ type: 'message_start', message: { role: 'assistant' } });
  feed.accept(update('text_delta', { delta: 'Looking' }));
  now += 2000;
  feed.accept(update('text_delta', { delta: ' around.' }));
  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [
    { type: 'text', text: 'Looking around.' },
    { type: 'toolCall', id: 't', name: 'bash', arguments: { command: 'ls' } },
  ] } });
  now += 1000;
  feed.accept({ type: 'tool_execution_start', toolCallId: 't', toolName: 'bash', args: { command: 'ls' } });
  now += 4000;
  feed.accept({ type: 'tool_execution_end', toolCallId: 't', toolName: 'bash', isError: false, result: { content: [{ type: 'text', text: 'a' }] } });
  assert.deepEqual(feed.snapshot().map(entry => [entry.id, entry.at]), [['message:1:0', start], ['tool:t', start + 2000]]);

  // A later call gets a time of its own.
  feed.accept({ type: 'tool_execution_start', toolCallId: 'u', toolName: 'read', args: { path: 'b' } });
  assert.deepEqual(feed.snapshot().map(entry => [entry.id, entry.at]), [['message:1:0', start], ['tool:t', start + 2000], ['tool:u', start + 7000]]);

  // Without a clock of its own it reads the system's.
  const plain = new JobActivity();
  const before = Date.now();
  plain.accept({ type: 'tool_execution_start', toolCallId: 'r', toolName: 'read', args: { path: 'a' } });
  const { at } = plain.snapshot()[0];
  assert.ok(at >= before && at <= Date.now());
});

test('public custom messages preserve complete Unicode display history', () => {
  const feed = new JobActivity();
  const text = '🌍你好'.repeat(12000);
  feed.accept({ type: 'message_end', message: { role: 'custom', display: true, content: 'Visible custom' } });
  feed.accept({ type: 'message_end', message: { role: 'custom', display: true, content: [{ type: 'text', text }] } });
  assert.deepEqual(feed.snapshot().map(entry => entry.text), ['Visible custom', text]);
});

test("a report one of the run's agents sent back is a step of its own: who sent it, its summary, and the report to open", () => {
  const feed = new JobActivity();
  const report = (name, ok, summary, content) => ({
    role: 'custom', customType: 'pi-extended-teams-report', display: true, content, details: { name, ok, summary, elapsedMs: 4000, tokens: 1200 },
  });
  const scout = report('scout', true, 'The redirect drops the session', '## Findings\nThe redirect drops the session cookie.');
  const lint = report('lint', false, 'Could not run the linter', [{ type: 'text', text: 'eslint is missing' }]);
  feed.accept({ type: 'message_start', message: scout });
  feed.accept({ type: 'message_end', message: scout });
  feed.accept({ type: 'message_start', message: lint });
  feed.accept({ type: 'message_end', message: lint });
  feed.accept({ type: 'message_end', message: { role: 'custom', display: true, content: 'Another custom note' } });

  const entries = feed.snapshot();
  assert.deepEqual(entries.map(({ kind, name, state }) => ({ kind, name, state })), [
    { kind: 'tool', name: 'agent_report', state: 'completed' },
    { kind: 'tool', name: 'agent_report', state: 'failed' },
    { kind: 'assistant', name: undefined, state: undefined },
  ]);
  assert.deepEqual(JSON.parse(entries[0].input), { name: 'scout', ok: true, summary: 'The redirect drops the session', elapsedMs: 4000, tokens: 1200 });
  assert.equal(entries[0].output, '## Findings\nThe redirect drops the session cookie.');
  assert.equal(entries[1].output, 'eslint is missing');
  assert.notEqual(entries[0].id, entries[1].id);
  assert.equal(entries[2].text, 'Another custom note', 'any other message shown to the user stays words');
});

test('persisted and queued handoffs produce one card in either order, without splitting live text', () => {
  const message = { role: 'custom', customType: 'pi-extended-teams-report', display: true, content: 'Whole report', details: { name: 'helper', summary: 'Done.', ok: true, tokens: 432, elapsedMs: 3052 } };
  const stored = { type: 'agent_report_persisted', message: { ...message, details: { ...message.details, runId: 'run-1', reportId: 'report-1', createdAt: 9200, elapsedMs: 3050 } } };
  const delivered = { type: 'message_end', message };
  for (const reversed of [false, true]) {
    const feed = new JobActivity();
    if (reversed) feed.accept(delivered);
    feed.accept(update('text_delta', { delta: 'First ' }));
    feed.accept(stored);
    feed.accept(stored);
    const early = feed.snapshot().filter(row => row.name === 'agent_report');
    assert.equal(early.length, 1);
    assert.equal(early[0].at, 9200);
    feed.accept(update('text_end', { content: 'First reply.' }));
    if (!reversed) feed.accept(delivered);
    const rows = feed.snapshot();
    assert.deepEqual(rows.filter(row => row.kind === 'assistant').map(row => row.text), ['First reply.']);
    assert.deepEqual(rows.filter(row => row.name === 'agent_report').map(row => row.id), [early[0].id]);
    feed.accept(delivered); // A second agent run can legitimately return identical words and usage.
    assert.equal(feed.snapshot().filter(row => row.name === 'agent_report').length, 2);
  }
});

test("agents that came back as one group each get a report step from the group's index, once, with where their report is kept", () => {
  const feed = new JobActivity();
  const team = 'session-01a21f24-9e6c';
  const member = (name, status, extra = {}) => ({
    name, status, runId: `run-${name}`, summary: `${name} summary`, outcome: 'succeeded', effectiveOutcome: 'succeeded',
    report: { id: `report:${name}`, path: `/Users/someone/.pi/agent/reports/${team}/${name}.md` }, ...extra,
  });
  const wake = members => ({
    role: 'custom', customType: 'pi-extended-teams-wake', display: false,
    content: `Completion group index:\n${JSON.stringify({ version: 1, groupId: 'group:abc', kind: 'settled', members })}\nUse the referenced full reports as needed.`,
    details: { completionGroup: { teamName: team, groupId: 'group:abc', deliveryId: 'delivery:1' } },
  });
  const arrive = message => {
    feed.accept({ type: 'message_start', message });
    feed.accept({ type: 'message_end', message });
  };

  arrive(wake([member('logic-lab', 'reported'), member('graph-lab', 'running')]));
  arrive(wake([member('logic-lab', 'reported'), member('graph-lab', 'failed', { outcome: 'failed', effectiveOutcome: 'failed', report: { path: '/etc/passwd' } })]));
  arrive({ role: 'custom', customType: 'pi-extended-teams-wake', display: false, content: 'Something else entirely' });

  const entries = feed.snapshot();
  assert.deepEqual(entries.map(({ name, state }) => ({ name, state })), [
    { name: 'agent_report', state: 'completed' },
    { name: 'agent_report', state: 'failed' },
  ], 'one step per agent that finished, never twice, and none for one still running');
  assert.deepEqual(JSON.parse(entries[0].input), { name: 'logic-lab', ok: true, summary: 'logic-lab summary', team, file: 'logic-lab.md' });
  assert.deepEqual(JSON.parse(entries[1].input), { name: 'graph-lab', ok: false, summary: 'graph-lab summary' }, 'a report kept anywhere but its team folder names no file');

  const details = { grouped: true, reportId: 'report:logic', runId: 'run-logic-lab', name: 'logic-lab', ok: true, summary: 'Full summary', elapsedMs: 3010, tokens: 38 };
  const persisted = { type: 'agent_report_persisted', message: { role: 'custom', customType: 'pi-extended-teams-report', display: true, details, content: 'Whole report.' } };
  feed.accept(persisted);
  arrive(wake([member('logic-lab', 'reported')]));
  const cards = feed.snapshot();
  assert.equal(cards.length, 2, 'group delivery and polling share one card per lifecycle');
  assert.equal(cards[0].output, 'Whole report.');
  assert.equal(JSON.parse(cards[0].input).tokens, 38);
});

test('a subagent that worked on after its call returned ends that call, and its report is a step keyed by the call', () => {
  const feed = new JobActivity();
  feed.accept({ type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'Agent', args: { description: 'Run the tests' } });
  feed.accept({ type: 'tool_execution_update', toolCallId: 'call-1', toolName: 'Agent', partialResult: { content: [{ type: 'text', text: 'Launched.' }] } });
  feed.accept(update('text_delta', { delta: 'Meanwhile ' }));
  const report = { type: 'subagent_report', toolCallId: 'call-1', name: 'Run the tests', ok: true, summary: 'All pass.', text: 'All pass.\nIn 2s.', elapsedMs: 65000, tokens: 5400 };
  feed.accept(report);
  feed.accept(update('text_end', { content: 'Meanwhile I read the docs.' }));
  feed.accept({ type: 'subagent_report', text: 'From no call.' });

  const entries = feed.snapshot();
  assert.deepEqual(entries.map(({ id, name, state, output }) => ({ id, name, state, output })), [
    { id: 'tool:call-1', name: 'Agent', state: 'completed', output: 'Launched.' },
    { id: 'message:0:0', name: undefined, state: 'completed', output: undefined },
    { id: 'tool:report-call-1', name: 'agent_report', state: 'completed', output: 'All pass.\nIn 2s.' },
  ], 'the call ends, the words it arrived in stay whole, and a report from no call is left out');
  assert.deepEqual(JSON.parse(entries[2].input), { name: 'Run the tests', ok: true, summary: 'All pass.', elapsedMs: 65000, tokens: 5400 });

  feed.accept({ ...report, ok: false, summary: 'It stopped.', text: 'It stopped.' });
  assert.deepEqual(feed.snapshot().slice(2).map(({ id, state, output }) => ({ id, state, output })), [
    { id: 'tool:report-call-1', state: 'failed', output: 'It stopped.' },
  ], 'a later report from the same agent, as after it was resumed, is written in place');

  const short = new JobActivity({ most: 2 });
  short.accept({ type: 'tool_execution_start', toolCallId: 'call-2', toolName: 'Agent' });
  short.accept({ type: 'tool_execution_start', toolCallId: 'read-1', toolName: 'read' });
  short.accept({ type: 'tool_execution_start', toolCallId: 'read-2', toolName: 'read' });
  short.accept({ ...report, toolCallId: 'call-2' });
  assert.deepEqual(short.snapshot().map(entry => entry.id), ['tool:read-2', 'tool:report-call-2'], 'a call the bounded feed let go is not drawn again');
});

test('text end releases a buffered reply even when the last delta already contained its full text', () => {
  const feed = new JobActivity();
  feed.accept(update('text_delta', { delta: 'Hello' }));
  assert.notEqual(feed.snapshot()[0].state, 'completed');
  feed.accept(update('text_end', { content: 'Hello' }));
  assert.equal(feed.snapshot()[0].state, 'completed');
});

test('compact RPC reconciles text and tool snapshots without duplicating streamed output', () => {
  const feed = new JobActivity();
  feed.accept({ type: 'message_start', message: { role: 'assistant' } });
  feed.accept(update('text_delta', { delta: 'Hel' }));
  feed.accept(update('text_delta', { delta: 'lo' }));
  feed.accept(update('text_end', { content: 'Hello!' }));
  feed.accept({ type: 'tool_execution_start', toolCallId: 't', toolName: 'read', args: { path: 'file.txt' } });
  feed.accept({ type: 'tool_execution_update', toolCallId: 't', toolName: 'read', partialResult: { content: [{ type: 'text', text: 'Part' }] } });
  assert.equal(feed.snapshot().at(-1).output, 'Part');
  feed.accept({ type: 'tool_execution_update', toolCallId: 't', toolName: 'read', partialResult: { content: [{ type: 'text', text: 'Partial' }] } });
  assert.equal(feed.snapshot().at(-1).output, 'Partial');
  feed.accept({ type: 'tool_execution_end', toolCallId: 't', isError: true, result: { content: [{ type: 'text', text: 'Failed to read' }], details: { internal: 'not display content' } } });
  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Hello!' }] } });
  feed.accept({ type: 'message_start', message: { role: 'assistant' } });
  feed.accept(update('text_delta', { delta: 'Next' }));
  const entries = feed.snapshot();
  assert.deepEqual(entries.map(({ id, at, ...entry }) => entry), [
    { kind: 'assistant', text: 'Hello!', state: 'completed' }, { kind: 'tool', name: 'read', state: 'failed', input: '{\n  "path": "file.txt"\n}', output: 'Failed to read' },
    { kind: 'assistant', text: 'Next', state: 'running' },
  ]);
  feed.accept(update('text_end', { content: 'Final' }));
  assert.equal(entries.at(-1).text, 'Next');
  feed.accept(update('text_delta', { contentIndex: 2, delta: 'Second block' }));
  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [
    { type: 'text', text: 'Final' }, { type: 'thinking', thinking: 'SECRET' }, { type: 'text', text: 'Reconciled' },
  ] } });
  assert.deepEqual(feed.snapshot().filter(entry => entry.kind === 'assistant').map(entry => entry.text), ['Hello!', 'Final', 'Reconciled']);
});

test('complete parent text, tool names, inputs and outputs survive beyond former preview limits', () => {
  const feed = new JobActivity();
  const text = 'Beginning\n' + 'x'.repeat(40000) + '\nEnd';
  const name = 'read'.repeat(50);
  feed.accept({ type: 'tool_execution_start', toolCallId: 'large', toolName: name, args: { text } });
  feed.accept({ type: 'tool_execution_end', toolCallId: 'large', result: { content: [{ type: 'text', text }] } });
  for (let i = 0; i < 100; i++) {
    feed.accept({ type: 'message_start', message: { role: 'assistant' } });
    feed.accept(update('text_delta', { delta: `${i}:${text}` }));
    feed.accept({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `${i}:${text}` }] } });
  }
  const entries = feed.snapshot();
  assert.equal(entries.length, 101);
  assert.equal(entries[0].name, name);
  assert.equal(entries[0].input, JSON.stringify({ text }, null, 2));
  assert.equal(entries[0].output, text);
  assert.equal(entries[1].text, `0:${text}`);
  assert.equal(entries[100].text, `99:${text}`);
});

test('authoritative message end removes superseded preview blocks', () => {
  const feed = new JobActivity();
  feed.accept(update('text_delta', { delta: 'Superseded' }));
  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [] } });
  assert.deepEqual(feed.snapshot(), []);
});

test('unsafe, hidden and malformed records are ignored; visible content stays terminal-safe', () => {
  const feed = new JobActivity();
  for (const event of [null, {}, { type: 'extension_ui_request', text: 'SECRET' },
    { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET', display: false }] } },
    update('thinking_delta', { delta: 'SECRET' }), { type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'SECRET' }] } },
    { type: 'message_end', message: { role: 'custom', content: 'SECRET' } },
    { type: 'message_start', message: { role: 'custom', display: false } }, update('text_delta', { delta: 'SECRET' }),
  ]) assert.doesNotThrow(() => feed.accept(event));
  assert.deepEqual(feed.snapshot(), []);
  feed.accept({ type: 'message_end', message: { role: 'custom' } });
  feed.accept({ type: 'message_start', display: false, message: { role: 'assistant' } });
  feed.accept(update('text_delta', { delta: 'SECRET' }));
  assert.deepEqual(feed.snapshot(), []);
  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [] } });
  feed.accept({ type: 'message_start', message: { role: 'assistant' } });
  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '\x1b[31mVisible\x1b[0m\r\x00' }, { type: 'toolCall', id: 'c', name: 'read', arguments: { path: 'file.txt' } }] } });
  feed.accept({ type: 'tool_execution_end', toolCallId: 'c', result: { content: [{ type: 'text', text: 'File content' }] } });
  assert.equal(feed.snapshot()[0].text, 'Visible');
  assert.equal(feed.snapshot()[1].state, 'completed');
  assert.equal(feed.snapshot()[1].input, '{\n  "path": "file.txt"\n}');
  assert.equal(feed.snapshot()[1].output, 'File content');
});

const child = (rootId, id, status = 'running', parentId = rootId) => ({
  id, parentId, rootId, depth: parentId === rootId ? 1 : 2, name: 'same name', status,
});
test('owned-publication projects exact ancestry, and a helper row says only who it is, how it stands and what it runs on', () => {
  assert.equal(typeof activity.OwnedActivity, 'function');
  const display = new activity.OwnedActivity();
  display.track('root');
  const rows = [
    { ...child('root', 'child'), model: 'openai-codex/gpt-6-luna', thinking: 'high', usage: { private: 'SECRET' }, lastActivityAt: 1, performance: { steps: ['SECRET'] } },
    child('root', 'grandchild', 'unknown', 'child'),
  ];
  const view = display.project(rows).root;
  assert.deepEqual(view, [
    { id: 'child', parentId: 'root', rootId: 'root', depth: 1, name: 'same name', state: 'running', model: 'openai-codex/gpt-6-luna', thinking: 'high' },
    { id: 'grandchild', parentId: 'child', rootId: 'root', depth: 2, name: 'same name', state: 'unknown' },
  ], 'a row that names no model or level leaves them out');
  view[1].state = 'completed';
  assert.equal(display.project(rows).root[1].state, 'unknown');
});

test('owned-publication retains unsettled and unknown roots and evicts only oldest settled display groups', () => {
  assert.equal(typeof activity.OwnedActivity, 'function');
  const display = new activity.OwnedActivity(), rows = [];
  for (const id of ['unsettled', 'unknown', 'active', ...Array.from({ length: 21 }, (_, i) => 'done' + i)]) {
    display.track(id);
    rows.push(child(id, id + ':child', id === 'unknown' ? 'unknown' : id === 'active' ? 'running' : 'completed'));
    if (id !== 'unsettled') display.settle(id);
  }
  const expected = ['unsettled', 'unknown', 'active', ...Array.from({ length: 20 }, (_, i) => 'done' + (i + 1))];
  assert.deepEqual(Object.keys(display.project(rows)), expected);
  assert.deepEqual(Object.keys(display.project(rows.toReversed())), expected, 'refresh does not resurrect evicted custody rows');
  assert.equal(rows.length, 24, 'display eviction never prunes lifecycle authority');
  const many = Array.from({ length: 40 }, (_, i) => child('active', 'bounded' + i));
  assert.equal(display.project([...rows, ...many]).active.length, 32);
});

test('codemode details preserve ordered call snapshots, including duplicate running ids', () => {
  const feed = new JobActivity();
  feed.accept({ type: 'tool_execution_start', toolCallId: 'outer', toolName: 'codemode', args: { code: 'await Promise.all(...)' } });
  const partial = calls => ({ content: [], details: { calls, fullOutputPath: '/tmp/codemode-output.txt', private: 'SECRET' } });
  feed.accept({ type: 'tool_execution_update', toolCallId: 'outer', toolName: 'codemode', partialResult: partial([
    { id: 'outer/?', name: 'read', args: '{"path":"a"}', status: 'running', private: 'SECRET' },
    { id: 'outer/?', name: 'grep', args: '{"pattern":"x"}', status: 'running' },
  ]) });
  const running = feed.snapshot().at(-1);
  feed.accept({ type: 'tool_execution_update', toolCallId: 'outer', toolName: 'codemode', partialResult: partial([
    { id: 'outer/2', name: 'read', args: '{"path":"a"}', status: 'ok', durationMs: 12, cost: 0 },
    { id: 'outer/?', name: 'grep', args: '{"pattern":"x"}', status: 'running' },
  ]) });

  const updated = feed.snapshot().at(-1);
  assert.deepEqual(updated.codemode.calls.map(({ id, name, status }) => [id, name, status]), [
    ['outer/2', 'read', 'ok'], ['outer/?', 'grep', 'running'],
  ]);
  assert.equal(running.codemode.calls[0].id, 'outer/?', 'prior snapshots are not rewritten');
  assert.equal(updated.codemode.fullOutputPath, '/tmp/codemode-output.txt');
  assert.doesNotMatch(JSON.stringify(updated.codemode), /SECRET|private/);
  assert.deepEqual(Object.keys(updated.codemode.calls[0]).sort(), ['args', 'cost', 'durationMs', 'id', 'name', 'status']);
  assert.equal(updated.codemode.calls[0].cost, 0);
});

test('codemode partial output and nested errors stay separate from parent failure', () => {
  const feed = new JobActivity();
  feed.accept({ type: 'tool_execution_start', toolCallId: 'failed-script', toolName: 'codemode', args: { code: 'text(await tools.read(...))' } });
  feed.accept({ type: 'tool_execution_update', toolCallId: 'failed-script', toolName: 'codemode', partialResult: {
    content: [{ type: 'text', text: 'partial script output' }],
    details: { calls: [{ id: 'failed-script/1', name: 'read', args: '{}', status: 'error', error: 'read failed', durationMs: 4 }] },
  } });
  feed.accept({ type: 'tool_execution_end', toolCallId: 'failed-script', toolName: 'codemode', isError: true, result: {
    content: [{ type: 'text', text: 'partial script output' }],
    details: { calls: [{ id: 'failed-script/1', name: 'read', args: '{}', status: 'error', error: 'read failed', durationMs: 4 }] },
  } });

  const [entry] = feed.snapshot();
  assert.equal(entry.state, 'failed');
  assert.equal(entry.output, 'partial script output');
  assert.equal(entry.codemode.calls[0].status, 'error');
  assert.equal(entry.codemode.calls[0].error, 'read failed');
});

test('a tool run through use_tool is one step under its own name, live and read back from the saved session', () => {
  const live = new JobActivity();
  const call = { type: 'toolCall', id: 'use', name: 'use_tool', arguments: { name: 'task_update', input: '{"id":"4","status":"done"}' } };
  const result = { content: [{ type: 'text', text: 'Updated 4.' }], details: { id: '4' } };
  live.accept({ type: 'message_start', message: { role: 'assistant' } });
  live.accept({ type: 'message_end', message: { role: 'assistant', content: [call] } });
  live.accept({ type: 'tool_execution_start', toolCallId: 'use', toolName: 'use_tool', args: call.arguments });
  live.accept({ type: 'tool_execution_start', toolCallId: 'use/1', toolName: 'task_update', args: { id: '4', status: 'done' }, parentToolCallId: 'use' });
  live.accept({ type: 'tool_execution_end', toolCallId: 'use/1', toolName: 'task_update', result, parentToolCallId: 'use' });
  live.accept({ type: 'tool_execution_end', toolCallId: 'use', toolName: 'use_tool', result });

  const [step, ...others] = live.snapshot();
  assert.deepEqual(others, []);
  assert.equal(step.name, 'task_update');
  assert.deepEqual(JSON.parse(step.input), { id: '4', status: 'done' });
  assert.equal(step.output, 'Updated 4.');
  assert.equal(step.state, 'completed');

  const saved = new JobActivity();
  saved.accept({ type: 'message_end', message: { role: 'assistant', content: [call] } });
  saved.accept({ type: 'tool_execution_end', toolCallId: 'use', toolName: 'use_tool', result });
  assert.deepEqual(saved.snapshot().map(({ name, input, output }) => ({ name, input, output })), [{ name: step.name, input: step.input, output: step.output }]);

  const broken = new JobActivity();
  broken.accept({ type: 'tool_execution_start', toolCallId: 'bad', toolName: 'use_tool', args: { input: '{' } });
  broken.accept({ type: 'tool_execution_start', toolCallId: 'half', toolName: 'use_tool', args: { name: 'task_update', input: '{"id":' } });
  assert.deepEqual(broken.snapshot().map(({ name }) => name), ['use_tool', 'task_update']);
  assert.match(broken.snapshot()[1].input, /\{"id":/, 'words that are not an input are shown as they came');
});

test('a call a codemode script made names the script call it belongs to, and a call the model made names none', () => {
  const feed = new JobActivity();
  feed.accept({ type: 'tool_execution_start', toolCallId: 'script', toolName: 'codemode', args: { code: 'await tools.read({ path: "a" })' } });
  // Pi gives a nested call its own events, with the id of the call that made it (`nested-tool-calls.js`).
  feed.accept({ type: 'tool_execution_start', toolCallId: 'script/1', toolName: 'read', args: { path: 'a' }, parentToolCallId: 'script' });
  feed.accept({ type: 'tool_execution_end', toolCallId: 'script/1', toolName: 'read', isError: true, result: { content: [{ type: 'text', text: 'no such file' }] }, parentToolCallId: 'script' });
  // A feed that first hears of a nested call at its end still links it.
  feed.accept({ type: 'tool_execution_end', toolCallId: 'script/2', toolName: 'bash', result: { content: [{ type: 'text', text: 'ok' }] }, parentToolCallId: 'script' });
  feed.accept({ type: 'tool_execution_start', toolCallId: 'after', toolName: 'bash', args: { command: 'ls' }, parentToolCallId: '' });

  const [script, read, bash, after] = feed.snapshot();
  assert.equal(Object.hasOwn(script, 'parent'), false);
  assert.equal(read.parent, 'tool:script');
  assert.equal(read.state, 'failed');
  assert.equal(bash.parent, 'tool:script');
  assert.equal(Object.hasOwn(after, 'parent'), false, 'an empty parent id is none');
});

test('codemode metadata is bounded and private details from other tools remain excluded', () => {
  const feed = new JobActivity();
  feed.accept({ type: 'tool_execution_update', toolCallId: 'other', toolName: 'read', partialResult: {
    content: [{ type: 'text', text: 'public' }],
    details: { calls: [{ id: 'secret', name: 'private', args: 'SECRET', status: 'ok' }], fullOutputPath: '/private/path' },
  } });
  feed.accept({ type: 'tool_execution_update', toolCallId: 'bad-codemode', toolName: 'codemode', partialResult: {
    content: [], details: { calls: 'malformed', private: 'SECRET' },
  } });
  feed.accept({ type: 'tool_execution_update', toolCallId: 'bad-status', toolName: 'codemode', partialResult: {
    content: [], details: { calls: [{ id: 'bad', name: 'read', args: '{}', status: 'unknown' }] },
  } });
  feed.accept({ type: 'tool_execution_update', toolCallId: 'bounded', toolName: 'codemode', partialResult: {
    content: [], details: { calls: Array.from({ length: 150 }, (_, index) => ({
      id: `outer/${index}`, name: 'x'.repeat(200), args: 'a'.repeat(2000), status: 'ok', durationMs: -1,
      error: 'e'.repeat(2000), cost: Infinity, private: 'SECRET',
    })) },
  } });

  const entries = feed.snapshot();
  assert.equal(Object.hasOwn(entries[0], 'codemode'), false);
  assert.equal(Object.hasOwn(entries[1], 'codemode'), false, 'malformed metadata is unknown');
  assert.equal(Object.hasOwn(entries[2], 'codemode'), false, 'unknown statuses make metadata unknown');
  assert.equal(entries[3].codemode.calls.length, 100);
  assert.equal(entries[3].codemode.calls[0].name.length <= 120, true);
  assert.equal(entries[3].codemode.calls[0].args.length <= 500, true);
  assert.equal(entries[3].codemode.calls[0].error.length <= 1000, true);
  assert.equal(Object.hasOwn(entries[3].codemode.calls[0], 'durationMs'), false);
  assert.equal(Object.hasOwn(entries[3].codemode.calls[0], 'cost'), false);
  assert.doesNotMatch(JSON.stringify(entries), /SECRET|private|Infinity/);
});

// Every read of an entry by its place in the feed, counted. A snapshot or a delta that walks the whole feed reads all of them.
const counted = feed => {
  let reads = 0;
  feed.entries = new Proxy(feed.entries, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  return () => { const n = reads; reads = 0; return n; };
};

test('a word on the last of 1,000 entries reads only the end of the feed, and its snapshot replaces only that entry', () => {
  const feed = new JobActivity();
  for (let i = 0; i < 999; i++) feed.accept({ type: 'tool_execution_end', toolCallId: `t${i}`, toolName: 'read', result: { content: [{ type: 'text', text: 'ok' }] } });
  feed.accept({ type: 'message_start', message: { role: 'assistant' } });
  feed.accept(update('text_delta', { delta: 'Reading' }));
  const before = feed.snapshot();
  const reads = counted(feed);

  feed.accept(update('text_delta', { delta: ' on' }));
  const after = feed.snapshot();
  assert.ok(reads() < 10, 'the delta and the snapshot read only the end');
  assert.notEqual(after, before);
  assert.equal(after.length, 1000);
  assert.equal(after.at(-1).text, 'Reading on');
  assert.equal(before.at(-1).text, 'Reading', 'a list handed out is never rewritten');
  assert.ok(after.slice(0, 999).every((entry, i) => entry === before[i]), 'every entry that did not change keeps its object');

  feed.accept({ type: 'tool_execution_start', toolCallId: 'new', toolName: 'grep' });
  const grown = feed.snapshot();
  assert.ok(reads() < 10, 'a new entry is added at the end');
  assert.equal(grown.length, 1001);
  assert.equal(grown[999], after[999]);
  assert.equal(grown.at(-1).id, 'tool:new');

  // The message's end drops nothing here, a filter that keeps every entry, and the list is built whole again with the same objects.
  feed.accept({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Reading on' }] } });
  const ended = feed.snapshot();
  assert.ok(ended.every((entry, i) => entry === grown[i] || (entry.kind === 'assistant' && entry.text === 'Reading on' && entry.state === 'completed')), 'only the message that finished changes');
  const trimmed = new JobActivity({ most: 3 });
  for (const id of ['a', 'b', 'c']) trimmed.accept({ type: 'tool_execution_start', toolCallId: id, toolName: 'read' });
  const kept = trimmed.snapshot();
  trimmed.accept({ type: 'tool_execution_update', toolCallId: 'c', toolName: 'read', partialResult: { content: [{ type: 'text', text: 'half' }] } });
  trimmed.accept({ type: 'tool_execution_start', toolCallId: 'd', toolName: 'read' });
  const next = trimmed.snapshot();
  assert.deepEqual(next.map(entry => entry.id), ['tool:b', 'tool:c', 'tool:d'], 'after a trim the list is built whole');
  assert.equal(next[0], kept[1]);
  assert.notEqual(next[1], kept[2]);
  assert.equal(next[1].output, 'half');
});

// What a step reads as, without when hobkin or Pi first saw it.
const timeless = ({ at, ...step }) => step;

test('a feed keeps 200 steps and a bounded output, and the saved session still has the rest', t => {
  const folder = mkdtempSync(join(tmpdir(), 'hobkin-run-steps-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'run.jsonl');
  const session = SessionManager.open(file, folder, folder);
  const feed = new JobActivity({ most: MOST_STEPS, mostOutput: MOST_OUTPUT });
  // As a run streams through Pi, which saves each message when it ends.
  const say = message => {
    feed.accept({ type: 'message_start', message });
    feed.accept({ type: 'message_end', message });
    session.appendMessage(message);
  };
  const long = 'a line of test output\n'.repeat(2000);
  say({ role: 'user', content: 'Fix the job.', timestamp: Date.now() });
  for (let i = 0; i < 150; i++) {
    const call = { type: 'toolCall', id: `call-${i}`, name: 'bash', arguments: { command: `npm test -- ${i}` } };
    say({ role: 'assistant', content: [{ type: 'text', text: `Running part ${i}.` }, call], stopReason: 'toolUse', timestamp: Date.now() });
    feed.accept({ type: 'tool_execution_start', toolCallId: call.id, toolName: 'bash', args: call.arguments });
    const content = [{ type: 'text', text: i === 149 ? long : `ok ${i}` }];
    feed.accept({ type: 'tool_execution_end', toolCallId: call.id, toolName: 'bash', result: { content }, isError: false });
    say({ role: 'toolResult', toolCallId: call.id, toolName: 'bash', content, isError: false, timestamp: Date.now() });
  }

  const kept = feed.snapshot();
  assert.equal(kept.length, 200, 'the newest 200 of 300 steps');
  const last = kept.at(-1);
  assert.equal(last.outputLength, long.length);
  assert.ok(last.output.length <= MOST_OUTPUT + 3);
  assert.ok(last.output.startsWith(long.slice(0, 4096)) && last.output.endsWith(long.slice(-4096)), 'its first and last 4 KB');
  assert.equal(kept.at(-3).outputLength, undefined, 'a short output is whole');

  const older = runStepsBefore(file, { before: kept[0].id });
  assert.equal(older.steps.length, 100, 'the saved session has the 100 steps the feed let go');
  assert.equal(older.more, false);
  assert.deepEqual([older.steps[0].id, older.steps.at(-1).id], ['message:3:0', 'tool:call-49']);
  const page = runStepsBefore(file, { before: kept[0].id, most: 30 });
  assert.deepEqual(page.steps.map(timeless), older.steps.slice(-30).map(timeless), 'a page is the steps right before, newest last');
  assert.equal(page.more, true);
  const newest = runStepsBefore(file, { most: 200 });
  assert.deepEqual(newest.steps.map(timeless), kept.map(timeless), 'a saved step reads as the live one did');
  assert.deepEqual(runStepOutput(file, 'tool:call-149'), { id: 'tool:call-149', output: long, length: long.length });
  assert.equal(runStepOutput(file, 'tool:nowhere'), null);

  // A word on the newest step leaves every other step the same object.
  feed.accept({ type: 'message_start', message: { role: 'assistant' } });
  feed.accept({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Done' } });
  const next = feed.snapshot();
  assert.ok(next.slice(0, 198).every((step, i) => step === kept[i + 1]));
});

test('a saved run cut short in its last line still reads, a file that is not a session is refused, and a step it numbers otherwise is found by time', async t => {
  const { appendFileSync, writeFileSync } = await import('node:fs');
  const folder = mkdtempSync(join(tmpdir(), 'hobkin-run-steps-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'run.jsonl');
  const session = SessionManager.open(file, folder, folder);
  session.appendMessage({ role: 'user', content: 'Look.', timestamp: Date.now() });
  for (const id of ['a', 'b']) {
    session.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', arguments: { path: id } }], timestamp: Date.now() });
    session.appendMessage({ role: 'toolResult', toolCallId: id, toolName: 'read', content: [{ type: 'text', text: `file ${id}` }], isError: id === 'b', timestamp: Date.now() });
  }
  appendFileSync(file, '{"type":"message","id":"half');

  const { steps } = runStepsBefore(file);
  assert.deepEqual(steps.map(({ id, state, output }) => [id, state, output]), [['tool:a', 'completed', 'file a'], ['tool:b', 'failed', 'file b']]);
  const later = runStepsBefore(file, { before: 'message:99:0', at: steps[1].at + 1000 });
  assert.deepEqual([later.found, later.steps.map(step => step.id)], [false, ['tool:a', 'tool:b']], 'what was saved before that time');
  assert.equal(runStepsBefore(file, { before: 'message:99:0' }).found, false);

  writeFileSync(join(folder, 'other.jsonl'), '{"type":"note"}\n');
  assert.throws(() => runStepsBefore(join(folder, 'other.jsonl')), /Unsupported Pi session format/);
});

test('a feed at its cap that takes a new step keeps the objects of the steps that stay, and copies only the new one', t => {
  const feed = new JobActivity({ most: MOST_STEPS, mostOutput: MOST_OUTPUT });
  const step = i => feed.accept({ type: 'tool_execution_start', toolCallId: `c${i}`, toolName: 'read', args: { path: `f${i}` } });
  for (let i = 0; i < MOST_STEPS; i++) step(i);
  const full = feed.snapshot();
  const copies = t.mock.method(feed, 'copyOf');
  step(MOST_STEPS);
  const next = feed.snapshot();
  assert.equal(next.length, MOST_STEPS);
  assert.ok(next.slice(0, -1).every((entry, i) => entry === full[i + 1]), 'what stays is the same object, one place up');
  assert.equal(next.at(-1).id, `tool:c${MOST_STEPS}`);
  for (let i = MOST_STEPS + 1; i < MOST_STEPS + 1000; i++) {
    step(i);
    feed.snapshot();
  }
  assert.ok(copies.mock.callCount() <= 1000, `${copies.mock.callCount()} copies for 1,000 steps past the cap`);
  assert.deepEqual(feed.snapshot().map(entry => entry.id), feed.entries.map(entry => entry.id));
});

test('a long saved run reads back in a time that grows with its length, not with its square', t => {
  const folder = mkdtempSync(join(tmpdir(), 'hobkin-run-steps-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'long.jsonl');
  // 20,000 tool calls, each said and answered: 40,000 steps, as a run that works for hours saves them.
  const start = Date.parse('2026-11-01T09:00:00.000Z');
  const lines = [JSON.stringify({ type: 'session', version: 3, id: 'long', timestamp: new Date(start).toISOString(), cwd: '/work' })];
  let parent = null;
  const save = message => {
    const id = `e${lines.length}`;
    const at = start + lines.length * 10;
    lines.push(JSON.stringify({ type: 'message', id, parentId: parent, timestamp: new Date(at).toISOString(), message: { ...message, timestamp: at } }));
    parent = id;
  };
  for (let i = 0; i < 20_000; i++) {
    save({ role: 'assistant', content: [{ type: 'text', text: `Step ${i}.` }, { type: 'toolCall', id: `c${i}`, name: 'bash', arguments: { command: `echo ${i}` } }] });
    save({ role: 'toolResult', toolCallId: `c${i}`, toolName: 'bash', content: [{ type: 'text', text: `${i}` }], isError: false });
  }
  writeFileSync(file, `${lines.join('\n')}\n`);

  const started = performance.now();
  const steps = runSteps(file);
  const ms = performance.now() - started;
  assert.equal(steps.length, 40_000);
  assert.deepEqual([steps[1].output, steps.at(-1).output], ['0', '19999']);
  // Read as before, each message's end looked at every step so far: 8 s on the machine this was written on.
  assert.ok(ms < 1500, `${ms.toFixed(0)} ms for 40,000 steps`);
});
