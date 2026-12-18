import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initialize, loadConfig, readPersona } from '../src/cli/config.mjs';
import { readEvents, recordEvent, recordEvents } from '../src/cli/events.mjs';
import { addMemory, publicMemoryLineOffers, recallMemories } from '../src/cli/memories.mjs';
import { readMemoryUse, recordMemoryUse } from '../src/cli/memory-use.mjs';
import { formatMemoryTreeSummary, formatTreeBranch } from '../src/cli/memory-tree.mjs';
import { clientNoticesToPost, markClientNoticesPosted, postClientNotice } from '../src/cli/client-notices.mjs';
import { inboxToPost, markInboxPosted, remind } from '../src/cli/inbox.mjs';
import { ClaudeAgents } from '../src/cli/claude-agents.mjs';
import { AgentScheduleRunner } from '../src/cli/agent-schedule-runner.mjs';
import { fileDecision, latestAnswer, openDecisions, answerDecision } from '../src/cli/decisions.mjs';
import { Desk } from '../src/cli/desk-queue.mjs';
import { readDay } from '../src/cli/day.mjs';
import { readBriefState, writeBriefState } from '../src/cli/brief.mjs';
import { runCanvasCommand } from '../src/cli/canvas.mjs';
import { tickCatchUp } from '../src/cli/catch-up.mjs';
import hobkinExtension from '../src/cli/hobkin-extension.mjs';

function tempRoot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-redundancy-s01-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initialize(dir, { cwd: dir });
  return dir;
}

function spyMethod(target, method) {
  const original = target[method];
  const calls = [];
  target[method] = function wrapped(...args) {
    calls.push(args);
    return original.apply(this, args);
  };
  return {
    calls,
    countMatching: pred => calls.filter(args => pred(args)).length,
    restore: () => { target[method] = original; },
  };
}

test('events.mjs: readEvents caches parsed monthly JSONL across repeated reads and invalidates on write', t => {
  const root = tempRoot(t);
  const t1 = Date.parse('2026-11-10T10:00:00Z');
  const t2 = Date.parse('2026-11-10T11:00:00Z');
  recordEvent(root, 'presence', { kind: 'first' }, t1);
  recordEvent(root, 'presence', { kind: 'returned', awayMs: 900000 }, t2);

  const parseSpy = spyMethod(JSON, 'parse');
  t.after(() => parseSpy.restore());

  const first = readEvents(root, { since: t1 - 1000 });
  assert.equal(first.length, 2);
  assert.deepEqual(first.map(e => e.kind), ['first', 'returned']);
  assert.equal(parseSpy.calls.length, 2);

  // 10 repeated reads perform zero additional JSON.parse calls.
  for (let i = 0; i < 10; i += 1) {
    const again = readEvents(root, { since: t1 - 1000 });
    assert.equal(again.length, 2);
  }
  assert.equal(parseSpy.calls.length, 2);

  // Appending invalidates the file version and immediately reflects the new events.
  recordEvents(root, [
    ['report_read', { id: 'r1', ms: 1000 }],
    ['report_read', { id: 'r2', ms: 2000 }],
  ], t2 + 1000);
  const after = readEvents(root, { since: t1 - 1000 });
  assert.equal(after.length, 4);
  assert.equal(parseSpy.calls.length, 6);
});

