import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { atomicJson, setTelemetryUpload, telemetryUploadEnabled } from '../config.mjs';
import { eventsFolder } from '../events.mjs';
import { deliverFeedback } from '../feedback/outbox.mjs';
import { attemptEnroll, enrollment, readCredentials } from '../remote/credentials.mjs';
import { talksToServer } from '../remote/real-home.mjs';
import { createTransport, TELEMETRY_PATH } from '../remote/transport.mjs';
import { HOBKIN_VERSION } from '../version.mjs';
import { TRANSPORT_TYPES, transportEvent, transportId } from './events.mjs';

export const UPLOAD_USAGE = 'Usage: hobkin telemetry [--days n] | hobkin telemetry upload [on | off | status]';
const LOOK_MS = 60000;
const MAX_EVENTS = 100;
const MAX_BYTES = 262144;
const READ_BYTES = 1048576;
// An hour inside the server's seven days, so a batch cannot age out while it waits for another try.
const OLDEST_MS = 7 * 86400000 - 3600000;
const AHEAD_MS = 300000;
const FIRST_RETRY_MS = 60000;
const LONGEST_RETRY_MS = 3600000;
const ENROLL_CLIENT_ERROR_BACKOFF_MS = 24 * 3600000;
const MONTH_FILE = /^\d{4}-\d{2}\.jsonl$/;

const stateFile = root => join(root, 'telemetry', 'state.json');
const iso = ms => new Date(ms).toISOString();
const monthOf = ms => `${iso(ms).slice(0, 7)}.jsonl`;
const uploading = root => telemetryUploadEnabled(root) && enrollment(root).enrolled;

function retryDelayMs(attempts, retryAfterMs, random = Math.random) {
  const base = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** (attempts - 1));
  const jittered = Math.round(base * (0.5 + random() * 0.5));
  return Math.max(retryAfterMs ?? 0, jittered);
}

const activeSenders = new Map();

function rootKey(root) {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

function trackSender(root, sender) {
  const key = rootKey(root);
  let set = activeSenders.get(key);
  if (!set) {
    set = new Set();
    activeSenders.set(key, set);
  }
  set.add(sender);
  return () => {
    set.delete(sender);
    if (set.size === 0) activeSenders.delete(key);
  };
}

/** Cancels any active RemoteSender telemetry pass for this data root synchronously. */
export function cancelRemoteUploads(root) {
  const set = activeSenders.get(rootKey(root));
  if (!set) return;
  for (const sender of [...set]) sender.cancel();
}

function readState(root) {
  try {
    const state = JSON.parse(readFileSync(stateFile(root), 'utf8'));
    return state?.version === 1 ? state : { version: 1 };
  } catch {
    return { version: 1 };
  }
}

const writeState = (root, state) => atomicJson(stateFile(root), state);

function monthFiles(root) {
  const folder = eventsFolder(root);
  return lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(folder).filter(name => MONTH_FILE.test(name)).sort() : [];
}

function readFrom(file, start) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch {
    return Buffer.alloc(0);
  }
  try {
    const buffer = Buffer.alloc(Math.max(0, Math.min(READ_BYTES, fstatSync(fd).size - start)));
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, start));
  } finally {
    closeSync(fd);
  }
}

/** The end of the local event stream as it is now, which is where upload begins, so nothing recorded before ever goes. */
function streamEnd(root, now) {
  const file = monthFiles(root).at(-1) ?? monthOf(now);
  const size = lstatSync(join(eventsFolder(root), file), { throwIfNoEntry: false })?.size ?? 0;
  return { file, offset: size };
}

/** Every complete line the stream gained after the cursor, with where it ends. A line still being written waits. */
function* linesAfter(root, cursor) {
  for (const file of monthFiles(root).filter(name => name >= cursor.file)) {
    const from = file === cursor.file ? cursor.offset : 0;
    const bytes = readFrom(join(eventsFolder(root), file), from);
    let start = 0;
    for (let newline = bytes.indexOf(10); newline !== -1; newline = bytes.indexOf(10, start)) {
      yield {
        file,
        start: from + start,
        end: from + newline + 1,
        text: bytes.subarray(start, newline).toString('utf8'),
      };
      start = newline + 1;
    }
  }
}

