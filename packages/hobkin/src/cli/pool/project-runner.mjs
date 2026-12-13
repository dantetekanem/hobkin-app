import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, closeSync, constants, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECK_OUTPUT_BYTES, CHECK_WALL_MS, MOST_CHECK_OUTPUT_BYTES, MOST_CHECK_WALL_MS, safeRelative, validTestImage } from './protocol.mjs';

export { validTestImage };
const PYTHON = '/usr/bin/python3', SNAPSHOT = fileURLToPath(new URL('./project-snapshot.py', import.meta.url));
const SECCOMP = '/usr/share/containers/seccomp.json', HOST_PATH = '/usr/sbin:/usr/bin:/sbin:/bin';
const WALL_MS = 120_000, OUTPUT_LIMIT = 64 * 1024;

function localEngine() {
  if (process.platform !== 'linux' || !process.getuid?.()) throw Error('Project tests need a non-root Linux worker with local rootless Podman.');
  // The worker user's own home, never a hobkin home.
  const uid = process.getuid(), userHome = userInfo().homedir, runtime = `/run/user/${uid}`;
  for (const file of ['/usr/bin/podman', '/usr/bin/timeout', PYTHON]) accessSync(file, constants.X_OK);
  accessSync(SECCOMP, constants.R_OK);
  // Podman also reads mounts.conf independently of containers.conf. Do not inherit any automatic host mounts.
  for (const file of ['/usr/share/containers/mounts.conf', '/etc/containers/mounts.conf', join(userHome, '.config/containers/mounts.conf')]) {
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.size > 64 * 1024 || readFileSync(file, 'utf8').split('\n').some(line => line.trim() && !line.trimStart().startsWith('#')))) {
      throw Error('Project tests require Podman without automatic host mounts.');
    }
  }
  return { file: '/usr/bin/podman', watchdog: true, prefix: ['--remote=false'], env: { PATH: HOST_PATH, HOME: userHome, XDG_RUNTIME_DIR: runtime,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus`, CONTAINERS_CONF: '/dev/null' } };
}

/** The last `limit` bytes of `bytes` as text, starting on a whole character, so the text is never longer than the bound. */
function endOf(bytes, limit) {
  let start = Math.max(0, bytes.length - limit);
  // A UTF-8 continuation byte is 10xxxxxx: the character it belongs to began before the cut.
  while (start < bytes.length && start > 0 && (bytes[start] & 0xc0) === 0x80) start += 1;
  return bytes.subarray(start).toString('utf8');
}

// Only fixed worker programs enter here. No ambient environment, shell, inherited cwd, tty, or unlimited output. With `tail`, as a named
// check runs, stdout and stderr are kept together in the order they came and only their last `limit` bytes are kept: more output than
// that does not stop the command, so it still ends with its own exit code.
function invoke({ file, prefix, env, watchdog }, args, { stdin = 'ignore', stdout = 'pipe', signal, timeoutMs = 8_000, limit = OUTPUT_LIMIT, tail = false } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    // Coreutils also bounds local Podman clients waiting on a lock after the worker process dies.
    const command = watchdog ? ['/usr/bin/timeout', '--signal=KILL', `${Math.ceil(timeoutMs / 1000) + 2}s`, file] : [file];
    const child = spawn(command[0], [...command.slice(1), ...prefix, ...args], { env, cwd: '/', stdio: [stdin, stdout, 'pipe'], detached: true });
    const out = [], err = [];
    let size = 0, seen = 0, timedOut = false, truncated = false;
    const kill = () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ }
      }
      child.stdout?.destroy(); child.stderr?.destroy();
    };
    const collect = chunks => chunk => {
      const keep = chunk.subarray(0, limit - size);
      if (keep.length) { chunks.push(keep); size += keep.length; }
      if (keep.length < chunk.length) { truncated = true; kill(); }
    };
    // The end of both streams, oldest chunks dropped first.
    const keepEnd = chunk => {
      out.push(chunk); size += chunk.length; seen += chunk.length;
      while (size - out[0].length >= limit) size -= out.shift().length;
    };
    child.stdout?.on('data', tail ? keepEnd : collect(out)); child.stderr.on('data', tail ? keepEnd : collect(err));
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    child.once('error', () => reject(Error('A required local project runner program could not start.')));
    child.once('close', code => {
      clearTimeout(timer); signal?.removeEventListener('abort', kill);
      if (signal?.aborted) return reject(Error('Project test aborted.'));
      if (tail) return resolve({ output: endOf(Buffer.concat(out), limit), cut: seen > limit, exitCode: timedOut ? null : code, timedOut });
      resolve({ stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(),
        exitCode: timedOut || truncated ? null : code, timedOut, truncated });
    });
  });
}

async function inspectEngine(engine, image, signal) {
  const read = async args => {
    const result = await invoke(engine, args, { signal, limit: 256 * 1024 });
    if (result.exitCode !== 0) throw Error('The local Podman engine or the pinned image is unavailable.');
    try { return JSON.parse(result.stdout); } catch { throw Error('The local Podman engine did not return its expected metadata.'); }
  };
  const [info, images] = await Promise.all([read(['info', '--format=json']), read(['image', 'inspect', image.slice(7)])]);
  const host = info.host, engineVersion = info.version?.Version;
  if (host?.security?.rootless !== true || host.security.seccompEnabled !== true || host.cgroupVersion !== 'v2'
    || !Array.isArray(host.cgroupControllers) || !['cpu', 'memory', 'pids'].every(c => host.cgroupControllers.includes(c)) || typeof engineVersion !== 'string' || !/^\d+\.\d+\.\d+[\w.+~-]{0,48}$/.test(engineVersion)) {
    throw Error('Project tests require rootless Podman with seccomp and delegated cgroup v2 CPU, memory and PID controllers.');
  }
  if (images?.length !== 1 || images[0].Os !== 'linux' || !host.arch || images[0].Architecture !== host.arch || ![image, image.slice(7)].includes(images[0].Id)) throw Error('The installed Linux toolchain image does not match its pinned ID.');
  return createHash('sha256').update(JSON.stringify([image, engineVersion, host.arch])).update(readFileSync(new URL(import.meta.url))).update(readFileSync(SNAPSHOT)).digest('hex');
}

/** Cheap capability refresh; only a successful explicit enable-time execution issues a proof. */
export async function testImageReady(image, proof, { engine = localEngine } = {}) {
  if (!validTestImage(image) || typeof proof !== 'string' || proof.length !== 64 || !/^[0-9a-f]{64}$/.test(proof)) return false;
  try { return await inspectEngine(engine(), image) === proof; } catch { return false; }
}

// This fixed bootstrap runs BEFORE unpacking the project. Check what the kernel actually enforced, not merely CLI flags.
// No project-controlled string is shell source: the executable, cwd and arguments stay separate positional parameters.
// Besides /etc/hostname, the one file Podman always mounts from the container's own data is its empty, read-only /run/.containerenv.
const BOOTSTRAP = `set -eu
refuse() { echo "Project sandbox refused: $1." >&2; exit 125; }
[ "$$" = 1 ] || refuse pid
command -v awk >/dev/null && command -v tar >/dev/null || refuse toolchain
awk '$1=="Uid:" {u=($2==65532 && $3==65532 && $4==65532 && $5==65532)}
     $1=="CapBnd:" {b=($2 ~ /^0+$/)} $1=="NoNewPrivs:" {n=($2==1)} $1=="Seccomp:" {s=($2==2)} END {exit !(u && b && n && s)}' /proc/self/status || refuse privileges
read -r v < /sys/fs/cgroup/memory.max && [ "$v" = 1073741824 ] && [ ! -w /sys/fs/cgroup/memory.max ] || refuse memory
read -r v < /sys/fs/cgroup/memory.swap.max && [ "$v" = 0 ] && [ ! -w /sys/fs/cgroup/memory.swap.max ] || refuse swap
read -r v < /sys/fs/cgroup/pids.max && [ "$v" = 128 ] && [ ! -w /sys/fs/cgroup/pids.max ] || refuse pids
read -r q p < /sys/fs/cgroup/cpu.max && [ "$q" = 100000 ] && [ "$p" = 100000 ] && [ ! -w /sys/fs/cgroup/cpu.max ] || refuse cpu
awk 'NR>2 && $1!="lo:" {exit 1}' /proc/net/dev || refuse network
awk '{for(i=7;i<=NF && $i!="-";i++); fs=$(i+1); at=$5; root=$4;
  if(at=="/" && $6 ~ /(^|,)ro(,|$)/) next;
  if(at=="/etc/hostname" && root ~ /\\/userdata\\/hostname$/) next;
  if(at=="/run/.containerenv" && fs=="tmpfs" && root ~ /\\/userdata\\/\\.containerenv$/ && $6 ~ /(^|,)ro(,|$)/) next;
  if((at=="/work" || at=="/tmp" || at=="/run" || at=="/dev" || at=="/dev/shm") && fs=="tmpfs" && root=="/") next;
  if(at ~ /^\\/dev\\/(null|zero|full|random|urandom|tty)$/ && (fs=="tmpfs" || fs=="devtmpfs") && root==substr(at,5)) next;
  if((at=="/dev/pts" && fs=="devpts") || (at=="/dev/mqueue" && fs=="mqueue") || (at=="/sys/fs/cgroup" && fs=="cgroup2")) next;
  if(at ~ /^\\/proc(\\/|$)/ && fs=="proc" || at ~ /^\\/sys(\\/|$)/ && fs=="sysfs") next;
  if(at ~ /^\\/(proc|sys)\\// && (fs=="tmpfs" && root=="/" || (fs=="tmpfs" || fs=="devtmpfs") && root=="/null")) next;
  exit 1}' /proc/self/mountinfo || refuse mounts
if [ -e /etc/hostname ]; then read -r n < /etc/hostname && [ "$n" = project-test ] && [ ! -w /etc/hostname ] || refuse mounts; fi
mkdir /work/project
cd /work/project
tar -xf - || refuse archive
cd "./$1" || refuse cwd
shift
exec "$@" </dev/null`;

// Each flag here is one rootless Podman 5.4 accepts. A rootless container already has a user namespace of its own, inside the
// worker user's subordinate range; a container with no network gets no DNS; a tmpfs takes its owner from `U`, not `uid=`.
function runArgs(image, name, hooks, cwd, argv, engineSeconds = 125) {
  return [`--hooks-dir=${hooks}`, 'run', '--rm', `--name=${name}`, `--timeout=${engineSeconds}`, '--stop-timeout=0', '--restart=no', '--interactive',
    '--pull=never', '--read-only', '--read-only-tmpfs=false', '--image-volume=ignore', '--user=65532:65532',
    '--network=none', '--pid=private', '--ipc=private', '--uts=private', '--cgroupns=private', '--cgroups=enabled',
    '--cap-drop=all', '--security-opt=no-new-privileges', `--security-opt=seccomp=${SECCOMP}`,
    '--cpus=1', '--memory=1g', '--memory-swap=1g', '--pids-limit=128', '--ulimit=nofile=256:256', '--ulimit=fsize=67108864:67108864', '--ulimit=core=0:0',
    '--shm-size=16m', '--tmpfs=/work:rw,exec,nosuid,nodev,size=256m,mode=0700,U',
    '--tmpfs=/tmp:rw,nosuid,nodev,size=32m,mode=1777', '--tmpfs=/run:rw,nosuid,nodev,noexec,size=1m,mode=0755',
    '--no-healthcheck', '--http-proxy=false', '--unsetenv-all', '--systemd=false', '--sdnotify=ignore', '--log-driver=none',
    '--no-hosts', '--hostname=project-test', '--passwd=false', '--workdir=/', '--entrypoint=/usr/bin/env',
    image.slice(7), '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', 'HOME=/tmp', 'TMPDIR=/tmp', 'LANG=C', '/bin/sh', '-c', BOOTSTRAP, 'project-test', cwd, ...argv];
}

// An error that came before the project's command could start in the container: whoever reads it may say nothing ran.
const beforeRun = (error, words = null) => Object.assign(words ? Error(words) : error, { nothingRan: true });

/**
 * One isolated run. With `check`, as a named check runs (098-check-evidence), the run has its own time limit, the end of its output is kept
 * however long it is, the engine's own lifetime follows the limit, and an engine or image that is not the one the worker verified (`proof`)
 * runs nothing. Every error before the container started says so (`nothingRan`).
 */
async function execute({ workspace, image, argv, cwd = '.', signal, proof: verified = null }, { engine = localEngine, timeoutMs = WALL_MS, outputBytes = OUTPUT_LIMIT, check = false } = {}) {
  if (!validTestImage(image)) throw beforeRun(Error('Select a full immutable local toolchain image ID.'));
  if (!safeRelative(cwd)) throw beforeRun(Error('Choose a working directory within the worker workspace.'));
  if (!Array.isArray(argv) || !argv.length || argv.length > 128 || !argv.every(x => typeof x === 'string' && x.length <= 4096 && !x.includes('\0'))
    || !argv[0] || argv[0].startsWith('-') || Buffer.byteLength(argv.join('\0')) > 16_384) throw beforeRun(Error('Pass a bounded executable and argument list (up to 128 arguments, 16 KiB total).'));
  signal?.throwIfAborted();
  let podman, proof;
  try {
    podman = engine();
    proof = await inspectEngine(podman, image, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw beforeRun(error, check ? `This machine's isolated runner is not ready: ${error.message}` : null);
  }
  if (verified !== null && proof !== verified) throw beforeRun(Error("This machine's isolated runner is not the one this worker verified when it was enabled."));
  const scratch = mkdtempSync('/tmp/hobkin-project-test-'), archive = join(scratch, 'archive');
  let writeFd, readFd;
  try {
    writeFd = openSync(archive, 'wx', 0o600); readFd = openSync(archive, 'r'); unlinkSync(archive);
    const staged = await invoke({ file: PYTHON, prefix: ['-I', '-S', '-B'], env: { PATH: HOST_PATH } }, [SNAPSHOT, workspace, cwd],
      { stdout: writeFd, signal, timeoutMs: 30_000, limit: 4096 });
    if (staged.exitCode !== 0) {
      const why = staged.stderr.trim() || 'Workspace snapshot exceeded its size or time limit.';
      throw beforeRun(Error(check ? `The check's files could not be handed to the isolated runner: ${why}` : why));
    }
    const name = `hobkin-test-${randomUUID()}`;
    try {
      const started = Date.now();
      const result = check
        ? await invoke(podman, runArgs(image, name, scratch, cwd, argv, Math.ceil(timeoutMs / 1000) + 5), { stdin: readFd, signal, timeoutMs, limit: outputBytes, tail: true })
        : await invoke(podman, runArgs(image, name, scratch, cwd, argv), { stdin: readFd, signal, timeoutMs: Math.min(WALL_MS, timeoutMs) });
      const durationMs = Date.now() - started;
      if (result.exitCode === 125) {
        const sandbox = (result.stderr ?? result.output).match(/Project sandbox refused: (pid|toolchain|privileges|memory|swap|pids|cpu|network|mounts|archive|cwd)\./)?.[1];
        // The sandbox refuses before it unpacks the project, so its own refusal ran nothing. Any other 125 may be the engine's or the command's.
        if (sandbox) throw beforeRun(Error(`The project sandbox failed its ${sandbox} check.`));
        throw Error('Podman or the local image refused the isolated command (125).');
      }
      return { result: check ? { ...result, durationMs } : result, proof };
    } finally {
      // The CLI's process group is not the container. Remove by our unique name even on cancellation/output overflow.
      // --timeout and --rm are also enforced by the engine if the worker itself disappears mid-call.
      const removed = await invoke(podman, ['rm', '--force', '--ignore', '--time=0', name]);
      if (removed.exitCode !== 0) throw Error('Could not confirm project container cleanup; its engine lifetime is limited to 125 seconds.');
    }
  } finally {
    if (writeFd !== undefined) closeSync(writeFd);
    if (readFd !== undefined) closeSync(readFd);
    rmSync(archive, { force: true }); rmdirSync(scratch);
  }
}

