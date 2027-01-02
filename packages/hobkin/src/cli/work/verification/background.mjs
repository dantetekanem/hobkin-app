import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { postClientNotice } from '../../client-notices.mjs';
import { chosenProjects, isGoal, paths, readMode, readProject } from '../store.mjs';
import { readUnmerged } from '../unmerged.mjs';
import { affected, catalogAt, readApprovals } from './catalog.mjs';
import { checkpoint, fullHead } from './evidence.mjs';
import { runBatch } from './worker.mjs';

const exec = promisify(execFile);
const fingerprint = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

// The survey's list of paths is truncated for display. Never use that list to exclude a rule.
async function changedPaths(repo, base, head, tip, signal) {
  const git = (...args) => exec('git', ['-C', repo, ...args], {
    maxBuffer: 16 * 1024 * 1024,
    ...(signal ? { signal } : {}),
    env: { PATH: process.env.PATH, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (tip) {
    const parents = await git('rev-list', '--parents', '-n', '1', head, '--');
    base = parents.stdout.trim().split(' ')[1];
  }
  if (!fullHead(base)) return null;
  const { stdout } = await git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', base, head, '--');
  return stdout.split('\0').filter(Boolean);
}

function candidates(survey) {
  const units = (survey.open ?? []).filter(unit => fullHead(unit.sha) && unit.headHere !== false);
  const tip = survey.readAt?.tip;
  if (fullHead(tip) && !units.some(unit => unit.sha === tip)) units.push({ sha: tip, tip: true });
  return units;
}

function publish(root, slug, { head, rows }) {
  for (const { id, digest, state } of rows) {
    if (state !== 'violated') continue;
    postClientNotice(root, {
      key: `verification:${fingerprint([slug, head, digest])}`,
      line: `${slug}: ${id} broke at ${head.slice(0, 7)}. The failing steps are saved. Nothing was changed. Inspect with hobkin work verify status ${slug} ${head}.`,
    });
  }
}

/** One affected change per opportunity. Work never waits for this and Review never starts it. */
export async function verifyIdle({ root, idle = () => true, check, signal, timeoutMs }) {
  let surveys;
  for (const project of chosenProjects(root)) {
    if (signal?.aborted) return;
    const { slug, path } = project;
    if (project.paused || isGoal(project)) continue;
    const approved = readApprovals(root, slug);
    if (!Object.keys(approved).length) continue;
    surveys ??= readUnmerged(root).projects;
    if (!surveys[slug]) continue;
    const repo = path ?? paths(root, slug).clone;
    const ready = () => {
      if (signal?.aborted) return false;
      const mode = readMode(root);
      const current = readProject(root, slug);
      return idle() && mode.enabled && mode.autoPick && !mode.pausedAt && current?.state === 'chosen' && !current.paused && current.path === path;
    };
    if (!ready()) continue;
    for (const { sha: head, diffBase, tip } of candidates(surveys[slug])) {
      if (!ready()) return;
      const scope = fingerprint([tip ? 'first-parent' : diffBase, approved]);
      const previous = checkpoint(root, slug, head);
      if (previous.scope === scope && !previous.rows.some(row => approved[row.id] === row.digest &&
        (row.state === 'running' || (row.state === 'pending' && !row.manual)))) continue;
      try {
        const changed = await changedPaths(repo, diffBase, head, tip, signal);
        if (!ready()) return;
        const rules = (await catalogAt(repo, head)).filter(rule => rule.engine && approved[rule.id] === rule.digest && affected(rule, changed));
        if (!ready()) return;
        const result = await runBatch({ root, slug, repo, head, rules, idle: ready, check, scope, signal, timeoutMs });
        if (result.busy) return;
        publish(root, slug, result);
        if (result.started) return result;
      } catch {
        if (signal?.aborted) return;
        postClientNotice(root, {
          key: `verification-unreadable:${fingerprint([slug, head, scope])}`,
          line: `${slug}: could not verify ${head.slice(0, 7)}. This is not a property failure. Check hobkin work verify catalog ${slug} ${head}.`,
        });
      }
    }
  }
}

// Coalesce ticks and give every foreground turn priority, including one that begins between two rules.
export function offerVerification(owner, plan, start = verifyIdle) {
  owner.verificationAllowed = plan.mode?.enabled && plan.mode.autoPick && plan.hours?.open && !plan.pause && !plan.next;
  const closing = Boolean(owner.closed?.signal?.aborted || owner.runtime.closing);
  if (closing && owner.verifying) owner.verificationController?.abort();
  const idle = () => !owner.closed?.signal?.aborted && owner.verificationAllowed && !owner.active.size && !owner.runner.jobs.size && !owner.runtime.closing && !owner.runtime.workWaitsForChat && !owner.runtime.mainTurn;
  if (!idle() || owner.verifying || owner.now() < owner.verificationAfter) return;
  owner.verificationAfter = owner.now() + 10_000;
  const controller = new AbortController();
  owner.verificationController = controller;
  const closeSignal = owner.closed?.signal;
  const onClose = () => controller.abort();
  closeSignal?.addEventListener('abort', onClose, { once: true });
  owner.verifying = start({ root: owner.root, idle, signal: controller.signal }).catch(() => {
    if (controller.signal.aborted) return;
    postClientNotice(owner.root, { key: 'verification-unavailable', line: 'Background property verification is unavailable. Work continues without it.' });
  }).finally(() => {
    closeSignal?.removeEventListener('abort', onClose);
    if (owner.verificationController === controller) owner.verificationController = null;
    owner.verifying = null;
  });
}