function transportOf(line, saltKey, now) {
  let local;
  try {
    local = JSON.parse(line.text);
  } catch {
    return null;
  }

  const idFor = (namespace, value) => transportId(saltKey, namespace, value);
  const event = transportEvent(local, { eventId: idFor('event', `${line.file}:${line.start}`), idFor });
  const at = event ? Date.parse(event.occurred_at) : NaN;
  const takenByTheServer = at >= now - OLDEST_MS && at <= now + AHEAD_MS;
  return takenByTheServer ? event : null;
}

/**
 * The next batch from what the stream gained: at most 100 events and 256 KiB, each a new transport event. The cursor
 * moves past lines the catalog has no event for, and past this batch's lines only once the server takes them.
 */
function nextBatch(root, state, now) {
  const id = randomUUID();
  const saltKey = Buffer.from(state.salt, 'hex');
  const prefix = `{"schema_version":1,"batch_id":${JSON.stringify(id)},"app_version":${JSON.stringify(HOBKIN_VERSION)},"events":[`;
  const suffix = ']}';
  let bodyBytes = Buffer.byteLength(prefix) + Buffer.byteLength(suffix);
  const serialized = [];
  const seenIds = new Set();
  let cursor = state.cursor;

  for (const line of linesAfter(root, state.cursor)) {
    const event = transportOf(line, saltKey, now);
    if (event) {
      const json = JSON.stringify(event);
      const addedBytes = Buffer.byteLength(json) + (serialized.length ? 1 : 0);
      if (serialized.length === MAX_EVENTS || bodyBytes + addedBytes > MAX_BYTES) break;
      if (!seenIds.has(event.event_id)) {
        seenIds.add(event.event_id);
        serialized.push(json);
        bodyBytes += addedBytes;
      }
    }
    cursor = { file: line.file, offset: line.end };
  }

  const batch = serialized.length ? {
    id,
    body: `${prefix}${serialized.join(',')}${suffix}`,
    events: serialized.length,
    cursor,
    createdAt: iso(now),
    attempts: 0,
    nextAttemptAt: null,
  } : null;
  return { batch, cursor };
}

/** Off: Hobkin forgets where it was, what waited, and any enrollment backoff, so nothing from then ever goes. */
function forget(root) {
  if (!existsSync(stateFile(root))) return;
  const { toldAt, cursor, batch, salt, enrollRetry } = readState(root);
  if (cursor || batch || salt || enrollRetry) writeState(root, { version: 1, ...(toldAt ? { toldAt } : {}) });
}

/** Enabled but without credentials yet: forget any upload cursor/batch/salt while keeping enrollment backoff. */
function forgetUploadProgress(root) {
  if (!existsSync(stateFile(root))) return;
  const { toldAt, cursor, batch, salt, enrollRetry } = readState(root);
  if (cursor || batch || salt) {
    writeState(root, { version: 1, ...(toldAt ? { toldAt } : {}), ...(enrollRetry ? { enrollRetry } : {}) });
  }
}

function begin(root, state, now) {
  const { enrollRetry: _, ...rest } = state;
  writeState(root, {
    ...rest,
    salt: state.salt ?? randomBytes(32).toString('hex'),
    cursor: streamEnd(root, now),
  });
}

function settle(root, batch, answer, now, random = Math.random) {
  if (answer.aborted) return { sent: 0 };
  const latest = readState(root);
  // Turned off meanwhile: what waited is gone, and stays gone.
  if (latest.batch?.id !== batch.id) return { sent: 0 };

  if (answer.ok) {
    const { enrollRetry: _, ...rest } = latest;
    writeState(root, { ...rest, cursor: batch.cursor, batch: null, lastSentAt: iso(now), lastError: null });
    return { sent: batch.events };
  }

  const lastError = { status: answer.status, code: answer.code, at: iso(now) };
  const worthAnotherTry = answer.retryable && now - Date.parse(batch.createdAt) < OLDEST_MS;
  if (worthAnotherTry) {
    const attempts = batch.attempts + 1;
    const nextAttemptAt = iso(now + retryDelayMs(attempts, answer.retryAfterMs, random));
    writeState(root, { ...latest, batch: { ...batch, attempts, nextAttemptAt }, lastError });
  } else {
    // A refused batch never becomes acceptable as the same bytes, so its events are dropped and the stream moves on.
    writeState(root, { ...latest, cursor: batch.cursor, batch: null, lastError });
  }
  return { sent: 0 };
}

