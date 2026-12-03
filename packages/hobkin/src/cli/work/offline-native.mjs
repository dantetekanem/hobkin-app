import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
// No network, owner home, host API or writable toolchain. All candidate descendants inherit this policy.
const profile = `(version 1)(deny default)(import "system.sb")
(allow process-exec process-fork sysctl-read)(allow signal (target same-sandbox))
(allow file-read-metadata)
(allow file-read* file-map-executable (subpath "/System") (subpath "/usr/bin") (subpath "/bin")
 (literal "/dev/null") (literal "/dev/urandom") (subpath (param "TOOLS")) (subpath (param "WORK")))
(allow file-read* (subpath (param "CAS")))
(allow file-write* (subpath (param "WORK")) (literal "/dev/null"))`;

/** Use a private store index and immutable package content; do not run a checkout's installer as the owner. */
export async function frozenInstaller(work, tools) {
  const bun = join(tools, 'bun');
  const env = { CI: '1', PATH: `${tools}:/usr/bin:/bin`, HOME: join(work, 'home'), TMPDIR: join(work, 'tmp'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  await Promise.all([work, tools, env.HOME, env.TMPDIR].map(dir => mkdir(dir, { recursive: true })));
  await copyFile(process.execPath, bun);
  const sandbox = (args, cwd, runtime = bun, cas = tools) => exec('/usr/bin/sandbox-exec', ['-D', `WORK=${work}`, '-D', `TOOLS=${tools}`, '-D', `CAS=${cas}`, '-p', profile, runtime, ...args], { cwd, env, timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
  async function install(cwd) {
    // hobkin runs on Bun only: a revision without a Bun lockfile cannot be installed offline here.
    if (!existsSync(join(cwd, 'bun.lock'))) throw Error('No supported frozen install in this revision.');
    // A private clone of the cache: the installer cannot write the owner's packages.
    const cache = join(work, 'bun-cache');
    if (!existsSync(cache)) await exec('/bin/cp', ['-cR', join(homedir(), '.bun/install/cache'), cache]);
    await sandbox(['install', '--offline', '--frozen-lockfile', '--ignore-scripts', '--backend=copyfile', '--cache-dir', cache], cwd);
    return bun;
  }
  return { env, sandbox, install };
}

/** Rehearse the local development checkout's way back: its configured upstream default branch, never an arbitrary HEAD^. */
export async function nativeCheckoutRollback({ projectPath, head, fallback }) {
  if (process.platform !== 'darwin' || ![head, fallback].every(sha => /^[0-9a-f]{40}$/.test(sha)) || head === fallback) {
    throw Error('Rollback needs distinct, bound candidate and upstream commits on macOS.');
  }
  const scratch = await mkdtemp('/private/tmp/hobkin-recovery-');
  try {
    const work = join(scratch, 'work');
    const tools = join(scratch, 'tools');
    const { env, sandbox, install } = await frozenInstaller(work, tools);
    const git = async (...args) => (await exec('/usr/bin/git', args, { cwd: projectPath, env, timeout: 10000 })).stdout.trim();
    const checkPair = async () => {
      const branch = await git('symbolic-ref', '--short', 'HEAD');
      if (await git('rev-parse', '--symbolic-full-name', '@{upstream}') !== await git('symbolic-ref', 'refs/remotes/origin/HEAD')
          || await git('rev-parse', `refs/remotes/origin/${branch}`) !== fallback || await git('rev-parse', 'HEAD') !== head) {
        throw Error('Checkout or upstream default branch changed.');
      }
      await git('merge-base', '--is-ancestor', fallback, head);
    };
    await checkPair();
    const runtimes = [];
    for (const [name, sha] of [['candidate', head], ['prior', fallback]]) {
      const tree = join(work, name);
      await mkdir(tree);
      const archive = join(scratch, `${name}.tar`);
      await exec('/usr/bin/git', ['archive', '--format=tar', '-o', archive, sha], { cwd: projectPath, env });
      await exec('/usr/bin/tar', ['-xf', archive, '-C', tree], { env });
      runtimes.push(await install(join(tree, 'packages/hobkin')));
    }
    await copyFile(new URL('./offline-rollback.mjs', import.meta.url), join(tools, 'rollback.mjs'));
    await sandbox(['--input-type=module', '-e', `import { rehearseCheckoutPair } from './rollback.mjs'; const [scratch, candidateRuntime, priorRuntime] = process.argv.slice(1); await rehearseCheckoutPair({scratch, candidateRuntime, priorRuntime, candidate:scratch+'/candidate', prior:scratch+'/prior', env:process.env});`, work, ...runtimes], tools);
    await checkPair();
    return `${head} -> ${fallback}: the upstream runtime recovered candidate Work and SQLite records with their respective runtimes and Work off.`;
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