// A model can request parallel tools. One worker job/slot may consume only one container's resource budget at a time.
let testing = false;
export async function runProjectCommand(request, dependencies) {
  if (testing) throw Error('A project test is already running in this worker job.');
  testing = true;
  try { return (await execute(request, dependencies)).result; } finally { testing = false; }
}

/**
 * One of a worker's named checks (098-check-evidence), in the same isolated runner as a project command: `{ exitCode, timedOut, cut,
 * output, durationMs }`. Its limits are the worker's own for that check, never past 30 minutes and 256 KiB. More output than it keeps does
 * not stop it, so a check that ran to its end always has its exit code, and `output` is the end of what it wrote. `proof`, when given, is
 * the runner the worker verified, and any other runs nothing.
 */
export async function runProjectCheck(request, { timeoutMs = CHECK_WALL_MS, outputBytes = CHECK_OUTPUT_BYTES } = {}, { engine = localEngine } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MOST_CHECK_WALL_MS) throw beforeRun(Error('A check runs for at least 1 second and at most 30 minutes.'));
  if (!Number.isSafeInteger(outputBytes) || outputBytes < 1024 || outputBytes > MOST_CHECK_OUTPUT_BYTES) throw beforeRun(Error('A check keeps from 1 KiB to 256 KiB of its output.'));
  if (testing) throw beforeRun(Error('A project test is already running in this worker job.'));
  testing = true;
  try {
    const { exitCode, timedOut, cut, output, durationMs } = (await execute(request, { engine, timeoutMs, outputBytes, check: true })).result;
    return { exitCode, timedOut, cut, output, durationMs };
  } finally { testing = false; }
}

/** Enable-time only: exercise the same bootstrap, cwd, argv, snapshot and cleanup as a real test without any user's project. */
export async function verifyProjectRunner(image, dependencies) {
  const workspace = realpathSync(mkdtempSync('/tmp/hobkin-runner-proof-')), nonce = randomUUID(), cwd = 'fixture';
  try {
    mkdirSync(join(workspace, cwd), { mode: 0o700 });
    const source = join(workspace, cwd, 'nonce'); writeFileSync(source, nonce + '\n', { mode: 0o600 });
    writeFileSync(join(workspace, cwd, 'check'), '#!/bin/sh\nset -eu\nread -r n < nonce\ntest "$n" = "$1"\nprintf changed > nonce\nprintf %s "$n"\n', { mode: 0o700 });
    const argv = ['./check', nonce];
    const { result, proof } = await execute({ workspace, image, argv, cwd }, dependencies);
    if (result.exitCode !== 0 || result.stdout !== nonce || result.stderr || readFileSync(source, 'utf8') !== nonce + '\n') throw Error('The isolated project runner failed its enable-time check.');
    return proof;
  } finally { rmSync(workspace, { force: true, recursive: true }); }
}