/**
 * One pass of usage upload. The batch still waiting goes again with its exact bytes and batch id, or the next one is
 * made from what the local stream gained and saved before it goes. Raw lines, the rollup and local ids never leave.
 */
export async function sendTelemetry(root, options = {}) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const shouldContinue = () => !options.signal?.aborted
    && (options.shouldContinue ? options.shouldContinue() !== false : true)
    && telemetryUploadEnabled(root);

  let enabled = telemetryUploadEnabled(root);
  const canTalk = talksToServer(root, options);
  if (!enabled) {
    forget(root);
    return { sent: 0 };
  }

  let credentials = null;
  try {
    credentials = readCredentials(root);
  } catch {
    credentials = null;
  }

  // A machine with no key yet gets its own from the server first, with persisted exponential backoff on failure.
  if (!credentials && canTalk && shouldContinue()) {
    const before = readState(root);
    const existingRetry = before.enrollRetry;
    const retryDue = !existingRetry?.nextAttemptAt || Date.parse(existingRetry.nextAttemptAt) <= now();
    if (retryDue) {
      const enrolled = await attemptEnroll(root, { ...options, now, shouldContinue }).catch(() => ({
        ok: false,
        enrolled: false,
        status: 0,
        retryable: true,
        retryAfterMs: null,
      }));
      if (enrolled.ok && enrolled.enrolled) {
        const after = readState(root);
        if (after.enrollRetry) {
          const { enrollRetry: _, ...rest } = after;
          writeState(root, rest);
        }
      } else if (!enrolled.skipped && !enrolled.aborted && telemetryUploadEnabled(root)) {
        const after = readState(root);
        const attempts = (after.enrollRetry?.attempts ?? 0) + 1;
        const isClientError = enrolled.status >= 400 && enrolled.status < 500 && enrolled.status !== 429;
        const delay = isClientError
          ? Math.max(enrolled.retryAfterMs ?? 0, ENROLL_CLIENT_ERROR_BACKOFF_MS)
          : retryDelayMs(attempts, enrolled.retryAfterMs, random);
        writeState(root, {
          ...after,
          enrollRetry: {
            attempts,
            nextAttemptAt: iso(now() + delay),
            status: enrolled.status,
          },
        });
      }
      enabled = telemetryUploadEnabled(root);
      if (enabled) {
        try {
          credentials = readCredentials(root);
        } catch {
          credentials = null;
        }
      }
    }
  }

  if (!enabled) {
    forget(root);
    return { sent: 0 };
  }
  if (!credentials) {
    forgetUploadProgress(root);
    return { sent: 0 };
  }
  const state = readState(root);
  if (!state.cursor || !state.salt) {
    begin(root, state, now());
    return { sent: 0 };
  }

  let { batch } = state;
  if (!batch) {
    const next = nextBatch(root, state, now());
    batch = next.batch;
    if (batch) writeState(root, { ...state, batch });
    else if (next.cursor !== state.cursor) writeState(root, { ...state, cursor: next.cursor });
  }
  const notDueYet = batch?.nextAttemptAt && Date.parse(batch.nextAttemptAt) > now();
  if (!batch || notDueYet) return { sent: 0 };

  if (!canTalk || !shouldContinue()) return { sent: 0 };
  const transport = createTransport({
    ...options,
    credentials,
    attempts: 1,
    signal: options.signal,
    shouldContinue,
  });
  const answer = await transport.request({
    method: 'POST',
    path: TELEMETRY_PATH,
    body: Buffer.from(batch.body, 'utf8'),
    idempotencyKey: batch.id,
  });
  return settle(root, batch, answer, now(), random);
}

function statusLine(on, enrolled, sendsTo) {
  if (!on) return 'Upload is off by default. Hobkin saves telemetry locally for you. Run hobkin telemetry to see your summary.';
  if (!enrolled) return "Upload is on. This machine gets its own key from Hobkin's server on its next send; until then nothing is sent.";
  return `Hobkin sends usage events to ${sendsTo}: which parts were used and how runs, questions and decisions ended, with fresh random ids, never what you type, your reports, your names or your paths. hobkin telemetry upload off stops it.`;
}

