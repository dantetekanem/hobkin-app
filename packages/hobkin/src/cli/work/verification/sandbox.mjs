import { spawn } from 'node:child_process';
import { setPriority } from 'node:os';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { committedInputs } from './catalog.mjs';
import { dirname, join, resolve } from 'node:path';

export const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const DIGEST = /^[a-f0-9]{64}$/;
export const ACTION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
export const DEFAULT_ACTIONS = Object.freeze(['restart', 'timeout', 'write-interrupted', 'reorder']);
export const MAX_STEPS = 30;

const MAX_STDIO_BYTES = 64 * 1024;
const MAX_FD3_BYTES = 256 * 1024;
const ABORT_KILL_GRACE_MS = 250;
export const DEFAULT_SANDBOX_TIMEOUT_MS = 5 * 60 * 1000;

const activeSandboxPgids = new Set();
let exitReaperRegistered = false;

export function reapActiveSandboxes() {
  for (const pgid of activeSandboxPgids) {
    try {
      process.kill(-pgid, 'SIGKILL');
    } catch {
      try {
        process.kill(pgid, 'SIGKILL');
      } catch {
        // Process group already exited.
      }
    }
  }
  activeSandboxPgids.clear();
  exitReaperRegistered = false;
}

function registerSandboxPgid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  activeSandboxPgids.add(pid);
  if (!exitReaperRegistered) {
    exitReaperRegistered = true;
    process.once('exit', reapActiveSandboxes);
  }
}

function unregisterSandboxPgid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  activeSandboxPgids.delete(pid);
  if (activeSandboxPgids.size === 0 && exitReaperRegistered) {
    process.off('exit', reapActiveSandboxes);
    exitReaperRegistered = false;
  }
}

export const HEGEL_SANDBOX_PROFILE = `(version 1)
(deny default)
(import "system.sb")
(allow sysctl-read)
(allow process-exec (literal (param "BUN")))
(allow signal (target same-sandbox))
(allow file-read-metadata)
(allow file-read* file-map-executable
  (literal (param "BUN"))
  (subpath "/System")
  (subpath "/usr/bin")
  (subpath "/bin")
  (subpath (param "TOOLS")))
(allow file-read*
  (literal "/dev/null")
  (literal "/dev/urandom")
  (literal "/dev/random")
  (subpath (param "WORK")))
(allow file-write*
  (subpath (param "WORK"))
  (literal "/dev/null"))`;

// Bombadil manages a local browser via loopback CDP only; remote/outgoing network and owner home remain denied.
export const BOMBADIL_SANDBOX_PROFILE = `(version 1)
(deny default)
(import "system.sb")
(allow sysctl-read)
(allow process-exec process-fork)
(allow signal (target same-sandbox))
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow file-read-metadata)
(allow file-read* file-map-executable
  (subpath "/System")
  (subpath "/Library/Frameworks")
  (subpath "/usr/bin")
  (subpath "/bin")
  (subpath (param "TOOLS"))
  (subpath (param "BOMBADIL_DIR"))
  (subpath (param "BROWSER_DIR")))
(allow file-read*
  (literal "/dev/null")
  (literal "/dev/urandom")
  (literal "/dev/random")
  (subpath (param "WORK")))
(allow file-write*
  (subpath (param "WORK"))
  (literal "/dev/null"))`;

export class InterruptedError extends Error {
  constructor(message = 'Property check interrupted.') {
    super(message);
    this.name = 'InterruptedError';
  }
}

export class UnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnavailableError';
  }
}

export const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const isIdentifier = value =>
  typeof value === 'string' && ACTION_ID.test(value) && !Object.hasOwn(Object.prototype, value);

