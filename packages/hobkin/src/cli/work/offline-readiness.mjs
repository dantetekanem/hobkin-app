import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';
import { READY_KEY } from './yolo-parts.mjs';
import { chosenProjects, paths, readItems, readKeptJson, readMode } from './store.mjs';

// Only a live owner process holds a receipt. A file or a worker's module instance grants nothing.
const receipts = new Map();

function binding(checkout, owner, slug) {
  const seat = owner();
  if (!seat?.epoch || !seat.app) throw Error('There is no active home owner.');
  const root = realpathSync(seat.app.runtime.directory);
  if (realpathSync(resolveDataRoot(seat.home)) !== root) throw Error('Owner and runtime refer to different homes.');
  const project = chosenProjects(root).find(project => project.slug === slug);
  if (!project || realpathSync(project.path) !== checkout) throw Error('Not the running development checkout.');
  const item = readItems(root, slug).find(item => item.key === READY_KEY);
  if (item?.state !== 'open') throw Error('An open readiness item is required.');
  if (readKeptJson(join(paths(root, slug).directory, 'yolo.json'), null)?.held) throw Error('A regression holds this project.');
  const git = (...args) => execFileSync('/usr/bin/git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
    cwd: checkout, encoding: 'utf8', timeout: 10000, env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim();
  const branch = git('symbolic-ref', '--short', 'HEAD');
  if (git('symbolic-ref', 'refs/remotes/origin/HEAD') !== `refs/remotes/origin/${branch}`
      || git('status', '--porcelain=v1', '--untracked-files=normal')) throw Error('A clean default branch is required.');
  const [top, head, fallback] = git('rev-parse', '--show-toplevel', 'HEAD', '@{upstream}').split('\n');
  if (!top || !head || !fallback || realpathSync(top) !== checkout) throw Error('A clean default branch is required.');
  return { seat, root, projectPath: checkout, slug, item: item.id, branch, head, fallback };
}

/** Constructed by the window's owner seat, never from a worker report. The verifier receives no home or credentials. */
export function offlineVerifier({ checkout, owner, check }) {
  let busy = false;
  return async slug => {
    if (busy) throw Error('Offline verification is already running.');
    const capture = () => binding(checkout, owner, slug);
    const before = capture();
    const key = join(before.root, slug);
    const same = () => {
      const now = capture();
      return Object.keys(before).every(k => before[k] === now[k]);
    };
    if (readMode(before.root).enabled) throw Error('Offline verification requires Work off.');
    receipts.delete(key);
    busy = true;
    try {
      const { tests, models, rollback } = await check({ projectPath: checkout, head: before.head, fallback: before.fallback });
      if (![tests, models, rollback].every(s => typeof s === 'string' && s.trim())) throw Error('Incomplete verification.');
      if (!same() || readMode(before.root).enabled) throw Error('The verification target changed.');
      receipts.set(key, { same, proof: { tests, models, rollback, at: new Date().toISOString() } });
    } finally { busy = false; }
  };
}

export function offlineProof(root, slug) {
  const key = join(root, slug);
  const receipt = receipts.get(key);
  if (!receipt) return null;
  try { if (receipt.same()) return receipt.proof; } catch { /* Owner, item or clean checkout no longer matches. */ }
  receipts.delete(key);
  return null;
}
