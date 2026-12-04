import { spawn as spawnProcess } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOST_REPLY_BYTES, encodeRequest, parseReply } from './protocol.mjs';

/**
 * How the coordinator reaches a worker (085-compute-pool): one short process a request, which reads the request on stdin and
 * prints the worker's one reply line. Over SSH it is `ssh <destination> hobkin worker op`, so no listener is opened
 * anywhere, the user's own keys authenticate it, and a host key the Mac does not already know is refused. The local link
 * runs the same op as a process on this Mac with `--home <worker home>`: the tests use it, and so can a worker the user tries
 * on the Mac itself. Everything but SSH is the same over both.
 */

const WORKER_MAIN = fileURLToPath(new URL('./worker-main.mjs', import.meta.url));
// SSH's own failure, as opposed to the remote command's.
const SSH_FAILED = 255;
const MOST_ERROR_BYTES = 64 * 1024;
// An accept carries the source, and a cancel waits for the agent to stop.
const WAIT_MS = { accept: 180000, 'accept-profile': 180000, cancel: 60000, 'cancel-profile': 60000 };
const DEFAULT_WAIT_MS = 30000;
export const DEFAULT_REMOTE_COMMAND = 'hobkin worker op';
/** Where a worker set up for a hobkin home is installed on its machine, and the line that runs its op. */
export const WORKER_BIN = '~/.local/bin/hobkin-worker';
export const WORKER_OP = `${WORKER_BIN} op`;
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-T'];
// The worker's own words when it is paired and so keeps no code to replace.
const PAIRED = /paired already|already paired|is paired/i;
// The shell's words when the worker is not there.
const MISSING = /no such file|not found/i;
// A destination as ssh reads one, [user@]host, with no option, space or shell character in it.
export const DESTINATION = /^[A-Za-z0-9_][A-Za-z0-9._@:%[\]-]{0,252}$/;
const MOST_COMMAND_CHARS = 1000;

/** The link a machine is reached by, checked: `{ kind: 'ssh', destination, remoteCommand? }` or `{ kind: 'local', home }`. */
export function checkLinkSpec(spec) {
  if (spec?.kind === 'ssh') {
    if (!DESTINATION.test(spec.destination ?? '')) throw Error('--ssh takes a destination such as hobkin@proxmox-1, as ssh reads it.');
    const command = spec.remoteCommand;
    if (command !== undefined && (typeof command !== 'string' || !command.trim() || command.length > MOST_COMMAND_CHARS || /[\n\r\0]/.test(command))) {
      throw Error('--remote-command takes the one line that runs hobkin worker op on that machine.');
    }
    return { kind: 'ssh', destination: spec.destination, ...(command ? { remoteCommand: command.trim() } : {}) };
  }
  if (spec?.kind === 'local') {
    if (typeof spec.home !== 'string' || !isAbsolute(spec.home)) throw Error('--local takes the absolute path of a worker home on this Mac.');
    return { kind: 'local', home: spec.home };
  }
  throw Error('A machine is reached over SSH (--ssh <destination>) or, on this Mac, by its worker home (--local <folder>).');
}

/** Where a link goes, as a person reads it. */
export const linkWords = spec => (spec?.kind === 'local' ? `the worker home ${spec.home} on this Mac` : `${spec?.destination} over SSH`);

/** The command a request runs, as a file and its arguments, never through a shell on this Mac. */
export function commandOf(spec, { execPath = process.execPath, workerMain = WORKER_MAIN } = {}) {
  const link = checkLinkSpec(spec);
  if (link.kind === 'local') return { file: execPath, args: [workerMain, 'op', '--home', link.home] };
  return { file: 'ssh', args: [...SSH_OPTIONS, '--', link.destination, link.remoteCommand ?? DEFAULT_REMOTE_COMMAND] };
}

/** The pairing code in what `hobkin worker init` printed, after anything a login prints first. */
function codeIn(stdout) {
  const start = stdout.indexOf('{');
  if (start < 0) return null;
  try {
    const code = JSON.parse(stdout.slice(start)).pairingCode;
    return typeof code === 'string' && code ? code : null;
  } catch { return null; }
}

const lastLine = text => String(text).trim().split('\n').at(-1)?.trim().slice(0, 300) ?? '';

function why({ code, signal, error, timedOut, tooLarge, waitMs, ssh, stderr }) {
  if (error) return `It could not be started: ${error.message}`;
  if (timedOut) return `No answer within ${Math.round(waitMs / 1000)} seconds.`;
  if (tooLarge) return 'Its reply was larger than a reply may be.';
  const said = lastLine(stderr);
  if (ssh && code === SSH_FAILED) return `ssh could not reach it${said ? `: ${said}` : '.'}`;
  return `It gave no reply (${signal ? `stopped by ${signal}` : `exit ${code}`})${said ? `: ${said}` : '.'}`;
}