export function sanitizeReason(input, fallback = 'Property check could not complete.') {
  const raw = typeof input === 'string'
    ? input
    : input instanceof Error
      ? input.message
      : String(input ?? '');
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\/Users\/[^/\s]+(?:\/[^\s"']*)*/g, '<home>')
    .replace(/\/private\/tmp\/hobkin-prop-[^\s"']*/g, '<sandbox>')
    .replace(/https?:\/\/\S+/gi, '<url>')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(?:token|password|secret|apikey|api_key|authorization)\s*[=:]\s*\S+/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
}

export function checkIsolation(opts = undefined) {
  const platform = opts?.platform ?? process.platform;
  const sandboxExecPath = opts?.sandboxExecPath ?? '/usr/bin/sandbox-exec';
  if (platform !== 'darwin') {
    return {
      ok: false,
      reason: 'Isolated property execution requires macOS sandbox-exec; refusing to run unsandboxed.',
    };
  }
  if (typeof sandboxExecPath !== 'string' || !sandboxExecPath.startsWith('/')) {
    return {
      ok: false,
      reason: 'Invalid macOS sandbox-exec path; refusing to run unsandboxed.',
    };
  }
  try {
    const info = statSync(sandboxExecPath);
    if (!info.isFile()) {
      return {
        ok: false,
        reason: 'macOS sandbox-exec is not a regular executable; refusing to run unsandboxed.',
      };
    }
    accessSync(sandboxExecPath, constants.X_OK);
  } catch {
    return {
      ok: false,
      reason: 'macOS sandbox-exec is unavailable; refusing to run unsandboxed.',
    };
  }
  return { ok: true, sandboxExecPath };
}

function killProcessTree(child, sig) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {
      // Process already exited.
    }
  }
}

export async function materializeCommitSnapshot({ repo, head, requiredFiles, destination, signal }) {
  if (signal?.aborted) throw new InterruptedError();
  let files;
  try { files = await committedInputs(repo, head, requiredFiles); }
  catch { throw new UnavailableError('Required inputs must be regular files in the pinned commit, within snapshot bounds.'); }
  for (const [name, bytes] of files) {
    if (signal?.aborted) throw new InterruptedError();
    const path = join(destination, name);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    // Exclusive creation also rejects two different Git paths aliasing on a case-insensitive volume.
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  }
}

export async function createSandboxWorkspace(tmpBaseOverride = undefined) {
  const base = typeof tmpBaseOverride === 'string' && tmpBaseOverride.startsWith('/')
    ? tmpBaseOverride
    : existsSync('/private/tmp')
      ? '/private/tmp'
      : '/tmp';
  const rawScratch = await mkdtemp(join(base, 'hobkin-prop-'));
  const scratch = await realpath(rawScratch);
  const work = join(scratch, 'work');
  const repoDir = join(work, 'repo');
  const homeDir = join(work, 'home');
  const tmpDir = join(work, 'tmp');
  const toolsDir = join(scratch, 'tools');

  await Promise.all([work, repoDir, homeDir, tmpDir, toolsDir].map(dir => mkdir(dir, { recursive: true, mode: 0o700 })));

  const env = {
    CI: '1',
    PATH: `${toolsDir}:/usr/bin:/bin`,
    HOME: homeDir,
    TMPDIR: tmpDir,
    LANG: 'C.UTF-8',
    LC_ALL: 'C',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    NO_COLOR: '1',
    BUN_INSTALL_CACHE_DIR: join(tmpDir, 'bun-cache'),
  };

  let cleaned = false;
  async function cleanup() {
    if (cleaned) return;
    cleaned = true;
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }

  return { scratch, work, repoDir, homeDir, tmpDir, toolsDir, env, cleanup };
}

/**
 * Runs a command inside macOS sandbox-exec with a bounded execution timeout,
 * AbortSignal cancellation, and a process exit PGID reaper so detached children never survive host quit.
 */
export async function runInSandbox({
  sandboxExecPath,
  profile,
  defines,
  command,
  args,
  cwd,
  env,
  signal,
  timeoutMs = DEFAULT_SANDBOX_TIMEOUT_MS,
  captureFd3 = false,
}) {
  if (signal?.aborted) {
    return {
      code: null,
      exitSignal: null,
      interrupted: true,
      timedOut: false,
      stdout: '',
      stderr: '',
      fd3: '',
      fd3Overflow: false,
      spawnError: null,
    };
  }

  const sandboxArgs = [
    ...defines.flatMap(([key, value]) => ['-D', `${key}=${value}`]),
    '-p',
    profile,
    command,
    ...args,
  ];

  return new Promise(resolvePromise => {
    const child = spawn(sandboxExecPath, sandboxArgs, {
      cwd,
      env,
      detached: true,
      stdio: captureFd3 ? ['ignore', 'pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
    });

    if (child.pid) {
      registerSandboxPgid(child.pid);
      // A foreground turn can start during a check. Lower the child's priority while it runs.
      try { setPriority(child.pid, 12); } catch { /* Already exited, or priority changes unsupported. */ }
    }
    const outChunks = [];
    let outLen = 0;
    const errChunks = [];
    let errLen = 0;
    const fd3Chunks = [];
    let fd3Len = 0;
    let fd3Overflow = false;
    let aborted = false;
    let timedOut = false;
    let executionTimer = null;
    let killTimer = null;
    let settled = false;

    const finish = result => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (executionTimer) clearTimeout(executionTimer);
      if (killTimer) clearTimeout(killTimer);
      if (aborted || timedOut) killProcessTree(child, 'SIGKILL');
      unregisterSandboxPgid(child.pid);
      resolvePromise(result);
    };

    const stopChild = () => {
      if (aborted) return;
      aborted = true;
      killProcessTree(child, 'SIGTERM');
      killTimer = setTimeout(() => killProcessTree(child, 'SIGKILL'), ABORT_KILL_GRACE_MS);
      killTimer.unref?.();
    };

    const onAbort = () => stopChild();
    signal?.addEventListener('abort', onAbort, { once: true });

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      executionTimer = setTimeout(() => {
        timedOut = true;
        stopChild();
      }, timeoutMs);
      executionTimer.unref?.();
    }

    child.stdout.on('data', chunk => {
      const remaining = MAX_STDIO_BYTES - outLen;
      if (remaining <= 0) return;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      outChunks.push(slice);
      outLen += slice.length;
    });

    child.stderr.on('data', chunk => {
      const remaining = MAX_STDIO_BYTES - errLen;
      if (remaining <= 0) return;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      errChunks.push(slice);
      errLen += slice.length;
    });

    if (captureFd3 && child.stdio[3]) {
      child.stdio[3].on('data', chunk => {
        if (fd3Len + chunk.length > MAX_FD3_BYTES) {
          fd3Overflow = true;
          return;
        }
        fd3Chunks.push(chunk);
        fd3Len += chunk.length;
      });
    }

    child.on('error', err => {
      finish({
        code: null,
        exitSignal: null,
        interrupted: aborted || timedOut || Boolean(signal?.aborted),
        timedOut,
        stdout: Buffer.concat(outChunks, outLen).toString('utf8'),
        stderr: Buffer.concat(errChunks, errLen).toString('utf8'),
        fd3: Buffer.concat(fd3Chunks, fd3Len).toString('utf8'),
        fd3Overflow,
        spawnError: err,
      });
    });

    child.on('close', (code, exitSignal) => {
      finish({
        code,
        exitSignal,
        interrupted: aborted || timedOut || Boolean(signal?.aborted) || exitSignal !== null,
        timedOut,
        stdout: Buffer.concat(outChunks, outLen).toString('utf8'),
        stderr: Buffer.concat(errChunks, errLen).toString('utf8'),
        fd3: Buffer.concat(fd3Chunks, fd3Len).toString('utf8'),
        fd3Overflow,
        spawnError: null,
      });
    });
  });
}

export function isPathInside(candidate, container) {
  const resolveReal = target => {
    try {
      return realpathSync(target);
    } catch {
      return resolve(target);
    }
  };
  const resolvedCandidate = resolve(candidate);
  const resolvedContainer = resolve(container);
  if (resolvedCandidate === resolvedContainer || resolvedCandidate.startsWith(`${resolvedContainer}/`)) {
    return true;
  }
  const realCandidate = resolveReal(candidate);
  const realContainer = resolveReal(container);
  return realCandidate === realContainer || realCandidate.startsWith(`${realContainer}/`);
}
