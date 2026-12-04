import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { chosenProjects } from './work/store.mjs';
import { linkedWorktree, resolveRevision } from './pool/source.mjs';
import { checkProjectCheckout } from './pool/chat.mjs';

// Only read the live Home agent's final answer, never a stored reply or a code example.
export function experimentRequest(text) {
  if (typeof text !== 'string' || text.length > 262144 || (text.match(/```hobkin-experiment\b/g) ?? []).length !== 1) return null;
  const block = /(?:^|\n)```hobkin-experiment\r?\n([^\r\n]+)\r?\n```\s*$/.exec(text);
  if (!block || (text.slice(0, block.index).match(/^\s*```[^\n]*$/gm) ?? []).length % 2) return null;
  const request = JSON.parse(block[1]);
  if (!request || typeof request !== 'object' || Object.keys(request).some(k => !['project', 'task', 'worktree'].includes(k))
    || typeof request.project !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(request.project)
    || typeof request.task !== 'string' || !request.task.trim() || request.task.length > 8192 || request.task.trimStart().startsWith('/')
    || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(request.task)
    || ('worktree' in request && (typeof request.worktree !== 'string' || !isAbsolute(request.worktree)))) throw Error('Invalid experiment request.');
  return request;
}

export function experimentCheckout(root, home, { project, worktree }) {
  const registered = chosenProjects(root).filter(p => p.slug === project && p.kind !== 'goal');
  if (registered.length !== 1 || !registered[0].path || !isAbsolute(registered[0].path)) throw Error('Choose a registered code project.');
  const base = realpathSync(registered[0].path);
  checkProjectCheckout(root, home, base, resolveRevision(base, 'HEAD'));
  const cwd = worktree ? realpathSync(worktree) : base;
  if (worktree && (cwd === base || !linkedWorktree(base, cwd))) throw Error('That folder is not a linked worktree of the selected project.');
  const revision = resolveRevision(cwd, 'HEAD');
  if (cwd !== base) checkProjectCheckout(root, home, cwd, revision);
  return { cwd, revision };
}