/** What goes, where, and how to stop it, for a person and for an agent. It holds no credential. */
export function uploadStatus(root) {
  const on = telemetryUploadEnabled(root);
  const { enrolled, sendsTo, problem } = enrollment(root);
  const { batch, lastSentAt = null, lastError = null } = readState(root);
  return {
    upload: on ? 'on' : 'off',
    enrolled,
    ...(sendsTo ? { sendsTo } : {}),
    ...(problem ? { problem } : {}),
    events: TRANSPORT_TYPES,
    waiting: batch ? {
      events: batch.events,
      attempts: batch.attempts,
      nextAttemptAt: batch.nextAttemptAt,
    } : null,
    lastSentAt,
    lastError,
    message: statusLine(on, enrolled, sendsTo),
  };
}

const SETTING_SAID = {
  on: "Upload is on. Usage events go to Hobkin's server from now on, once this machine is enrolled. hobkin telemetry upload status says what goes.",
  off: 'Upload is off. Hobkin dropped pending uploads, not your local telemetry. Run hobkin telemetry to see your summary.',
};

export function runUploadCommand(root, [action = 'status', ...extra] = []) {
  if (extra.length) throw Error(UPLOAD_USAGE);
  if (action === 'status') return uploadStatus(root);
  if (action !== 'on' && action !== 'off') throw Error(UPLOAD_USAGE);
  // An enrolled home might still have a legacy cursor or batch before its first disabled pass.
  if (action === 'on' && !telemetryUploadEnabled(root)) forget(root);
  setTelemetryUpload(root, action === 'on');
  if (action === 'off') {
    forget(root);
    cancelRemoteUploads(root);
  }
  return { upload: action, message: SETTING_SAID[action] };
}

/** Said once in Chat, the first time a data folder uploads: what goes, to where, and how to stop it. */
export function uploadNotice(root, now) {
  try {
    const { enrolled, sendsTo } = enrollment(root);
    const state = readState(root);
    if (!telemetryUploadEnabled(root) || !enrolled || state.toldAt) return null;
    const at = iso(now);
    writeState(root, { ...state, toldAt: at });
    const content = `Hobkin now sends usage events to ${sendsTo}: which parts were used and how runs ended, never what you type, your reports or your paths. hobkin telemetry upload off stops it, and status says what goes.`;
    return { id: `notice:telemetry-upload:${at}`, role: 'notice', content, tone: 'useful', at };
  } catch {
    return null;
  }
}

/**
 * Everything bound for Hobkin's server leaves from here: usage events, and feedback the user said yes to. A tick never
 * waits for the server. One pass runs at a time, at most once a minute, and what fails waits for a later pass.
 */
export class RemoteSender {
  nextLookAt = -Infinity;
  busy = null;
  controller = null;

  constructor({ root, fetch, now = Date.now, sleep, random }) {
    this.root = root;
    this.now = now;
    this.options = { fetch, now, sleep, ...(random ? { random } : {}) };
    try {
      const state = readState(root);
      if (uploading(root) && !state.cursor) begin(root, state, now());
    } catch {
      // Upload begins on the first pass instead.
    }
  }

  /** Aborts any in-flight telemetry upload or enrollment synchronously. */
  cancel() {
    const current = this.controller;
    this.controller = null;
    current?.abort();
  }

  tick() {
    if (this.busy || this.now() < this.nextLookAt) return;
    this.nextLookAt = this.now() + LOOK_MS;
    void this.pass();
  }

  /** A pass asked for while one runs gets that one, so two never send the same batch at once. */
  pass() {
    if (this.busy) return this.busy;
    const controller = new AbortController();
    this.controller = controller;
    const untrack = trackSender(this.root, this);
    const telemetryOptions = { ...this.options, signal: controller.signal };
    this.busy = Promise.allSettled([
      sendTelemetry(this.root, telemetryOptions),
      deliverFeedback(this.root, this.options),
    ]).finally(() => {
      untrack();
      if (this.controller === controller) this.controller = null;
      this.busy = null;
    });
    return this.busy;
  }
}