test('memories.mjs & memory-tree.mjs: cached memory reads, direct O(1) recall by name, and zero memory reads in formatMemoryTreeSummary', t => {
  const root = tempRoot(t);
  const now = Date.parse('2026-11-15T12:00:00Z');
  for (let i = 0; i < 12; i += 1) {
    addMemory(root, {
      name: `fact-${i}`,
      kind: 'user',
      description: `Distinct fact number ${i} about workspace alpha${i} beta${i}`,
      text: `Detailed note for item ${i}.`,
    }, { by: { kind: 'main' }, now: now + i * 1000 });
  }
  recordMemoryUse(root, { kind: 'recall', names: ['fact-0', 'fact-1'], by: 'main' }, { now });

  const parseSpy = spyMethod(JSON, 'parse');
  const lstatSpy = spyMethod(fs, 'lstatSync');
  t.after(() => {
    parseSpy.restore();
    lstatSpy.restore();
  });

  // 1. recallMemories by exact name touches only that single memory file (1 lstat, 0 extra parses since scan cached it).
  const recalled = recallMemories(root, { name: 'fact-7' }, { private: true, now });
  assert.equal(recalled.length, 1);
  assert.equal(recalled[0].name, 'fact-7');
  const factStats = lstatSpy.calls.map(a => String(a[0] ?? '')).filter(p => p.includes('/memories/fact-'));
  assert.equal(factStats.length, 1);
  assert.ok(factStats[0].endsWith('/fact-7.md'));
  assert.equal(parseSpy.calls.length, 0);

  // Repeated recall of the same unchanged file performs 0 JSON.parse calls.
  for (let i = 0; i < 5; i += 1) {
    assert.equal(recallMemories(root, { name: 'fact-7' }, { private: true, now })[0].name, 'fact-7');
  }
  assert.equal(parseSpy.calls.length, 0);

  // 2. formatMemoryTreeSummary never reads memory files or memory-use.jsonl.
  const beforeTree = lstatSpy.calls.length;
  const beforeTreeParses = parseSpy.calls.length;
  assert.equal(formatMemoryTreeSummary(root, { private: true, now }), '');
  const treePaths = lstatSpy.calls.slice(beforeTree).map(a => String(a[0] ?? ''));
  assert.equal(treePaths.filter(p => p.includes('/memories/') || p.includes('memory-use.jsonl')).length, 0);
  assert.equal(parseSpy.calls.length, beforeTreeParses);

  // 3. Denied private branch skips all memory and routine disk reads.
  const beforeDenied = lstatSpy.calls.length;
  const denied = formatTreeBranch(root, 'finances', { private: false, now });
  assert.match(denied, /private and not available/);
  assert.equal(lstatSpy.calls.length, beforeDenied);

  // 4. readMemoryUse caches parsed entries across repeated calls (2 lines parsed once across 8 calls).
  const beforeUseParses = parseSpy.calls.length;
  for (let i = 0; i < 8; i += 1) {
    const uses = readMemoryUse(root, { days: 30, now });
    assert.equal(uses.length, 2);
  }
  assert.equal(parseSpy.calls.length - beforeUseParses, 2);

  // 5. publicMemoryLineOffers caches changes.jsonl across repeated project() refreshes.
  const msg = { id: 'n1', role: 'notice', content: 'Added', memory: { name: 'fact-0', did: 'added', change: 'nonexistent' } };
  const beforeChanges = parseSpy.calls.length;
  for (let i = 0; i < 6; i += 1) {
    const out = publicMemoryLineOffers(root, [msg], 'stamp-1', now);
    assert.equal(out.length, 1);
  }
  assert.equal(parseSpy.calls.length - beforeChanges, 12);
});

test('config.mjs, client-notices.mjs, inbox.mjs, and brief.mjs: version-cached reads and preserved behavior', t => {
  const root = tempRoot(t);
  const now = Date.parse('2026-11-15T12:00:00Z');
  writeBriefState(root, { lastSeenAt: new Date(now).toISOString() });

  const parseSpy = spyMethod(JSON, 'parse');
  t.after(() => parseSpy.restore());

  // Config + persona parse config.json at most once across repeated lookups, returning detached mutable copies.
  const c1 = loadConfig(root);
  c1.concurrency = 99;
  for (let i = 0; i < 8; i += 1) {
    assert.equal(loadConfig(root).concurrency, 2);
    assert.equal(readPersona(root), 'Normal');
  }
  assert.ok(parseSpy.calls.length <= 1, `expected <= 1 config parse, got ${parseSpy.calls.length}`);

  // Brief state cached across repeated reads (0 extra parses after initial warm read).
  const beforeBrief = parseSpy.calls.length;
  for (let i = 0; i < 8; i += 1) {
    assert.equal(readBriefState(root).lastSeenAt, new Date(now).toISOString());
  }
  assert.ok(parseSpy.calls.length - beforeBrief <= 1);

  // Client notices: cached reads across 6 calls + batched mark posted.
  for (let i = 0; i < 5; i += 1) postClientNotice(root, { key: `k:${i}`, line: `Notice ${i}` }, now);
  const beforeNoticeParses = parseSpy.calls.length;
  let pending;
  for (let i = 0; i < 6; i += 1) pending = clientNoticesToPost(root);
  assert.equal(pending.length, 5);
  assert.equal(parseSpy.calls.length - beforeNoticeParses, 5);
  markClientNoticesPosted(root, pending);
  assert.equal(clientNoticesToPost(root).length, 0);

  // Inbox: cached reads across 6 calls + batched mark posted.
  for (let i = 0; i < 4; i += 1) remind(root, { words: [`Task ${i}`], on: '2026-11-15', from: 'test' }, now);
  const beforeInboxParses = parseSpy.calls.length;
  let due;
  for (let i = 0; i < 6; i += 1) due = inboxToPost(root, now);
  assert.equal(due.length, 4);
  assert.equal(parseSpy.calls.length - beforeInboxParses, 4);
  markInboxPosted(root, due);
  assert.equal(inboxToPost(root, now).length, 0);
});

test('ClaudeAgents.snapshot(active) preserves fast path when active set changes nothing', () => {
  let clock = 1_000_000;
  const agents = new ClaudeAgents({ now: () => clock });
  agents.observe('run-1', { type: 'subagent_start', toolCallId: 'c1', name: 'Worker', task: 'Do work' });
  const active = new Set(['run-1']);

  const first = agents.snapshot(active);
  assert.equal(first['run-1'].length, 1);
  assert.equal(first['run-1'][0].state, 'running');

  let projectCalls = 0;
  const origProject = agents.project.bind(agents);
  agents.project = (...args) => { projectCalls += 1; return origProject(...args); };

  for (let i = 0; i < 10; i += 1) {
    assert.equal(agents.snapshot(active), first);
  }
  assert.equal(projectCalls, 0);

  clock += 5000;
  const ended = agents.snapshot(new Set());
  assert.equal(ended['run-1'][0].state, 'unknown');
  assert.equal(projectCalls, 1);
});

