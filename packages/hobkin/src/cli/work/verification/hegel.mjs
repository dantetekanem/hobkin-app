import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  checkIsolation,
  createSandboxWorkspace,
  HEGEL_SANDBOX_PROFILE,
  InterruptedError,
  isIdentifier,
  isPlainObject,
  materializeCommitSnapshot,
  MAX_STEPS,
  runInSandbox,
  sanitizeReason,
  UnavailableError,
} from './sandbox.mjs';

const exec = promisify(execFile);
const WORKER_SOURCE = new URL('./hegel-worker.mjs', import.meta.url);
const REQUIRED_HEGEL_FILES = [
  'dist/runnerCore.js',
  'dist/engine.js',
  'dist/errors.js',
  'dist/generators/index.js',
  'dist/browser/load-wasm.js',
  'dist/browser/runtime.js',
  'dist/browser/libhegel-wasm32-unknown-unknown.wasm',
];

function hasRequiredHegelFiles(pkgDir) {
  return typeof pkgDir === 'string' && REQUIRED_HEGEL_FILES.every(rel => existsSync(join(pkgDir, rel)));
}

export function resolveHegelPackageDir(override = undefined) {
  if (override !== undefined) {
    return hasRequiredHegelFiles(override) ? override : null;
  }
  try {
    const resolved = fileURLToPath(import.meta.resolve('@hegeldev/hegel/package.json'));
    const pkgDir = dirname(resolved);
    if (hasRequiredHegelFiles(pkgDir)) return pkgDir;
  } catch {
    // Fall through to ancestor node_modules search.
  }
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = join(dir, 'node_modules', '@hegeldev', 'hegel');
    if (hasRequiredHegelFiles(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

async function copyDirectoryFast(src, dst) {
  await mkdir(dirname(dst), { recursive: true, mode: 0o700 });
  if (process.platform === 'darwin' && existsSync('/bin/cp')) {
    try {
      await exec('/bin/cp', ['-cR', src, dst], {
        env: { PATH: '/bin:/usr/bin' },
      });
      return;
    } catch {
      // Cross-device or unsupported APFS clone; fall back to Node fs.cp.
    }
  }
  await cp(src, dst, { recursive: true });
}

async function stageHegelTools({ toolsDir, hegelPkgDir, config }) {
  const bunBin = await realpath(process.execPath);
  const workerPath = join(toolsDir, 'worker.mjs');
  const configPath = join(toolsDir, 'config.json');
  const hegelDst = join(toolsDir, 'hegel', 'dist');

  await Promise.all([
    copyFile(WORKER_SOURCE, workerPath),
    copyDirectoryFast(join(hegelPkgDir, 'dist'), hegelDst),
    writeFile(configPath, JSON.stringify(config), { mode: 0o600 }),
  ]);

  return { bunBin, workerPath, configPath };
}

function parseWorkerVerdict(fd3, expectedNonce, maxSteps) {
  const trimmed = fd3.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || parsed.nonce !== expectedNonce) return null;
  const cases = Number.isSafeInteger(parsed.cases) && parsed.cases >= 0 ? parsed.cases : undefined;
  if (parsed.kind === 'passed') {
    return { kind: 'passed', ...(cases !== undefined ? { cases } : {}) };
  }
  if (parsed.kind === 'violated' || parsed.kind === 'candidate_violation') {
    if (!Array.isArray(parsed.trace) || parsed.trace.length > maxSteps || !parsed.trace.every(isIdentifier)) {
      return null;
    }
    return { kind: parsed.kind, trace: [...parsed.trace], ...(cases !== undefined ? { cases } : {}) };
  }
  if (parsed.kind === 'error') {
    return {
      kind: 'error',
      reason: 'Hegel could not complete the adapter. Check its imports, result type and determinism.',
      ...(cases !== undefined ? { cases } : {}),
    };
  }
  return null;
}

async function runHegelInvocation({
  repo,
  head,
  rule,
  mode,
  replay,
  seed,
  signal,
  sandboxExecPath,
  tmpBase,
  hegelPkgDir,
}) {
  if (signal?.aborted) {
    return { kind: 'interrupted', reason: 'Property run aborted.' };
  }

  const workspace = await createSandboxWorkspace(tmpBase);
  try {
    await materializeCommitSnapshot({
      repo,
      head,
      requiredFiles: [rule.adapter, ...rule.files],
      destination: workspace.repoDir,
      signal,
    });

    const adapterPath = await realpath(join(workspace.repoDir, rule.adapter));
    const nonce = randomBytes(16).toString('hex');
    const config = {
      mode,
      adapterPath,
      ruleId: rule.id,
      head,
      actions: rule.actions,
      cases: rule.cases,
      steps: rule.steps,
      replay: mode === 'replay' ? replay : undefined,
      seed: seed ?? null,
      nonce,
    };

    const { bunBin, workerPath, configPath } = await stageHegelTools({
      toolsDir: workspace.toolsDir,
      hegelPkgDir,
      config,
    });

    const runResult = await runInSandbox({
      sandboxExecPath,
      profile: HEGEL_SANDBOX_PROFILE,
      defines: [
        ['WORK', workspace.work],
        ['TOOLS', workspace.toolsDir],
        ['BUN', bunBin],
      ],
      command: bunBin,
      args: [workerPath, configPath],
      cwd: workspace.repoDir,
      env: workspace.env,
      signal,
      captureFd3: true,
    });

    if (runResult.interrupted) {
      return { kind: 'interrupted', reason: 'Hegel property run was interrupted.' };
    }
    if (runResult.spawnError) {
      return {
        kind: 'error',
        reason: `Could not launch sandboxed Hegel worker: ${sanitizeReason(runResult.spawnError)}`,
      };
    }
    if (runResult.fd3Overflow) {
      return { kind: 'error', reason: 'Hegel worker output exceeded safe limit.' };
    }

    const maxSteps = mode === 'replay' ? MAX_STEPS : rule.steps;
    const verdict = parseWorkerVerdict(runResult.fd3, nonce, maxSteps);
    if (!verdict || runResult.code !== 0) return { kind: 'error', reason: 'Hegel exited without a valid verdict.' };
    return verdict;
  } catch (err) {
    if (err instanceof InterruptedError) {
      return { kind: 'interrupted', reason: sanitizeReason(err, 'Property run interrupted.') };
    }
    if (err instanceof UnavailableError) {
      return { kind: 'error', reason: sanitizeReason(err) };
    }
    return { kind: 'error', reason: sanitizeReason(err, 'Hegel execution failed unexpectedly.') };
  } finally {
    await workspace.cleanup();
  }
}

function sameTrace(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

export async function runHegelProperty({ repo, head, rule, replay, options = undefined }) {
  const signal = options?.signal;
  if (signal?.aborted) {
    return { state: 'interrupted', reason: 'Property run aborted.' };
  }

  const isolation = checkIsolation(options?.sandbox);
  if (!isolation.ok) {
    return { state: 'unavailable', reason: isolation.reason };
  }

  const hegelPkgDir = resolveHegelPackageDir(options?.hegelPackageDir);
  if (!hegelPkgDir) {
    return { state: 'unavailable', reason: 'Hegel runtime package (@hegeldev/hegel) is unavailable.' };
  }

  const tmpBase = options?.sandbox?.tmpBase;

  if (replay !== undefined) {
    const replayVerdict = await runHegelInvocation({
      repo,
      head,
      rule,
      mode: 'replay',
      replay,
      seed: null,
      signal,
      sandboxExecPath: isolation.sandboxExecPath,
      tmpBase,
      hegelPkgDir,
    });
    if (replayVerdict.kind === 'interrupted') {
      return { state: 'interrupted', reason: replayVerdict.reason };
    }
    if (replayVerdict.kind === 'passed') {
      return { state: 'passed', cases: replayVerdict.cases ?? 1 };
    }
    if (replayVerdict.kind === 'violated' && sameTrace(replayVerdict.trace, replay)) {
      return { state: 'violated', trace: replayVerdict.trace, cases: replayVerdict.cases ?? 1 };
    }
    return {
      state: 'unavailable',
      reason: replayVerdict.reason ?? 'Hegel replay did not produce a valid verdict.',
    };
  }

  const discovery = await runHegelInvocation({
    repo,
    head,
    rule,
    mode: 'discover',
    replay: undefined,
    seed: options?.seed ?? null,
    signal,
    sandboxExecPath: isolation.sandboxExecPath,
    tmpBase,
    hegelPkgDir,
  });

  if (discovery.kind === 'interrupted') {
    return { state: 'interrupted', reason: discovery.reason };
  }
  if (discovery.kind === 'passed') {
    return { state: 'passed', ...(discovery.cases !== undefined ? { cases: discovery.cases } : {}) };
  }
  if (discovery.kind !== 'candidate_violation') {
    return { state: 'unavailable', reason: discovery.reason ?? 'Hegel property check failed.' };
  }

  // Always confirm the minimized counterexample in a brand-new isolated sandbox before reporting violated.
  const confirm = await runHegelInvocation({
    repo,
    head,
    rule,
    mode: 'replay',
    replay: discovery.trace,
    seed: null,
    signal,
    sandboxExecPath: isolation.sandboxExecPath,
    tmpBase,
    hegelPkgDir,
  });

  if (confirm.kind === 'interrupted') {
    return { state: 'interrupted', reason: confirm.reason };
  }
  if (confirm.kind === 'violated' && sameTrace(confirm.trace, discovery.trace)) {
    return {
      state: 'violated',
      trace: discovery.trace,
      ...(discovery.cases !== undefined ? { cases: discovery.cases } : {}),
    };
  }
  if (confirm.kind === 'passed') {
    return {
      state: 'unavailable',
      reason: 'Minimized counterexample did not reproduce in a fresh isolated replay.',
    };
  }
  return {
    state: 'unavailable',
    reason: confirm.reason ?? 'Failed to confirm counterexample in a fresh isolated replay.',
  };
}
