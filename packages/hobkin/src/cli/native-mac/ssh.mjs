import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validAddress } from './registry.mjs';

const MAX_REPLY = 96 * 1024 * 1024;
const IDENTITY = `{
const { createHash } = require('node:crypto');
const { accessSync, constants } = require('node:fs');
const { hostname, homedir } = require('node:os');
if (process.platform !== 'darwin' || !process.getuid()) process.exit(77);
accessSync(homedir()+'/.local/bin/agy',constants.X_OK);
console.log(createHash('sha256').update(JSON.stringify([hostname(),process.arch,process.getuid(),homedir()])).digest('hex'));
}`;

// No aliases, agent forwarding, host-key enrollment, tunnels, local commands or shell interpolation of user values.
export function sshArguments(destination, program) {
  if (!validAddress(destination)) throw Error('Invalid Mac address.');
  const command = `umask 077; exec /usr/bin/env -i HOME="$HOME" USER="$USER" LOGNAME="$LOGNAME" SHELL=/bin/zsh TMPDIR="$TMPDIR" PATH="$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin" "$HOME/.local/bin/bun" -e '${program.replaceAll("'", "'\\''")}'`;
  return ['-F', '/dev/null', '-T', ...['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no', 'ClearAllForwardings=yes',
    'ConnectTimeout=9', 'ConnectionAttempts=1', 'ServerAliveInterval=15', 'ServerAliveCountMax=2'].flatMap(s => ['-o', s]), destination, command];
}
function connect(destination, program) {
  return spawn('/usr/bin/ssh', sshArguments(destination, program), { stdio: ['pipe', 'pipe', 'ignore'] });
}
export async function probeMac(destination) {
  return exchange(connect(destination, IDENTITY), null);
}

// The only second frame on stdin is a cancellation for this invocation. EOF also aborts the remote child.
export function exchange(child, peer, request, signal) {
  return new Promise((resolve, reject) => {
    let greeted = false, sent = false, done = false, bytes = 0;
    const chunks = [];
    const fail = (message = 'The Mac connection ended. The outcome is unconfirmed; nothing was retried.') => {
      if (done) return;
      done = true;
      cleanup();
      child.kill('SIGKILL');
      reject(Error(message));
    };
    let timer = setTimeout(fail, 20_000);
    const cancel = () => {
      if (done) return;
      if (!sent) return fail('The Mac assignment stopped before transfer.');
      clearTimeout(timer); timer = setTimeout(fail, 12_000);
      child.stdin.write('cancel\n');
    };
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      child.stdin.destroy();
    }
    child.stdin.on('error', () => fail());
    child.on('error', () => fail());
    child.stdout.on('error', () => fail());
    child.stdout.on('data', chunk => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > MAX_REPLY) return fail('Mac reply exceeds the transfer limit.');
      chunks.push(chunk);
      if (greeted) return;
      if (bytes > 65) return fail('Invalid Mac identity.');
      if (bytes < 65) return;
      const identity = Buffer.concat(chunks).toString('utf8');
      if (!/^[a-f0-9]{64}\n$/.test(identity) || (peer && identity.trim() !== peer)) return fail('The Mac identity changed. No project sent.');
      greeted = identity.trim(); bytes = 0; chunks.length = 0;
      if (!peer) return;
      clearTimeout(timer); timer = setTimeout(cancel, 22 * 60_000);
      // The runtime may provide an async admission fence. Start the write on its serialized line.
      function send(body) {
        if (done || sent || signal?.aborted) throw Error('Mac transfer no longer active.');
        const line = JSON.stringify(body);
        if (Buffer.byteLength(line) > 192 * 1024 * 1024) throw Error('Oversize Mac request.');
        sent = true;
        child.stdin.write(line + '\n');
      }
      Promise.resolve().then(() => request(send)).then(value => {
        if (!sent) send(value);
      }).catch(() => fail('The Mac launch changed or exceeded the source limit. No retry.'));
    });
    child.once('close', code => {
      if (done) return;
      if (code !== 0 || !greeted || (peer && !sent)) return fail();
      try {
        const result = peer ? JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) : greeted;
        done = true; cleanup(); resolve(result);
      } catch { fail(); }
    });
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}

export async function workerProgram() {
  // Bundle the installed worker with its matching protocol, never code from the selected project.
  const entry = fileURLToPath(new URL('./worker.mjs', import.meta.url));
  const build = await Bun.build({ entrypoints: [entry], target: 'bun', minify: true, write: false, throw: false });
  if (!build.success || build.outputs.length !== 1) throw Error('Could not prepare the native Mac worker.');
  const code = await build.outputs[0].text();
  if (Buffer.byteLength(code) > 100_000) throw Error('The Mac worker program is too large.');
  return `${IDENTITY}\n${code}`;
}
export async function sendMac(mac, request, signal) {
  const program = await workerProgram();
  signal.throwIfAborted();
  return exchange(connect(mac.destination, program), mac.peer, request, signal);
}