test('AgentScheduleRunner.tick() invokes alive once per owner and saves once when a dead owner has multiple live schedules', t => {
  const root = tempRoot(t);
  let now = Date.parse('2026-11-15T12:00:00Z');
  let changes = 0;
  const runner = new AgentScheduleRunner({ root, now: () => now, onChange: () => { changes += 1; } });
  const owner = { kind: 'hobkin', id: 'abcd1234' };
  for (let i = 0; i < 4; i += 1) {
    runner.make(owner, root, { name: `Sched ${i}`, note: 'Check', in: '1h' });
  }
  changes = 0;
  let aliveCalls = 0;
  runner.tick({
    alive: who => {
      aliveCalls += 1;
      return who.id !== owner.id;
    },
  });
  assert.equal(aliveCalls, 1);
  assert.equal(changes, 1);
  assert.equal(runner.live(owner), 0);
  assert.deepEqual(runner.wakesFor(owner), []);
});

test('catch-up.mjs and desk-queue.mjs: idle ticks do zero event-log and day.json parses', t => {
  const root = tempRoot(t);
  const now = Date.parse('2026-11-15T06:00:00Z');
  recordEvent(root, 'presence', { kind: 'first' }, now - 8 * 86400000);
  writeFileSync(join(root, 'runtime', 'day.json'), JSON.stringify({ version: 1, date: '2026-11-15', timezone: 'UTC', workDay: true, events: [] }));
  writeFileSync(join(root, 'ui-settings.json'), JSON.stringify({ soundQuietHours: { enabled: true, start: '22:00', end: '07:00' } }));

  const app = { now: () => now, snapshot: { reports: [{ id: 'r1', scheduleId: 'check', at: new Date(now).toISOString() }] } };
  tickCatchUp(root, app);

  const parseSpy = spyMethod(JSON, 'parse');
  t.after(() => parseSpy.restore());

  for (let i = 0; i < 10; i += 1) {
    app.snapshot = { reports: [{ id: 'r1', scheduleId: 'check', at: new Date(now).toISOString() }] };
    tickCatchUp(root, app);
  }
  assert.equal(parseSpy.calls.length, 0);

  const desk = new Desk({ root, now: () => now, timeZone: 'UTC' });
  const presence = { seenAt: now, occupied: false };
  for (let i = 0; i < 10; i += 1) {
    assert.deepEqual(desk.route([], { presence }), []);
    assert.equal(desk.look({ presence }), false);
  }
  assert.equal(parseSpy.calls.length, 0);

  // readDay caches day.json across 6 calls (1 parse total).
  for (let i = 0; i < 6; i += 1) assert.equal(readDay(root, now)?.date, '2026-11-15');
  assert.equal(parseSpy.calls.length, 1);
});

test('decisions.mjs, canvas.mjs, and hobkin-extension.mjs: folded decision reads, single-read canvas writes, and minimal getActiveTools calls', async t => {
  const root = tempRoot(t);
  const now = Date.parse('2026-11-15T12:00:00Z');
  const { id } = fileDecision(root, {
    key: 'k1',
    from: 'Routine test',
    question: 'Ship it?',
    choices: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
  }, now);
  assert.equal(openDecisions(root).length, 1);
  answerDecision(root, id, 'yes', now + 1000);
  assert.equal(openDecisions(root).length, 0);
  assert.equal(latestAnswer(root, 'k1')?.answer, 'yes');

  // Canvas show reads/parses state.json once instead of 3 times when state already exists.
  await runCanvasCommand(root, ['show', 'https://example.com/1'], { title: 'One' });
  const parseSpy = spyMethod(JSON, 'parse');
  t.after(() => parseSpy.restore());
  const shown = await runCanvasCommand(root, ['show', 'https://example.com/2'], { title: 'Two' });
  assert.equal(shown.open, true);
  assert.equal(shown.url, 'https://example.com/2');
  assert.equal(parseSpy.calls.length, 1);

  // hobkin-extension calls getActiveTools at most twice on session_start (down from 15).
  let activeTools = ['read', 'bash'];
  let getActiveCalls = 0;
  let statusSet = null;
  let sessionStartHandler;
  const fakePi = {
    registerTool() {},
    on(event, fn) { if (event === 'session_start') sessionStartHandler = fn; },
    getActiveTools() { getActiveCalls += 1; return activeTools; },
    setActiveTools(next) { activeTools = next; },
  };
  hobkinExtension(fakePi);
  sessionStartHandler({}, { ui: { setStatus: (_name, value) => { statusSet = JSON.parse(value); } } });
  assert.ok(getActiveCalls <= 2, `expected <= 2 getActiveTools calls, got ${getActiveCalls}`);
  assert.ok(statusSet.tools.includes('hobkin_recall'));
});
