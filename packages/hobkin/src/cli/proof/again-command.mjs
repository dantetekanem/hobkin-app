import { execFileSync, spawn } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataRoot } from '../migration/admission.mjs';
import { readProject, readItems } from '../work/store.mjs';
import { readProofRecord } from './inspect-store.mjs';
import { runCheck, tryProofLock } from './check.mjs';
import { isRunId, newRunId } from './record.mjs';

export const AGAIN_USAGE = 'hobkin proof again RUN';
class MissingTarget extends Error {}
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const named = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) && value !== '..';
const file = (root, head, rel, extension) => {
  if (typeof rel !== 'string' || isAbsolute(rel) || normalize(rel) !== rel || rel.split('/').includes('..') || !rel.endsWith(extension)) throw Error('Invalid recorded model path.');
  const path = join(root, rel);
  if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw Error('Model file is missing or changed.');
  const committed = execFileSync('git', ['-C', root, 'cat-file', 'blob', `${head}:${rel}`], { stdio: ['ignore', 'pipe', 'ignore'] });
  const bytes = readFileSync(path);
  if (!committed.equals(bytes)) throw Error('Model file does not match the pinned checkout.');
  return { path, bytes };
};

/** No workspace resolution by name/prefix or fallback to the cwd, old result head, or a sibling model. */
async function pin(home, id) {
  let observed;
  try { observed = await readProofRecord(home, id); }
  catch { throw new MissingTarget('No inspectable proof record to repeat.'); }
  const { status, result } = observed;
  if (status !== 'saved' || !result || !['holds','broken','error','stopped'].includes(result.outcome)) throw new MissingTarget('No completed proof record to repeat.');
  const { project, item, root, spec, cfg } = result;
  if (!named(project) || item !== undefined && !named(item) || typeof root !== 'string' || !isAbsolute(root)) throw new MissingTarget('Proof has no registered project target.');
  const registered = readProject(home, project);
  if (registered?.state !== 'chosen' || typeof registered.path !== 'string') throw new MissingTarget('Recorded project is not registered.');
  const registeredRoot = realpathSync(registered.path);
  if (realpathSync(root) !== root) throw Error('Recorded checkout is no longer the registered project checkout.');
  const [toplevel, head, symRef] = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel', 'HEAD', '--symbolic-full-name', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd().split('\n');
  if (toplevel !== root || !head) throw Error('Recorded checkout is no longer the registered project checkout.');
  if (root !== registeredRoot) {
    // A surviving worktree is valid only if Git still registers it under this exact project's repository.
    const common = folder => realpathSync(git(folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
    const trees = git(registeredRoot, 'worktree', 'list', '--porcelain', '-z').split('\0');
    if (!trees.includes(`worktree ${root}`) || common(root) !== common(registeredRoot)) throw Error('The recorded worktree is not registered to this project.');
  }
  if (item !== undefined) {
    const row = readItems(home, project).find(candidate => candidate.id === item);
    if (!row || ['dropped', 'declined'].includes(row.state)) throw new MissingTarget('Recorded work item is not registered.');
    const branch = symRef?.startsWith('refs/heads/') ? symRef.slice('refs/heads/'.length) : undefined;
    if (row.branch && branch !== row.branch) throw Error('Recorded work item is not at this checkout.');
  }
  const specFile = file(root, head, spec, '.tla');
  const cfgFile = cfg !== undefined ? file(root, head, cfg, '.cfg') : null;
  if (git(root, 'status', '--porcelain', '--untracked-files=all')) throw Error('The recorded checkout has uncommitted changes.');
  return {
    target: { root, spec, cfg, project, item, head },
    verified: {
      root,
      spec: specFile.path,
      cfg: cfgFile?.path ?? null,
      specRel: spec,
      cfgRel: cfg,
      head,
      specBytes: specFile.bytes,
      cfgBytes: cfgFile?.bytes ?? null,
    },
  };
}

/** Returns the actual new recorded id, never an id allotted to a failed admission. No implicit setup. */
export async function runAgainCommand(home, args, output, { signals = process } = {}) {
  if (args.length !== 1) throw Error(`Usage: ${AGAIN_USAGE}`);
  const say = (result, code) => { output.write(`${JSON.stringify(result)}\n`); return code; };
  let target;
  try { home = resolveDataRoot(realpathSync(home)); }
  catch { return say({ status: 'missing', message: 'The proof home is not available.' }, 1); }
  try { ({ target } = await pin(home, args[0])); }
  catch (error) {
    return say(error instanceof MissingTarget ? { status: 'missing', message: error.message }
      : { status: 'changed', message: 'The recorded clean checkout, item or model is not available at its current head.' }, 1);
  }
  const id = newRunId(target.spec);
  let release;
  try { release = tryProofLock(home, id); }
  catch { return say({ status: 'changed', message: 'The proof slot could not be verified.' }, 1); }
  if (!release) return say({ status: 'busy', message: 'The one-at-a-time TLC slot is already held or cannot safely be reclaimed.' }, 1);
  const controller = new AbortController();
  let admitted = false;
  const abort = () => controller.abort();
  signals.on('SIGTERM', abort);
  signals.on('SIGINT', abort);
  try {
    const revalidate = async () => {
      const current = await pin(home, args[0]);
      if (JSON.stringify(current.target) !== JSON.stringify(target)) throw Error('Repeat target changed.');
      return current;
    };
    const run = await runCheck({ ...target, home, id, signal: controller.signal, repeatGuard: revalidate,
      onAdmission: started => {
        admitted = true;
        if (process.connected && process.send) process.send({ admitted: started, original: args[0] });
      },
    });
    return say({ status: 'admitted', id: run.id, outcome: run.outcome, spec: run.spec, cfg: run.cfg, project: run.project, item: run.item, head: run.head }, run.outcome === 'holds' ? 0 : 1);
  } catch {
    if (admitted) return say({ status: 'admitted', id, outcome: 'unconfirmed', message: 'The repeat started, but its final result is not confirmed.' }, 1);
    return say({ status: 'changed', message: 'The exact repeat could not be admitted.' }, 1);
  } finally {
    signals.removeListener('SIGTERM', abort);
    signals.removeListener('SIGINT', abort);
    release();
  }
}

/** Native host dispatch detaches only after the CLI checker has written a new start record. */
export function startProofAgain({ home, id, env = process.env }) {
  return new Promise(resolve => {
    const entry = fileURLToPath(new URL('../main.mjs', import.meta.url));
    const child = spawn(process.execPath, [entry, 'proof', 'again', id, '--home', home], { env, detached: true, stdio: ['ignore','pipe','ignore','ipc'] });
    let text = '';
    let settled = false;
    const answer = value => {
      if (settled) return;
      settled = true;
      if (child.connected) child.disconnect();
      child.stdout.unref?.();
      child.unref();
      resolve(value);
    };
    const refused = message => answer({ message });
    child.on('error', () => refused('The proof repeat process could not start.'));
    child.stdout.on('data', bytes => { if (text.length < 8192) text += bytes; });
    child.on('message', value => {
      if (value?.original === id && isRunId(value.admitted) && value.admitted !== id) {
        answer({ id: value.admitted, message: `Started run ${value.admitted}.` });
      }
    });
    child.on('close', () => {
      if (settled) return;
      try {
        const result = JSON.parse(text);
        if (result.status === 'admitted' && isRunId(result.id) && result.id !== id) return answer({ id: result.id, message: `Recorded run ${result.id}.` });
        if (typeof result.message === 'string') return refused(result.message);
      } catch { /* The child did not produce a receipt. */ }
      refused('The proof repeat was not confirmed. Inspect the proof inventory before trying again.');
    });
  });
}
