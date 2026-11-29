import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
    const node = join(tools, 'node');
    const env = { CI: '1', PATH: `${tools}:/usr/bin:/bin`, HOME: join(work, 'home'), TMPDIR: join(work, 'tmp'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    await Promise.all([work, tools, env.HOME, env.TMPDIR, join(work, 'store/v11')].map(dir => mkdir(dir, { recursive: true })));
    await copyFile(process.execPath, node);
    const installed = join(homedir(), '.local/share/mise/installs/npm-pnpm/11.12.0');
    const pnpm = resolve(dirname(await realpath(join(installed, 'bin/pnpm'))), '..');
    await cp(pnpm, join(tools, 'pnpm'), { recursive: true });
    const store = join(homedir(), 'Library/pnpm/store/v11');
    await copyFile(join(store, 'index.db'), join(work, 'store/v11/index.db'));
    await symlink(join(store, 'files'), join(work, 'store/v11/files'));
    const sandbox = (args, cwd) => exec('/usr/bin/sandbox-exec', ['-D', `WORK=${work}`, '-D', `TOOLS=${tools}`, '-D', `CAS=${store}/files`, '-p', profile, node, ...args], { cwd, env, timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    return { env, sandbox, install: cwd => sandbox([join(tools, 'pnpm/bin/pnpm.mjs'), 'install', '--offline', '--frozen-lockfile', '--trust-lockfile', '--no-runtime', '--ignore-scripts', '--ignore-pnpmfile', '--config.enable-global-virtual-store=false', '--config.verify-store-integrity=true', '--config.package-import-method=copy', `--store-dir=${work}/store`], cwd) };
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
    for (const [name, sha] of [['candidate', head], ['prior', fallback]]) {
      const tree = join(work, name);
      await mkdir(tree);
      const archive = join(scratch, `${name}.tar`);
      await exec('/usr/bin/git', ['archive', '--format=tar', '-o', archive, sha], { cwd: projectPath, env });
      await exec('/usr/bin/tar', ['-xf', archive, '-C', tree], { env });
      await install(join(tree, 'packages/hobkin'));
    }
    await copyFile(new URL('./offline-rollback.mjs', import.meta.url), join(tools, 'rollback.mjs'));
    await sandbox(['--input-type=module', '-e', `import { rehearseCheckoutPair } from './rollback.mjs'; const scratch = process.argv[1]; await rehearseCheckoutPair({scratch, candidate:scratch+'/candidate', prior:scratch+'/prior', env:process.env});`, work], tools);
    await checkPair();
    return `${head} -> ${fallback}: the upstream runtime recovered candidate Work and SQLite records on ${process.version}, with Work off.`;
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
