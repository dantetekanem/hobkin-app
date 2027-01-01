import { randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { MOST_IN_HOME, MOST_NAME, MOST_NOTE, MOST_PER_OWNER, SHOWN_AFTER_END_MS, sameOwner } from './agent-schedules.mjs';
import { redactSecrets } from './feedback/draft.mjs';
import { executeShell } from './shell.mjs';

// One invocation, not a recurring schedule. Never recover a process by PID or replay shell text on startup.
const STREAM_BYTES = 16384;
const MAX_ROWS = 100;
const NOT_FOUND = 'There is no background command of yours with that id. List your commands first.';
const START_FIELDS = ['action', 'command', 'name', 'note'];
const TARGET_ACTIONS = ['status', 'output', 'stop', 'restart'];
const time = ms => new Date(ms).toISOString();
const row = entry => ({ ...entry.info, owner: { ...entry.info.owner } });

// Keep the tail of a stream in fixed space. Even a command printing one byte at a time never moves
// the previous bytes or wakes the window. Decode only when someone actually asks for the output.
class Tail {
  bytes = Buffer.alloc(STREAM_BYTES);
  written = 0;

  append(chunk) {
    const start = Math.max(0, chunk.length - STREAM_BYTES);
    const at = (this.written + start) % STREAM_BYTES;
    const split = Math.min(chunk.length, start + STREAM_BYTES - at);
    chunk.copy(this.bytes, at, start, split);
    if (split < chunk.length) chunk.copy(this.bytes, 0, split);
    this.written += chunk.length;
  }

  read() {
    const truncated = this.written > STREAM_BYTES;
    const at = this.written % STREAM_BYTES;
    const bytes = truncated ? Buffer.concat([this.bytes.subarray(at), this.bytes.subarray(0, at)]) : this.bytes.subarray(0, this.written);
    // Drop a split first character. A malformed byte can expand to a three-byte replacement character.
    const clean = redactSecrets(stripVTControlCharacters(bytes.toString('utf8').replace(/^�+/, '')));
    const bounded = Buffer.from(clean);
    return { text: bounded.subarray(-STREAM_BYTES).toString('utf8').replace(/^�+/, ''), truncated: truncated || bounded.length > STREAM_BYTES };
  }
}

function output(entry) {
  const stdout = entry.stdout.read(), stderr = entry.stderr.read();
  return { id: entry.info.id, stdout: stdout.text, stderr: stderr.text, truncated: stdout.truncated || stderr.truncated };
}

function validate(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw Error('Give a background command action.');
  const { action, command, name, note, id } = params;
  if (action === 'start') {
    if (Object.keys(params).some(key => !START_FIELDS.includes(key))) throw Error('Start takes only command, name and note.');
    if (typeof command !== 'string' || !command.trim() || command.includes('\0') || Buffer.byteLength(command) > 65536) {
      throw Error('Give a shell command of at most 64 KB.');
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > MOST_NAME || /[\x00-\x1f\x7f]/.test(name))) {
      throw Error(`Give a short name of at most ${MOST_NAME} characters.`);
    }
    if (note !== undefined && (typeof note !== 'string' || !note.trim() || note.length > MOST_NOTE)) throw Error(`Give a wake note of 1 to ${MOST_NOTE} characters.`);
    return;
  }
  if (action === 'list' && Object.keys(params).length === 1) return;
  if (TARGET_ACTIONS.includes(action) && typeof id === 'string' && /^[0-9a-f]{16}$/.test(id) && Object.keys(params).length === 2) return;
  throw Error('Use start, list, or status, output, stop or restart with a command id.');
}

export class BackgroundCommands {
  // The map holds the visible recent history. Running includes children still being reaped after a reset.
  entries = new Map();
  running = new Set();
  closed = false;

  constructor({ now = Date.now, env = process.env, shell = executeShell, onChange = () => {} } = {}) {
    Object.assign(this, { now, env, shell, onChange });
  }

  prune(limit = MAX_ROWS) {
    const cutoff = this.now() - SHOWN_AFTER_END_MS;
    for (const [id, entry] of this.entries) {
      if (entry.finished !== undefined && (entry.finished <= cutoff || this.entries.size > limit)) {
        this.entries.delete(id);
        this.snapshot = null;
      }
    }
  }

  // Output is read separately, so only lifecycle changes and the next expiry invalidate the shared projection.
  view() {
    if (this.snapshot && this.now() < this.snapshot.expires) return this.snapshot.rows;
    this.prune();
    let expires = Infinity;
    const rows = Array.from(this.entries.values(), entry => {
      if (entry.finished !== undefined) expires = Math.min(expires, entry.finished + SHOWN_AFTER_END_MS);
      const item = row(entry);
      Object.freeze(item.owner);
      return Object.freeze(item);
    });
    this.snapshot = { rows: Object.freeze(rows), expires };
    return this.snapshot.rows;
  }

