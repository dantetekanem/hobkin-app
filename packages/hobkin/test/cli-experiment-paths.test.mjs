import assert from 'node:assert/strict';
import { test } from 'node:test';
import { posix, win32, isAbsolute } from 'node:path';
import { Readable } from 'node:stream';
import { experimentRequest as parseProposal } from '../src/cli/experiment-proposal.mjs';
import { experimentCheckout, experimentRequest as nativeProposal } from '../src/cli/experiment-handoff.mjs';
import { parseExperimentStart } from '../src/cli/experiment-start.mjs';

const proposal = worktree => `Planning notes\n\`\`\`hobkin-experiment\n${JSON.stringify({ project: 'app', task: 'Keep the existing behavior.', worktree })}\n\`\`\``;
const start = worktree => ['abcdef01', '--from-run', 'hobkin:abcdef01:2', '--project', 'app', '--goal-file', '-', '--worktree', worktree];
const paths = [
  ['/fixture/project', true, true],
  ['C:\\fixture\\project', false, true],
  ['\\\\server\\share\\project', false, true],
  ['C:fixture\\project', false, false],
];

test('browser-safe experiment proposal parsing delegates path absoluteness', () => {
  for (const [worktree, posixAbsolute, windowsAbsolute] of paths) {
    for (const [isAbsolutePath, expected] of [[posix.isAbsolute, posixAbsolute], [win32.isAbsolute, windowsAbsolute]]) {
      if (expected) assert.equal(parseProposal(proposal(worktree), isAbsolutePath)?.worktree, worktree);
      else assert.throws(() => parseProposal(proposal(worktree), isAbsolutePath), /Invalid experiment request/);
    }
  }
});

test('the browser proposal parser recognizes absolute candidates without Node path imports', () => {
  for (const [worktree, , windowsAbsolute] of paths) {
    if (windowsAbsolute) assert.equal(parseProposal(proposal(worktree))?.worktree, worktree);
  }
});

test('native proposal parsing keeps the current platform absolute-path rules', () => {
  for (const [worktree] of paths) {
    if (isAbsolute(worktree)) assert.equal(nativeProposal(proposal(worktree))?.worktree, worktree);
    else assert.throws(() => nativeProposal(proposal(worktree)), /Invalid experiment request/);
  }
});

test('experimentCheckout rejects relative worktrees before resolving or falling back', () => {
  assert.throws(() => experimentCheckout('', '', { project: 'app', worktree: 'relative/worktree' }), /absolute worktree path/);
});

test('the CLI --worktree parser applies an injected native path predicate', async () => {
  for (const [worktree, posixAbsolute, windowsAbsolute] of paths) {
    for (const [isAbsolutePath, expected] of [[posix.isAbsolute, posixAbsolute], [win32.isAbsolute, windowsAbsolute]]) {
      const parsed = parseExperimentStart(start(worktree), Readable.from(['Goal']), { isAbsolutePath });
      if (expected) assert.equal((await parsed).action.worktree, worktree);
      else await assert.rejects(parsed, /autoresearch start/);
    }
  }
});