/**
 * A link that sends one request and resolves `{ ok: true, reply }` with the worker's reply, which may itself be a refusal,
 * or `{ ok: false, unreachable: true, message }` when no reply came: the worker could not be reached, or the answer was
 * lost on the way. A lost answer says nothing about what the worker did, so the caller treats the outcome as unknown.
 */
export function createLink({ spawn = spawnProcess, env = process.env, execPath, workerMain, waitMs } = {}) {
  return {
    /**
     * Over SSH, a fresh pairing code from the worker installed at WORKER_BIN (`init --new-code`), so a machine pairs by its
     * address alone: whoever can log in there can read the code anyway. `{ ok: true, code }`, or `{ ok: false, reason,
     * message }` with reason `no-worker`, `paired` or `unreachable`. The code is only returned, never logged.
     */
    async newCode(destination) {
      checkLinkSpec({ kind: 'ssh', destination });
      return new Promise(resolve => {
        const out = [];
        const err = [];
        let child;
        let ended = false;
        const finish = (code, error) => {
          if (ended) return;
          ended = true;
          clearTimeout(timer);
          const found = error ? null : codeIn(Buffer.concat(out).toString('utf8'));
          if (found) return resolve({ ok: true, code: found });
          const stderr = Buffer.concat(err).toString('utf8');
          const reason = error || code === SSH_FAILED || code === null ? 'unreachable' : PAIRED.test(stderr) ? 'paired' : code === 127 || MISSING.test(stderr) ? 'no-worker' : 'unreachable';
          resolve({ ok: false, reason, message: why({ code, signal: null, error, timedOut: false, tooLarge: false, waitMs: DEFAULT_WAIT_MS, ssh: true, stderr }) });
        };
        const timer = setTimeout(() => { child?.kill('SIGKILL'); finish(null, Error('no answer in time')); }, waitMs ?? DEFAULT_WAIT_MS);
        try {
          child = spawn('ssh', [...SSH_OPTIONS, '--', destination, `${WORKER_BIN} init --new-code`], { env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (error) {
          finish(null, error);
          return;
        }
        child.stdout.on('data', chunk => { if (out.length < 64) out.push(chunk); });
        child.stderr.on('data', chunk => { if (err.length < 64) err.push(chunk); });
        child.on('error', error => finish(null, error));
        child.on('close', code => finish(code, null));
        child.stdin.on('error', () => {});
        child.stdin.end();
      });
    },
    async call(machine, header, source = null) {
      const request = encodeRequest(header, source);
      const spec = checkLinkSpec(machine.link);
      const { file, args } = commandOf(spec, { execPath, workerMain });
      const wait = waitMs ?? WAIT_MS[header.op] ?? DEFAULT_WAIT_MS;
      return new Promise(resolve => {
        const out = [];
        const err = [];
        let outBytes = 0;
        let errBytes = 0;
        let ended = false;
        let timedOut = false;
        let tooLarge = false;
        let child;
        const finish = (code, signal, error) => {
          if (ended) return;
          ended = true;
          clearTimeout(timer);
          const stdout = Buffer.concat(out).toString('utf8');
          const reply = tooLarge || error ? null : parseReply(stdout);
          if (reply) resolve({ ok: true, reply });
          else {
            const stderr = Buffer.concat(err).toString('utf8');
            resolve({ ok: false, unreachable: true, message: why({ code, signal, error, timedOut, tooLarge, waitMs: wait, ssh: spec.kind === 'ssh', stderr }) });
          }
        };
        const timer = setTimeout(() => {
          timedOut = true;
          child?.kill('SIGKILL');
        }, wait);
        try {
          child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (error) {
          finish(null, null, error);
          return;
        }
        child.stdout.on('data', chunk => {
          outBytes += chunk.length;
          if (outBytes > MOST_REPLY_BYTES) {
            tooLarge = true;
            child.kill('SIGKILL');
          } else out.push(chunk);
        });
        child.stderr.on('data', chunk => {
          if (errBytes >= MOST_ERROR_BYTES) return;
          err.push(chunk);
          errBytes += chunk.length;
        });
        child.on('error', error => finish(null, null, error));
        child.on('close', (code, signal) => finish(code, signal, null));
        // The worker may answer and close before it read all it was sent, as it does when it refuses at once.
        child.stdin.on('error', () => {});
        child.stdin.end(request);
      });
    },
  };
}