  // All three harnesses arrive with an owner and folder supplied by the host, never by the agent.
  manage(owner, cwd, params) {
    if (this.closed) throw Error('Hobkin is closing.');
    validate(params);
    const { action, id } = params;
    if (action === 'list') return { commands: this.view().filter(item => sameOwner(item.owner, owner)) };
    if (action === 'start') return this.start(owner, cwd, params);
    this.prune();
    const entry = this.entries.get(id);
    if (!entry || !sameOwner(entry.info.owner, owner)) throw Error(NOT_FOUND);
    if (action === 'restart') {
      if (entry.finished === undefined) throw Error('Run it again only after it has ended.');
      if (entry.cwd !== cwd) throw Error('This conversation changed folders. Start a new command in the current folder.');
      return this.start(owner, cwd, entry.request);
    }
    if (action === 'stop') this.stop(entry, false);
    return { command: row(entry), ...(action === 'output' ? output(entry) : {}) };
  }

  // The window can inspect or stop a known id, never start a command or substitute an owner.
  window(action, id) {
    this.prune();
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, reason: 'That background command is no longer available.' };
    if (action === 'output') return { ok: true, ...output(entry) };
    try {
      this.stop(entry, true);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }

  start(owner, cwd, request) {
    if (!isAbsolute(cwd ?? '')) throw Error('No working folder for this command.');
    if (this.running.size >= MOST_IN_HOME) throw Error(`Hobkin can run at most ${MOST_IN_HOME} background commands at once.`);
    if (Array.from(this.running).filter(entry => sameOwner(entry.info.owner, owner)).length >= MOST_PER_OWNER) {
      throw Error(`You can run at most ${MOST_PER_OWNER} background commands at once.`);
    }
    this.prune(MAX_ROWS - 1);
    let id;
    do id = randomBytes(8).toString('hex'); while (this.entries.has(id));
    const name = redactSecrets(request.name?.trim() ?? 'Background command').slice(0, MOST_NAME);
    const info = { id, owner: { ...owner }, name, state: 'running', startedAt: time(this.now()) };
    const entry = { info, cwd, request: { ...request }, controller: new AbortController(), stdout: new Tail(), stderr: new Tail() };
    this.running.add(entry);
    this.entries.set(id, entry);
    this.snapshot = null;
    entry.done = this.run(entry);
    this.onChange();
    return { command: row(entry) };
  }

  async run(entry) {
    const { info, controller, request, cwd } = entry;
    const env = Object.fromEntries(Object.entries(this.env).filter(([key]) => !key.startsWith('HOBKIN_')));
    let result;
    try {
      result = await this.shell({ command: request.command, cwd, signal: controller.signal, env }, {
        onChunk: (channel, bytes) => entry[channel].append(bytes),
      });
    } catch (error) {
      result = { error: String(error?.message ?? error) };
    }
    this.running.delete(entry);
    entry.finished = this.now();
    const stopped = info.state === 'stopping';
    info.state = stopped ? 'stopped' : result.code === 0 && !result.error ? 'succeeded' : 'failed';
    info.endedAt = time(entry.finished);
    if (Number.isInteger(result.code)) info.exitCode = result.code;
    if (result.signal) info.signal = result.signal;
    if (!stopped && result.error) info.error = redactSecrets(result.error).slice(0, 200);
    if (this.closed || this.entries.get(info.id) !== entry) return;
    this.snapshot = null;
    const notify = request.note && (!stopped || entry.byUser);
    this.onChange(row(entry), notify ? redactSecrets(request.note) : undefined);
  }

  stop(entry, byUser) {
    if (entry.finished !== undefined) throw Error('That background command has ended.');
    if (entry.info.state === 'stopping') return;
    this.snapshot = null;
    entry.info.state = 'stopping';
    entry.byUser = byUser;
    entry.controller.abort();
    if (this.entries.has(entry.info.id)) this.onChange();
  }

  endOwner(owner) {
    const before = this.entries.size;
    for (const [id, entry] of this.entries) {
      if (!sameOwner(entry.info.owner, owner)) continue;
      this.entries.delete(id);
      this.snapshot = null;
      if (entry.finished === undefined) this.stop(entry, false);
    }
    if (before !== this.entries.size) this.onChange();
  }

  hasRunOwner() {
    for (const { info } of this.running) if (info.owner.kind === 'run') return true;
    return false;
  }

  // Check each distinct non-main owner once, sharing the scheduler's already-read run index.
  reap(alive) {
    if (!this.running.size) return;
    const seen = new Set();
    for (const { info } of this.running) {
      const { owner } = info;
      const key = `${owner.kind}:${owner.id}`;
      if (owner.kind === 'main' || seen.has(key) || !this.entries.has(info.id)) continue;
      seen.add(key);
      if (!alive(owner)) this.endOwner(owner);
    }
  }

  waitsFor(owner) {
    for (const entry of this.running) {
      if (entry.request.note && this.entries.has(entry.info.id) && (!entry.controller.signal.aborted || entry.byUser) && sameOwner(entry.info.owner, owner)) return true;
    }
    return false;
  }

  async idle() {
    await Promise.all(Array.from(this.running, entry => entry.done));
  }

  async close() {
    this.closed = true;
    this.entries.clear();
    this.snapshot = null;
    for (const entry of this.running) this.stop(entry, false);
    // As for scheduled shells, a child that left its group must never hold app shutdown open.
    let deadline;
    const limit = new Promise(resolve => { deadline = setTimeout(resolve, 5000); deadline.unref?.(); });
    try { await Promise.race([this.idle(), limit]); } finally { clearTimeout(deadline); }
  }
}
