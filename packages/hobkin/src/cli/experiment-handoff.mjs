import { realpathSync, statSync } from 'node:fs';
import { fingerprint } from './pool/profile-wire.mjs';
import { isAbsolute } from 'node:path';
import { chosenProjects } from './work/store.mjs';
import { experimentGitIdentity, linkedWorktree, resolveRevision } from './pool/source.mjs';
import { checkProjectCheckout } from './pool/chat.mjs';
import { experimentRequest as parseExperimentRequest } from './experiment-proposal.mjs';

export function experimentRequest(text) {
  return parseExperimentRequest(text, isAbsolute);
}

export function experimentCheckout(root, home, { project, worktree }) {
  if (worktree && (typeof worktree !== 'string' || !isAbsolute(worktree))) throw Error('That folder must be an absolute worktree path.');
  const registered = chosenProjects(root).filter(p => p.slug === project && p.kind !== 'goal');
  if (registered.length !== 1 || !registered[0].path || !isAbsolute(registered[0].path)) throw Error('Choose a registered code project.');
  const base = realpathSync(registered[0].path);
  checkProjectCheckout(root, home, base, resolveRevision(base, 'HEAD'));
  const cwd = worktree ? realpathSync(worktree) : base;
  if (worktree && (cwd === base || !linkedWorktree(base, cwd))) throw Error('That folder is not a linked worktree of the selected project.');
  const revision = resolveRevision(cwd, 'HEAD');
  if (cwd !== base) checkProjectCheckout(root, home, cwd, revision);
  const identity = path => { const s = statSync(path); return [path, s.dev, s.ino]; };
  const pin = fingerprint([registered[0].path, identity(base), identity(cwd), experimentGitIdentity(base), experimentGitIdentity(cwd), revision]);
  return { cwd, revision, pin };
}
