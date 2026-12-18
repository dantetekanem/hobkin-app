import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';
import { fingerprint } from '../pool/profile-wire.mjs';
import { REVISION } from '../pool/protocol.mjs';
import { isGoal, readProject } from '../work/store.mjs';
import { gitAt } from './packet-scope.mjs';

// These errors cross a private adapter. Never put Git output, a remote URL, a worker link or agent settings in them.
export function refuse(code = 'stale') {
  throw Object.assign(Error(`Ludicrous control ${code}.`), { code });
}
export const need = (ok, code) => { if (!ok) refuse(code); };
const dir = path => {
  const real = realpathSync(path), stat = statSync(real, { bigint: true });
  need(stat.isDirectory());
  return [real, String(stat.dev), String(stat.ino)];
};
const contains = (parent, child) => {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};
// No hooks, process filters, inherited Git repository overrides, fetch, or optional index updates during observation.
export const controlGit = (folder, ...args) => gitAt(folder, ['-c', 'core.untrackedCache=false', ...args], {
  env: { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
}).trimEnd();

export function projectCheckout(root, slug, { project: preloadedProject, withTip = false } = {}) {
  const project = preloadedProject ?? readProject(root, slug);
  need(project?.state === 'chosen' && !isGoal(project) && typeof project.path === 'string' && isAbsolute(project.path), 'unavailable');
  const folder = realpathSync(project.path), data = realpathSync(root);
  need(resolveDataRoot(data) === data && !contains(data, folder) && !contains(folder, data) && !contains(folder, homedir()), 'unavailable');
  const args = ['rev-parse', '--is-inside-work-tree', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'];
  if (withTip) args.push('HEAD^{commit}', '--symbolic-full-name', 'HEAD');
  const lines = controlGit(folder, ...args).split('\n');
  const [inside, top, gitDir, common] = lines;
  need(inside === 'true' && realpathSync(top) === folder && gitDir && common, 'unavailable');
  let tip;
  if (withTip) {
    const [head = '', branch = ''] = lines.slice(4);
    need(branch.startsWith('refs/heads/') && REVISION.test(head), 'unavailable');
    tip = { branch: branch.slice(11), head };
  }
  const identity = fingerprint([dir(data), project.slug, project.at, project.path, dir(folder), dir(gitDir), dir(common)]);
  return withTip ? { project, folder, gitDir, identity, tip } : { project, folder, gitDir, identity };
}

/** Verification must fail closed: an unreadable/replaced repository, hidden index changes or failed Git command is not a clean tree. */
export function requireClean({ folder, gitDir }) {
  const config = controlGit(folder, 'config', '--name-only', '--list');
  need(!/^filter\..+\.(?:clean|smudge|process)$/mi.test(config), 'unavailable');
  const files = controlGit(folder, 'ls-files', '--stage', '-v');
  need(!/^(?:[a-zS] |. 160000 )/m.test(files), 'unavailable'); // assume-unchanged, sparse entries and submodules
  need(!['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'].some(name => existsSync(join(gitDir, name))), 'unavailable');
  need(controlGit(folder, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all') === '', 'dirty');
}

export function checkoutTip(folder) {
  const [head = '', branch = ''] = controlGit(folder, 'rev-parse', 'HEAD^{commit}', '--symbolic-full-name', 'HEAD').split('\n');
  need(branch.startsWith('refs/heads/') && REVISION.test(head), 'unavailable');
  return { branch: branch.slice(11), head };
}

/** Native planning uses the local default branch, not necessarily HEAD. Resolve the same rule without fetching or probing by failure. */
export function planBranch(folder, slug, branch) {
  const refs = new Map(controlGit(folder, 'for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', 'refs/heads', 'refs/remotes/origin/HEAD')
    .split('\n').map(line => { const [name, sha, sym] = line.split('\0'); return [name, { sha, sym }]; }));
  const origin = refs.get('refs/remotes/origin/HEAD')?.sym;
  const base = origin ? origin.replace(/^refs\/remotes\/origin\//, '') : ['main', 'master'].find(name => refs.has(`refs/heads/${name}`)) ?? branch;
  const baseCommit = refs.get(`refs/heads/${base}`)?.sha;
  need(REVISION.test(baseCommit ?? ''), 'unavailable');
  const prefix = `ludicrous/${slug}`;
  let next = prefix;
  for (let n = 2; refs.has(`refs/heads/${next}`); n++) next = `${prefix}-${n}`;
  return { base, baseCommit, branch: next };
}

// The native publisher uses origin for Git and the checkout for gh. Do not admit a competing/ambiguous destination or override.
export function originOf(folder) {
  const names = controlGit(folder, 'remote');
  if (!names) return { remote: null, destination: null };
  need(names === 'origin' && !process.env.GH_REPO, 'unavailable');
  const remote = controlGit(folder, 'remote', 'get-url', '--all', 'origin');
  const push = controlGit(folder, 'remote', 'get-url', '--push', '--all', 'origin');
  need(remote && !remote.includes('\n') && push && !push.includes('\n'), 'unavailable');
  return { remote, destination: fingerprint([remote, push]) };
}

export function runFields(run) {
  return fingerprint([run.id, run.slug, run.folder, run.idea, run.tier, run.branch, run.base, run.baseCommit, run.remote, run.workerGrant ?? null, run.answers]);
}

/** A durable stage grant is not the host's ticket. Recovery uses this exact worktree/branch lineage, run and worker; never another runner. */
export function assertControlRun(root, run, { retryPlan = false, observed } = {}) {
  const grant = run.control;
  if (grant === undefined) return;
  try {
    need(grant?.version === 1 && grant.fields === runFields(run) && REVISION.test(grant.revision));
    need(grant.stage === 'plan' ? run.approved === false && !run.workerGrant && ['planning', 'plan-ready', 'stopped'].includes(run.phase) && run.step !== 'answers'
      : grant.stage === 'build' && run.planned === true && run.approved === true && (run.phase !== 'planning' || run.step === 'answers'));
    const source = observed?.source ?? projectCheckout(root, run.slug, { withTip: true });
    const { project, folder, identity } = source;
    const held = project.ludicrous?.run;
    need((held === run.id || !held && retryPlan && run.phase === 'stopped' && run.planned === false) && realpathSync(run.folder) === folder && identity === grant.source);
    const tip = observed?.tip ?? source.tip ?? checkoutTip(folder);
    const origin = observed?.origin ?? originOf(folder);
    need(tip.branch === run.branch && origin.destination === grant.destination);
    if (tip.head !== grant.revision) controlGit(folder, 'merge-base', '--is-ancestor', grant.revision, tip.head);
  } catch { refuse(); }
}

/** Do not read through a redirected run pointer, or reinterpret a broken current record as no competing run. */
export function realRecord(root, ...parts) {
  let path = root;
  for (const [i, part] of parts.entries()) {
    path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return false;
    need(i === parts.length - 1 ? stat.isFile() : stat.isDirectory(), 'unavailable');
  }
  return true;
}
