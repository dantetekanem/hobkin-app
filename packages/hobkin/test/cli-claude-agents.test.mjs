import test from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeAgents } from '../src/cli/claude-agents.mjs';

// The events the host's Claude stream gives for a run's subagents (`host/src/claude-code/stream.ts`).
const clock = (start = 10_000) => {
  const time = { now: start };
  return Object.assign(time, { tick: ms => { time.now += ms; }, read: () => time.now });
};
const start = (id, fields = {}) => ({
  type: 'subagent_start', toolCallId: id, name: 'Read the date', task: 'Run `date` with Bash.\nThen reply with it.',
  agentType: 'general-purpose', model: 'haiku', ...fields,
});
const step = (id, event) => ({ type: 'subagent_event', toolCallId: id, event });
const progress = (id, fields) => ({ type: 'subagent_progress', toolCallId: id, ...fields });
const callEnd = (id, text, isError = false) => ({ type: 'tool_execution_end', toolCallId: id, toolName: 'Agent', isError, result: { content: [{ type: 'text', text }] } });
const report = (id, ok, summary) => ({ type: 'subagent_report', toolCallId: id, name: 'Read the date', ok, summary, text: summary });
const rowsOf = (agents, run = 'run', active) => agents.snapshot(active)[run] ?? [];

test('a Claude Code subagent is a row from its call, with what Claude Code says it is doing, its model, tokens and steps', () => {
  const time = clock();
  const agents = new ClaudeAgents({ now: time.read });
  agents.observe('run', start('toolu_a'));
  assert.deepEqual(rowsOf(agents), [{
    key: 'toolu_a', name: 'Read the date', task: 'Run `date` with Bash.\nThen reply with it.', modelSlot: 'general-purpose',
    model: 'haiku', state: 'running', startedAt: 10_000, from: 'claude',
  }]);

  time.tick(1500);
  agents.observe('run', progress('toolu_a', { model: 'claude-haiku-5-5' }));
  agents.observe('run', step('toolu_a', { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'Bash', args: { command: 'date' } }));
  agents.observe('run', progress('toolu_a', { model: 'claude-haiku-5-5', tokens: 21_063 }));
  agents.observe('run', progress('toolu_a', { doing: 'Running Print current date', tool: 'Bash' }));
  const [running] = rowsOf(agents);
  assert.deepEqual([running.model, running.tokens, running.progress, running.phase], ['claude-haiku-5-5', 21_063, 'Running Print current date', 'Bash']);
  assert.deepEqual(running.steps.map(({ kind, name, state }) => [kind, name, state]), [['tool', 'Bash', 'running']]);

  agents.observe('run', step('toolu_a', { type: 'tool_execution_end', toolCallId: 'c1', toolName: 'Bash', isError: false, result: { content: [{ type: 'text', text: 'Sat 5 Dec 2026' }] } }));
  agents.observe('run', step('toolu_a', { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Sat 5 Dec 2026' }] } }));
  const [after] = rowsOf(agents);
  assert.deepEqual(after.steps.map(({ kind, name, state, output, text }) => [kind, name ?? text, state, output]), [
    ['tool', 'Bash', 'completed', 'Sat 5 Dec 2026'],
    ['assistant', 'Sat 5 Dec 2026', 'completed', undefined],
  ]);
});

test('a subagent ends with its report or its call\'s own result, and one still out when its run ended reads unknown', () => {
  const time = clock();
  const agents = new ClaudeAgents({ now: time.read });
  for (const id of ['bg_ok', 'bg_bad', 'fg_ok', 'fg_bad', 'lost']) agents.observe('run', start(id, { name: id }));
  agents.snapshot(new Set(['run']));
  time.tick(4000);
  agents.observe('run', report('bg_ok', true, 'All 48 tests pass'));
  agents.observe('run', report('bg_bad', false, 'Agent stalled.'));
  agents.observe('run', callEnd('fg_ok', '## The config sets port 3000\n\nNothing else.'));
  agents.observe('run', callEnd('fg_bad', 'Agent type not found', true));
  // A report that comes after the row ended changes nothing.
  agents.observe('run', report('fg_bad', true, 'Late'));

  const ended = Object.fromEntries(rowsOf(agents).map(({ name, state, summary, endedAt, progress }) => [name, [state, summary, endedAt, progress]]));
  assert.deepEqual(ended, {
    lost: ['running', undefined, undefined, undefined],
    bg_bad: ['failed', 'Agent stalled.', 14_000, undefined],
    fg_bad: ['failed', 'Agent type not found', 14_000, undefined],
    bg_ok: ['done', 'All 48 tests pass', 14_000, undefined],
    fg_ok: ['done', 'The config sets port 3000', 14_000, undefined],
  });

  // Its run ended, so nothing of it still runs: how the one never seen to end went is not known.
  const [lost] = rowsOf(agents, 'run', new Set());
  assert.deepEqual([lost.name, lost.state, lost.endedAt], ['lost', 'unknown', undefined]);
});

test('only a subagent\'s own start makes a row: other calls and events for a call it never saw change nothing', () => {
  const agents = new ClaudeAgents({ now: () => 1000 });
  const before = agents.snapshot();
  agents.observe('run', { type: 'tool_execution_start', toolCallId: 'p', toolName: 'spawn_agent', args: { name: 'scout' } });
  agents.observe('run', { type: 'tool_execution_end', toolCallId: 'p', toolName: 'spawn_agent', isError: false, result: { content: [] } });
  agents.observe('run', step('never', { type: 'tool_execution_start', toolCallId: 'x', toolName: 'Bash', args: {} }));
  agents.observe('run', progress('never', { doing: 'Running ls' }));
  agents.observe('run', report('never', true, 'Done'));
  agents.observe('run', null);
  assert.equal(agents.snapshot(), before, 'the same object comes back, so nothing is sent again');
  assert.deepEqual(before, {});
});

test('a run keeps at most 24 rows and each its last 16 steps, and a name or task is cut to fit', () => {
  const agents = new ClaudeAgents({ now: () => 1000 });
  agents.observe('run', start('first', { name: 'x'.repeat(300), task: 't'.repeat(3000) }));
  for (let index = 0; index < 20; index += 1) {
    agents.observe('run', step('first', { type: 'tool_execution_start', toolCallId: `c${index}`, toolName: 'Read', args: { file_path: `/f${index}` } }));
  }
  const [first] = rowsOf(agents);
  assert.equal(first.name.length, 80);
  assert.equal(first.task.length, 2000);
  assert.equal(first.steps.length, 16);
  assert.equal(first.steps.at(-1).input, JSON.stringify({ file_path: '/f19' }, null, 2));

  agents.observe('run', report('first', true, 'Done'));
  for (let index = 0; index < 30; index += 1) agents.observe('run', start(`more${index}`));
  const rows = rowsOf(agents);
  assert.equal(rows.length, 24);
  assert.equal(rows.some(row => row.key === 'first'), false, 'an ended row gives way first');
});
