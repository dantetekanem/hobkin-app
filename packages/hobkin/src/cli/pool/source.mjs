import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { REVISION, sha256 } from './protocol.mjs';

/**
 * The code a pool job carries (085-compute-pool): which project a folder belongs to, the commit a revision names, and
 * that one commit as a git bundle. The user's checkout is only ever read: its refs, config and index stay as they were,
 * and the bundle is made in a repository of its own under a temporary folder.
 */

const runGit = promisify(execFile);
const MOST_OUTPUT = 64 * 1024 * 1024;
// Inherited from a hook or another git command, these would point git at the user's checkout instead of the folder named.
const LOCATIONS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_QUARANTINE_PATH'];

function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const name of LOCATIONS) delete env[name];
  return env;
}

const firstLine = error => String(error?.stderr || error?.message || error).trim().split('\n').at(-1);

/** A read of the checkout that never takes git's optional locks, so not even its index is written back. */
const readGit = (cwd, args) => execFileSync('git', ['--no-optional-locks', ...args],
  { cwd, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MOST_OUTPUT });

function topOf(folder) {
  try {
    return readGit(folder, ['rev-parse', '--show-toplevel']).trim();
  } catch (error) {
    if (/not a git repository/i.test(String(error.stderr))) return null;
    throw Error(`git could not read ${folder}: ${firstLine(error)}`);
  }
}

/**
 * The project a folder belongs to: `key` is the real path of its checkout's top folder, or of the folder itself outside
 * git, so a link or a subfolder names the same project a machine was allowed. `top` is where git runs for it.
 */
export function projectOf(cwd) {
  let folder;
  try {
    folder = realpathSync(cwd);
  } catch {
    throw Error(`${cwd} is not a folder on this Mac.`);
  }
  if (!statSync(folder).isDirectory()) throw Error(`${cwd} is not a folder.`);
  const top = topOf(folder);
  if (!top) return { key: folder, top: folder, git: false };
  const real = realpathSync(top);
  return { key: real, top: real, git: true };
}

/** Git's recorded checkout roots, not a folder inferred from its name. */
export function linkedWorktree(base, cwd) {
  return readGit(base, ['worktree', 'list', '--porcelain', '-z']).split('\0').includes('worktree ' + cwd)
    && realpathSync(readGit(base, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim())
      === realpathSync(readGit(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
}

/** Exact local checkout metadata, read without Git's optional locks. Branch changes at the same commit still change identity. */
export function experimentGitIdentity(cwd) {
  const identity = path => { const real = realpathSync(path), s = statSync(real); return [real, s.dev, s.ino]; };
  const git = identity(readGit(cwd, ['rev-parse', '--absolute-git-dir']).trim());
  const common = identity(readGit(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
  return [git, common, readGit(cwd, ['rev-parse', '--symbolic-full-name', 'HEAD']).trim()];
}

/** The whole name of the commit `rev` gives in the checkout at `top`. Anything that is not a commit there is refused. */
export function resolveRevision(top, rev) {
  const text = String(rev ?? '').trim();
  const refused = () => Error(`${text || 'An empty revision'} is not a commit in ${top}.`);
  // A revision that starts like an option would be read as one.
  if (!text || text.startsWith('-') || text.includes('\0')) throw refused();
  let sha;
  try {
    sha = readGit(top, ['rev-parse', '--verify', '--quiet', `${text}^{commit}`]).trim();
  } catch {
    throw refused();
  }
  if (!REVISION.test(sha)) throw refused();
  return sha;
}

/** The paths `git status` names in the checkout: changed, staged or untracked. None of them travels with a job. */
export function uncommittedIn(top) {
  const entries = readGit(top, ['status', '--porcelain', '-z']).split('\0');
  const paths = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!entry) continue;
    paths.push(entry.slice(3));
    // A rename or a copy names its old path next, which is no file of its own.
    if (/[RC]/.test(entry.slice(0, 2))) index++;
  }
  return paths;
}

/**
 * One commit of the checkout as a git bundle, for a worker that has none of its history: fetched at depth 1 into a
 * fresh bare repository under `tmp`, named `refs/heads/job` there and bundled. The worker marks the commit shallow
 * before it fetches the bundle. `cleanup` removes the bundle and its repository.
 */
export async function makeBundle({ top, revision, tmp = tmpdir() }) {
  if (!REVISION.test(revision ?? '')) throw Error('A bundle needs the whole name of a commit.');
  const folder = mkdtempSync(join(tmp, 'hobkin-pool-bundle-'));
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  try {
    const repository = join(folder, 'source.git');
    const git = args => runGit('git', args, { cwd: folder, env: gitEnv(), maxBuffer: MOST_OUTPUT });
    await git(['init', '-q', '--bare', repository]);
    try {
      // A file URL, not a path: git honours --depth over a transport, and the URL keeps spaces and % in the path intact.
      await git(['-C', repository, 'fetch', '-q', '--depth', '1', pathToFileURL(top).href, revision]);
    } catch (error) {
      throw Error(`${revision} could not be fetched from ${top}: ${firstLine(error)}`);
    }
    await git(['-C', repository, 'update-ref', 'refs/heads/job', revision]);
    const file = join(folder, 'job.bundle');
    await git(['-C', repository, 'bundle', 'create', file, 'refs/heads/job']);
    const bytes = readFileSync(file);
    return { file, bytes: bytes.length, sha256: sha256(bytes), cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
