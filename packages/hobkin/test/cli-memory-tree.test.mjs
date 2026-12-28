import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { addMemory } from '../src/cli/memories.mjs';
import { recordMemoryUse } from '../src/cli/memory-use.mjs';
import { runMemoryCommand } from '../src/cli/memory-command.mjs';
import { memoryHandler } from '../src/cli/memory-tools.mjs';
import { buildMemoryTree, formatMemoryTreeSummary } from '../src/cli/memory-tree.mjs';
import { recordRunEpisode, writeDreamCompile, writeWarmMemory } from '../src/cli/routine-memory.mjs';

const NOW = Date.parse('2026-12-06T15:00:00-05:00');

function makeHome(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-memtree-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root });
  return root;
}

function addRoutine(root, recurrence, id, { title, category, body = 'Check updates.' } = {}) {
  const folder = join(root, 'routines', recurrence);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const meta = {
    id,
    title: title ?? id,
    ...(category ? { category } : {}),
    enabled: true,
    at: '09:00',
    timezone: 'America/Toronto',
    harness: 'pi',
    effort: 'low',
    cwd: root,
    context: [],
    ...(recurrence === 'weekly' ? { weekday: 1 } : {}),
    ...(recurrence === 'monthly' ? { day: 1 } : {}),
  };
  writeFileSync(join(folder, `${id}.md`), `---\n${JSON.stringify(meta, null, 2)}\n---\n${body}\n`);
}

test('Unified Hot Memory Tree organizes memories and compiled routines by branch and enforces strict privacy across hobkin_recall and CLI', async t => {
  const root = makeHome(t);
  const actor = { by: { kind: 'main' }, source: { kind: 'chat' }, now: NOW - 86400000 };

  addMemory(root, { name: 'exclude-museums', kind: 'preference', description: 'Exclude museums from weekend outing ideas.' }, actor);
  addMemory(root, { name: 'savings-target', kind: 'user', description: 'Household monthly savings goal.', private: true }, actor);
  recordMemoryUse(root, { kind: 'recall', names: ['exclude-museums'], by: 'main' }, { now: NOW });

  addRoutine(root, 'daily', 'email-follow-ups', { title: 'Email follow-ups', category: 'communication' });
  addRoutine(root, 'weekly', 'harness-reading', { title: 'AI and coding harness reading', category: 'code' });
  addRoutine(root, 'monthly', 'financial-freedom', { title: 'Financial freedom review', category: 'finances' });

  writeDreamCompile(root, 'email-follow-ups', { text: 'Track received and sent mail continuity; avoid repeated timeout noise.', now: NOW });
  writeWarmMemory(root, 'email-follow-ups', { text: 'Dec 6: Carrier lookups timed out; mail search stayed clean.', now: NOW });
  recordRunEpisode(root, { id: 'email-follow-ups:1', scheduleId: 'email-follow-ups', status: 'no_change', finishedAt: new Date(NOW - 60000).toISOString(), result: { quiet: { summary: 'No new mail.' } } }, { quiet: true, now: NOW });

  writeDreamCompile(root, 'harness-reading', { text: 'Focus on durable empirical papers on agent delegation and compaction.', now: NOW });
  writeDreamCompile(root, 'financial-freedom', { text: 'Track monthly ledger observations privately.', now: NOW });

  // 1. Shared tree excludes private memories AND private-category routines (`finances`).
  const sharedTree = buildMemoryTree(root, { private: false, now: NOW });
  assert.equal(sharedTree.totalRoutines, 2);
  assert.equal(sharedTree.routineBranches.finances, undefined);
  assert.ok(sharedTree.routineBranches.communication?.some(r => r.id === 'email-follow-ups'));
  assert.ok(sharedTree.routineBranches.code?.some(r => r.id === 'harness-reading'));
  assert.equal(sharedTree.hotNow.memories.some(m => m.name === 'savings-target'), false);

  const sharedSummary = formatMemoryTreeSummary(root, { private: false, maxBytes: 1500, now: NOW, recall: 'hobkin_recall' });
  assert.match(sharedSummary, /Hot memory & routine tree/);
  assert.match(sharedSummary, /email-follow-ups/);
  assert.doesNotMatch(sharedSummary, /financial-freedom/);

  // 2. Private tree (Main chat / durable Hobkins) includes both.
  const privateTree = buildMemoryTree(root, { private: true, now: NOW });
  assert.equal(privateTree.totalRoutines, 3);
  assert.ok(privateTree.routineBranches.finances?.some(r => r.id === 'financial-freedom'));

  // 3. `hobkin_recall` for a background run (`kind: 'run'`) drills into shared routines/branches/hot, refuses private routine.
  const runHandler = memoryHandler(root, { kind: 'run', id: 'run-1', title: 'Work run' }, { now: () => NOW });
  const hotRun = runHandler.recall({ hot: true });
  assert.match(hotRun.text, /exclude-museums/);
  assert.match(hotRun.text, /email-follow-ups/);
  assert.doesNotMatch(hotRun.text, /savings-target|financial-freedom/);

  const branchCode = runHandler.recall({ branch: 'code' });
  assert.match(branchCode.text, /harness-reading/);

  const emailBrain = runHandler.recall({ routine: 'email-follow-ups' });
  assert.match(emailBrain.text, /Dreamt experience/);
  assert.match(emailBrain.text, /Warm rolling memory/);
  assert.match(emailBrain.text, /Hot recent runs/);

  const refusedPriv = runHandler.recall({ routine: 'financial-freedom' });
  assert.match(refusedPriv.text, /private category/);

  // Word search automatically surfaces compiled routine experience too!
  const wordSearch = runHandler.recall({ words: 'delegation compaction' });
  assert.match(wordSearch.text, /\[routine:harness-reading\]/);

  // 4. Main handler (`kind: 'main'`) CAN read private routine & private branch.
  const mainHandler = memoryHandler(root, { kind: 'main' }, { now: () => NOW });
  const mainPriv = mainHandler.recall({ routine: 'financial-freedom' });
  assert.match(mainPriv.text, /Track monthly ledger observations privately/);

  // 5. CLI `hobkin memory tree`, `hot`, and `routine <id>` work cleanly outside a turn (shared only).
  const cliTree = await runMemoryCommand(root, ['tree'], { env: {}, now: NOW });
  assert.match(cliTree.text, /Routine branches/);
  assert.match(cliTree.text, /email-follow-ups/);
  assert.doesNotMatch(cliTree.text, /financial-freedom/);

  const cliHot = await runMemoryCommand(root, ['hot'], { env: {}, now: NOW });
  assert.match(cliHot.text, /Active routines/);

  const cliRoutine = await runMemoryCommand(root, ['routine', 'harness-reading'], { env: {}, now: NOW });
  assert.match(cliRoutine.text, /empirical papers on agent delegation/);

  // 6. Deleted or unparsed private routine memory fails closed for shared/background runs (never falls back to 'general').
  rmSync(join(root, 'routines', 'monthly', 'financial-freedom.md'));
  const deletedPrivateRun = runHandler.recall({ routine: 'financial-freedom' });
  assert.match(deletedPrivateRun.text, /Unknown routine id/);
  assert.doesNotMatch(deletedPrivateRun.text, /Track monthly ledger observations privately/);
  const deletedPrivateCli = await runMemoryCommand(root, ['routine', 'financial-freedom'], { env: {}, now: NOW });
  assert.match(deletedPrivateCli.text, /Unknown routine id/);
  assert.doesNotMatch(deletedPrivateCli.text, /Track monthly ledger observations privately/);
});
