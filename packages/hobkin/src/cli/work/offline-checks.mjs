import { execFile } from 'node:child_process';
import { frozenInstaller } from './offline-native.mjs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const FIXED_PATH = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin';


export function exactStableNode(releases, version) {
  const latest = releases.find(release => /^v\d+\.\d+\.\d+$/.test(release.version))?.version;
  if (!latest || latest !== version) throw new Error(`latest stable Node required: running ${version}, official release ${latest ?? 'unknown'}`);
  return latest;
}

export function verificationEnvironment(scratch, node) {
  return {
    CI: '1', LANG: 'C.UTF-8', PATH: `${dirname(node)}:${FIXED_PATH}`,
    HOME: join(scratch, 'home'), TMPDIR: join(scratch, 'tmp'),
    XDG_CACHE_HOME: join(scratch, 'cache'), XDG_CONFIG_HOME: join(scratch, 'config'), XDG_DATA_HOME: join(scratch, 'data'),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  };
}

export function productionConfigs(paths) {
  const configs = paths.filter(path => path.startsWith('_specs/') && path.endsWith('.cfg')).sort();
  if (!configs.length) throw new Error('no production TLC configurations found at candidate');
  return configs;
}

export function successfulTlc(output) {
  return output.includes('Model checking completed. No error has been found.') && /\bFinished in\b/.test(output);
}

async function latestNode() {
  const response = await fetch('https://nodejs.org/dist/index.json', { signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (!response.ok) throw new Error(`official Node release index unavailable (${response.status})`);
  return exactStableNode(await response.json(), process.version);
}

async function run(command, args, cwd, env, label, timeout = 20 * 60000) {
  try {
    return await exec(command, args, { cwd, env, timeout, maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`${label} failed (${error.code ?? error.signal ?? 'unknown'}): ${String(error.stderr || error.stdout || error.message).trim().slice(-1500)}`);
  }
}



/** Recompute evidence for the immutable local commit; never use results or command lines supplied by a worker. */
export async function verifyOfflineChecks({ projectPath, head }, isolatedRunner) {
  if (!isolatedRunner) throw Error('Offline checks require an isolated verification runner.');
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error('offline verification requires an exact commit SHA');
  const version = await latestNode();
  const scratch = await mkdtemp('/private/tmp/hobkin-offline-checks-');
  try {
    const env = verificationEnvironment(scratch, process.execPath);
    const work = join(scratch, 'work');
    const tree = join(work, 'tree');
    await mkdir(tree, { recursive: true });
    const git = (args, label) => run('/usr/bin/git', args, projectPath, env, label);
    const origin = (await git(['config', '--local', '--get', 'remote.origin.url'], 'repository scope')).stdout.trim();
    if (!/^(?:https:\/\/github\.com\/|git@github\.com:)dantetekanem\/hobkin-app(?:\.git)?$/.test(origin)) {
      throw new Error('offline verification is scoped to hobkin-app');
    }
    if ((await git(['rev-parse', `${head}^{commit}`], 'candidate resolution')).stdout.trim() !== head) throw new Error('candidate is not an exact commit');
    const paths = (await git(['ls-tree', '-r', '--name-only', '-z', head], 'candidate inventory')).stdout.split('\0');
    const archive = join(scratch, 'candidate.tar');
    await git(['archive', '--format=tar', `--output=${archive}`, head], 'candidate archive');
    await run('/usr/bin/tar', ['-xf', archive, '-C', tree], scratch, env, 'candidate extraction');
    const { install } = await frozenInstaller(work, join(scratch, 'tools'));
    await install(join(tree, 'packages/hobkin'));
    await install(tree);
    return await isolatedRunner({ projectPath, tree, head, version, configs: productionConfigs(paths) });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

