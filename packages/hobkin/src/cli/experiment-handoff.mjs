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
  const baseRevision = resolveRevision(base, 'HEAD');
  checkProjectCheckout(root, home, base, baseRevision);
  const cwd = worktree ? realpathSync(worktree) : base;
  if (worktree && (cwd === base || !linkedWorktree(base, cwd))) throw Error('That folder is not a linked worktree of the selected project.');
  const sameCheckout = cwd === base;
  const revision = sameCheckout ? baseRevision : resolveRevision(cwd, 'HEAD');
  if (!sameCheckout) checkProjectCheckout(root, home, cwd, revision);
  const identity = path => { const s = statSync(path); return [path, s.dev, s.ino]; };
  const baseIdentity = identity(base);
  const cwdIdentity = sameCheckout ? baseIdentity : identity(cwd);
  const baseGit = experimentGitIdentity(base);
  const cwdGit = sameCheckout ? baseGit : experimentGitIdentity(cwd);
  const pin = fingerprint([registered[0].path, baseIdentity, cwdIdentity, baseGit, cwdGit, revision]);
  return { cwd, revision, pin };
}
