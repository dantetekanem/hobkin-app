import { spawn as spawnProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { refreshMachines } from './coordinator.mjs';
import { storedJobs } from './jobs.mjs';
import { readMachines } from './machines.mjs';
import { HOLDS_SLOT } from './protocol.mjs';
import { checkLinkSpec } from './link.mjs';

/**
 * Updating a paired machine's worker (085-compute-pool) to the hobkin this Mac runs, over the same SSH it is reached by. The
 * package is copied beside the copy the worker runs, installs its own packages there with its own Bun, and only then does
 * the launcher at ~/.local/bin/hobkin-worker switch to it, so a failed update leaves the worker as it was. The worker's home,
 * with its pairing and jobs, is not touched. Then this Mac asks the machine again what it can do.
 */

/** This Mac's hobkin package: what a worker runs. */
const PACKAGE = fileURLToPath(new URL('../../..', import.meta.url));
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-T'];
// Copying and installing takes a while on a slow link.
const WAIT_MS = 10 * 60 * 1000;
// The remote script's own way of saying it has no Bun.
const NO_BUN = 3;
// The worker launcher in the machine user's home, written with ~ or as the home's whole path.
const STANDARD_OP = /^(?:~|\/home\/[^/\s]+|\/Users\/[^/\s]+)\/\.local\/bin\/hobkin-worker op$/;

/** The script the machine runs, as one line for its login shell, with the package on its standard input. */
function remoteScript(id) {
  return [
    'set -e',
    'test -x "$HOME/.local/bin/bun" || { echo no-bun >&2; exit 3; }',
    `d="$HOME/.local/lib/hobkin-worker/${id}"`,
    'rm -rf "$d.tmp"',
    'mkdir -p "$d.tmp/hobkin"',
    'tar -x -C "$d.tmp/hobkin"',
    'cd "$d.tmp/hobkin"',
    '"$HOME/.local/bin/bun" install --frozen-lockfile --production >/dev/null',
    'cd /',
    'rm -rf "$d"',
    'mv "$d.tmp" "$d"',
    'w="$HOME/.local/bin/hobkin-worker"',
    `printf '%s\\n' '#!/bin/sh' 'export PATH="$HOME/.local/bin:$PATH"' "exec \\"\\$HOME/.local/bin/bun\\" \\"$d/hobkin/src/cli/pool/worker-main.mjs\\" \\"\\$@\\"" > "$w.new"`,
    'chmod 700 "$w.new"',
    // The new launcher answers before it replaces the one that works.
    '"$w.new" show >/dev/null',
    'mv "$w.new" "$w"',
  ].join('; ');
}

/** Runs tar into ssh, the package going from one to the other, and resolves the ssh exit code and what it said. */
function send(spawn, destination, id) {
  return new Promise(resolve => {
    const errors = [];
    let ended = false;
    const finish = (code, error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      resolve({ code, stderr: Buffer.concat(errors).toString('utf8'), error });
    };
    let tar;
    let ssh;
    const timer = setTimeout(() => { ssh?.kill('SIGKILL'); tar?.kill('SIGKILL'); finish(null, Error('no answer in time')); }, WAIT_MS);
    try {
      tar = spawn('tar', ['-C', PACKAGE, '-cf', '-', '--exclude', './node_modules', '--exclude', './test', '.'], { stdio: ['ignore', 'pipe', 'pipe'] });
      ssh = spawn('ssh', [...SSH_OPTIONS, '--', destination, remoteScript(id)], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      finish(null, error);
      return;
    }
    ssh.stderr.on('data', chunk => { if (errors.length < 64) errors.push(chunk); });
    ssh.stdin.on('error', () => {});
    ssh.on('error', error => finish(null, error));
    ssh.on('close', code => finish(code, null));
    tar.on('error', error => finish(null, error));
    tar.stdout.pipe(ssh.stdin);
  });
}

/** Updates the worker of the paired machine `name` to this Mac's hobkin, and asks it again what it can do. */
export async function updateWorker(root, name, { spawn = spawnProcess, refresh = names => refreshMachines(root, { names }) } = {}) {
  const machine = readMachines(root)[name];
  if (!machine) throw Error(`No machine named ${name} is paired with this hobkin.`);
  if (machine.link?.kind !== 'ssh') throw Error(`${name} is not reached over SSH, so its worker is updated where it runs.`);
  const { destination, remoteCommand } = checkLinkSpec(machine.link);
  if (!STANDARD_OP.test(remoteCommand ?? '')) throw Error(`${name}'s worker is not the one at ~/.local/bin/hobkin-worker, so it is updated where it runs.`);
  if (storedJobs(root).some(job => job.machine === name && HOLDS_SLOT.includes(job.state))) throw Error(`${name} has a job running. Update it once that job ends.`);
  // A folder of its own for each update, beside the copy the worker runs until the switch.
  const id = createHash('sha256').update(`${PACKAGE}:${Date.now()}`).digest('hex').slice(0, 12);
  const { code, stderr, error } = await send(spawn, destination, id);
  if (code === NO_BUN || /no-bun/.test(stderr)) throw Error(`${destination} has no Bun at ~/.local/bin/bun, so its worker cannot be updated from here.`);
  if (error || code !== 0) throw Error(`Could not update the worker on ${destination}${code === 255 ? ': SSH could not reach it' : ''}.`);
  await refresh([name]);
  return { name };
}
