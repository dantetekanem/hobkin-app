import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

/**
 * The compute pool's wire contract (085-compute-pool), shared by the coordinator on the Mac and `hobkin worker` on
 * the other machine. A request is one JSON line, then, for an `accept` or a `check` that carries source, exactly
 * `source.bytes` raw bytes. A reply is one line that starts with `REPLY_MARK`, so whatever a login script prints on the
 * way is ignored.
 */
export const PROTOCOL = 1;
export const REPLY_MARK = 'HOBKIN-WORKER-REPLY ';

export const PROFILE_OPS = Object.freeze(['profile-probe', 'accept-profile', 'status-profile', 'result-profile', 'cancel-profile']);
// `check` asks for one of the worker's own named checks at one commit (098-check-evidence). A worker from before it
// refuses the op as unknown, so an older worker never starts anything for one.
export const OPS = Object.freeze(['hello', 'pair', 'unpair', 'accept', 'status', 'result', 'cancel', 'list', 'withdraw', 'check', ...PROFILE_OPS]);
/** The ops a worker answers without its coordinator's token: who it is, and the pairing that hands the token over. */
export const OPEN_OPS = Object.freeze(['hello', 'pair']);

export const MOST_HEADER_BYTES = 2 * 1024 * 1024;
export const MOST_SOURCE_BYTES = 256 * 1024 * 1024;
export const MOST_REPLY_BYTES = 64 * 1024 * 1024;
// The worker hands its agent the prompt as one command-line argument, and Linux takes at most 128 KB in one, so a brief
// stays under that with room for the worker's preamble.
export const MOST_BRIEF_BYTES = 120 * 1024;
export const MOST_RESULT_CHARS = 1024 * 1024;
export const MOST_PATCH_BYTES = 32 * 1024 * 1024;
// The most jobs a worker holds waiting beyond its slots (086-work-while-asleep).
export const MOST_LINE = 64;
// What a named check has unless its worker gives it more (098-check-evidence): the 120 seconds and 64 KiB a project
// command has always had. A whole suite needs longer, so a worker may give one of its checks up to the ceiling and never
// past it. Thirty minutes is longer than hobkin gives its own slowest check, and it bounds how long one check holds a
// slot on a small machine, or runs on there after its Mac stopped listening. 256 KiB is the failing end of a suite's
// output and still one small reply.
export const CHECK_WALL_MS = 120_000;
export const MOST_CHECK_WALL_MS = 30 * 60_000;
export const CHECK_OUTPUT_BYTES = 64 * 1024;
export const MOST_CHECK_OUTPUT_BYTES = 256 * 1024;

export const JOB_ID = /^job-[0-9a-f]{12}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const TOKEN = /^[0-9a-f]{64}$/;
export const SHA256 = /^[0-9a-f]{64}$/;
// Git's object names: SHA-1, or SHA-256 in a repository that uses it.
export const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const TOOL = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
export const MACHINE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
// A named check is asked for by its project, as hobkin's own short name for it, and by the name its worker keeps it under.
// Neither is ever a path, an option or a command.
export const CHECK_PROJECT = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const CHECK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Typed by a person from one screen to another, so no 0, O, 1 or I.
export const PAIRING_CODE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// `waiting` is a job in the worker's line (086-work-while-asleep): accepted beyond the slots, with no runner yet.
export const WORKER_STATES = Object.freeze(['waiting', 'accepted', 'running', 'finished', 'failed', 'cancelled', 'interrupted']);
export const WORKER_ENDED = Object.freeze(['finished', 'failed', 'cancelled', 'interrupted']);
export const JOB_STATES = Object.freeze(['queued', 'sending', 'accepted', 'running', 'finished', 'failed', 'cancelled', 'refused', 'interrupted']);
export const JOB_ENDED = Object.freeze(['finished', 'failed', 'cancelled', 'refused', 'interrupted']);
/** A job in one of these holds a slot on its machine: it may be running there, even while contact is lost. */
export const HOLDS_SLOT = Object.freeze(['sending', 'accepted', 'running']);

/** Why a worker refused, each with the words a person reads when nothing more specific was said. */
export const REFUSALS = Object.freeze({
  'bad-request': 'The request was not one this worker understands.',
  version: 'The worker speaks another version of the pool protocol. Update hobkin on both machines.',
  root: 'The worker refuses to run as root. Run it as an unprivileged user.',
  'not-initialized': 'This machine has no worker yet. Run hobkin worker init on it first.',
  'bad-code': 'The pairing code is wrong or was already used. Run hobkin worker init --new-code on the worker for a fresh one.',
  'already-paired': 'This worker is paired with another coordinator. Run hobkin worker init --reset on it to pair again.',
  unpaired: 'This worker is not paired with this coordinator.',
  'no-slot': 'Every slot on this worker is busy.',
  'missing-tools': 'This worker lacks a tool the job needs.',
  'bad-source': 'The source that came with the job did not match its size or hash.',
  'unknown-job': 'This worker has no job with that id.',
  'not-ended': 'The job has not ended yet.',
  busy: 'The worker is busy with another request. Try again shortly.',
  'no-runner': 'This worker has no isolated runner ready, so it runs no check. Nothing ran.',
  'unknown-check': 'This worker keeps no check by that name for that project. Nothing ran.',
  failed: 'The worker could not do that.',
});

export const newJobId = () => `job-${randomBytes(6).toString('hex')}`;
export const newId = () => randomUUID();
export const newToken = () => randomBytes(32).toString('hex');
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const tokenHash = token => sha256(Buffer.from(String(token), 'utf8'));

export function newPairingCode(random = randomBytes) {
  const bytes = random(8);
  const letters = [...bytes].map(byte => CODE_LETTERS[byte % CODE_LETTERS.length]).join('');
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

/** Two hex digests compared in constant time. Anything that is not one is never equal. */
export function sameDigest(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !SHA256.test(a) || !SHA256.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export const refusal = (code, message = REFUSALS[code] ?? REFUSALS.failed) => ({ v: PROTOCOL, ok: false, code, message });

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const toolsOk = tools => Array.isArray(tools) && tools.length <= 64 && tools.every(tool => typeof tool === 'string' && TOOL.test(tool));
const coordinatorOk = (coordinator, withToken) => isObject(coordinator) && UUID.test(coordinator.id ?? '')
  && (!withToken || TOKEN.test(coordinator.token ?? ''));
const count = (value, most) => Number.isSafeInteger(value) && value >= 1 && value <= most;
/** A place in the worker's line, as an accept asks for one: the slots its coordinator allows the machine, and the line's limit. */
const lineOk = line => isObject(line) && count(line.slots, Number.MAX_SAFE_INTEGER) && count(line.limit, MOST_LINE);

export const CHAT = 'durable-chat-v1';
export const WORKSPACE_CHAT = 'workspace-chat-v1';
export const TEST_CHAT = 'test-chat-v1';
export const isChatKind = kind => [CHAT, WORKSPACE_CHAT, TEST_CHAT].includes(kind);
export const validTestImage = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
export const validWorkspaceName = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value);
export const CHILD = 'owned-subagent-v1';
export const PACKET = 'ludicrous-packet-v1';
export const CAPABILITIES = Object.freeze([CHAT, CHILD, PACKET, WORKSPACE_CHAT, TEST_CHAT]);

const keysOnly = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).every(key => keys.includes(key));
const name = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(value);
export const safeRelative = path => typeof path === 'string' && (path === '.' || (path.length <= 1024 && !/[\\:\u0000-\u001f\u007f]/.test(path)
  && path.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')));

export function validProfile(profile, id) {
  switch (profile?.kind) {
    case CHAT:
    case WORKSPACE_CHAT:
    case TEST_CHAT: {
      const named = profile.kind !== CHAT;
      return keysOnly(profile, ['kind', 'thread', 'turn', 'relativeCwd', ...(named ? ['workspaceName', 'source'] : [])])
        && typeof profile.thread === 'string' && UUID.test(profile.thread) && Number.isSafeInteger(profile.turn) && profile.turn > 0
        && safeRelative(profile.relativeCwd) && (!named || (validWorkspaceName(profile.workspaceName)
          && (profile.source === 'project' || (profile.source === 'empty' && profile.relativeCwd === '.'))));
    }
    case CHILD: return keysOnly(profile, ['kind', 'relativeCwd']) && (profile.relativeCwd === undefined || safeRelative(profile.relativeCwd));
    case PACKET: return keysOnly(profile, ['kind', 'runId', 'grantId', 'area', 'packet', 'attempt', 'packetHash']) && name(profile.runId) && typeof profile.grantId === 'string' && UUID.test(profile.grantId)
      && name(profile.area) && name(profile.packet) && profile.attempt === id && SHA256.test(profile.packetHash);
    default: return false;
  }
}

export const validModel = (model, effort) => typeof model === 'string' && model.length <= 200 && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._+:/-]+$/.test(model)
  && ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort);

function profileHeaderProblem(header) {
  const common = ['v', 'op', 'coordinator', 'workerId', 'nonce', 'mac'];
  const fields = header.op === 'profile-probe' ? ['kind', 'model', 'effort']
    : header.op === 'accept-profile' ? ['fingerprint', 'job', 'source'] : ['fingerprint', 'jobId'];
  if (!keysOnly(header, [...common, ...fields]) || (header.source && !keysOnly(header.source, ['bytes', 'sha256']))) return 'profile fields';
  if (!keysOnly(header.coordinator, ['id']) || !UUID.test(header.coordinator.id) || !UUID.test(header.workerId) || !UUID.test(header.nonce) || !SHA256.test(header.mac)) return 'profile authentication';
  if (header.op === 'profile-probe') return CAPABILITIES.includes(header.kind) && validModel(header.model, header.effort) && !header.source ? null : 'profile probe';
  if (!SHA256.test(header.fingerprint)) return 'profile fingerprint';
  if (header.op !== 'accept-profile') return JOB_ID.test(header.jobId) && !header.source ? null : 'job id';
  const job = header.job;
  if ([WORKSPACE_CHAT, TEST_CHAT].includes(job?.profile?.kind)) {
    if (job.profile.source === 'empty' && (job.revision != null || header.source !== undefined)) return 'empty workspace source';
    if (job.profile.source === 'project' && (typeof job.revision !== 'string' || !REVISION.test(job.revision)
      || (header.source !== undefined) !== (job.profile.turn === 1))) return 'project workspace source';
  }
  return keysOnly(job, ['id', 'title', 'brief', 'tools', 'revision', 'model', 'effort', 'profile', 'projectId']) && validModel(job.model, job.effort)
    && typeof job.id === 'string' && validProfile(job.profile, job.id) && SHA256.test(job.projectId) && !(job.profile.kind === PACKET && !job.revision) ? null : 'protected job';
}

const sourceOk = source => isObject(source) && Number.isSafeInteger(source.bytes) && source.bytes > 0 && source.bytes <= MOST_SOURCE_BYTES
  && SHA256.test(source.sha256 ?? '');

/**
 * What a named check carries to a worker (098-check-evidence): which project, which of the worker's own checks, one
 * whole commit, its bundle, and the slots its coordinator allows the machine. It names the check and never says how to
 * run it, so any other field, such as a command, is refused.
 */
function checkProblem(header) {
  if (!keysOnly(header, ['v', 'op', 'coordinator', 'slots', 'job', 'source'])) return 'check fields';
  const { job } = header;
  if (!keysOnly(job, ['id', 'project', 'check', 'revision'])) return 'job fields';
  if (typeof job.id !== 'string' || !JOB_ID.test(job.id)) return 'job.id';
  if (typeof job.project !== 'string' || !CHECK_PROJECT.test(job.project)) return 'job.project';
  if (typeof job.check !== 'string' || !CHECK_NAME.test(job.check)) return 'job.check';
  if (typeof job.revision !== 'string' || !REVISION.test(job.revision)) return 'job.revision';
  if (!count(header.slots, Number.MAX_SAFE_INTEGER)) return 'slots';
  if (!keysOnly(header.source, ['bytes', 'sha256']) || !sourceOk(header.source)) return 'source';
  return null;
}

/** What a job carries to a worker, checked the same way on both sides. */
function jobProblem(job) {
  if (!isObject(job) || !JOB_ID.test(job.id ?? '')) return 'job.id';
  if (typeof job.title !== 'string' || job.title.length > 200) return 'job.title';
  if (typeof job.brief !== 'string' || !job.brief.trim() || Buffer.byteLength(job.brief) > MOST_BRIEF_BYTES) return 'job.brief';
  if (!toolsOk(job.tools ?? [])) return 'job.tools';
  if (job.revision !== null && job.revision !== undefined && !REVISION.test(job.revision)) return 'job.revision';
  for (const field of ['model', 'effort']) {
    if (job[field] !== undefined && job[field] !== null && (typeof job[field] !== 'string' || job[field].length > 200)) return `job.${field}`;
  }
  return null;
}

/**
 * Whether a request holds up, as its sender builds it and as its worker reads it: null when it does, or the refusal to
 * send back. Only the shape is checked here; the token and the pairing are the worker's to check.
 */
export function checkRequest(header) {
  if (!isObject(header)) return refusal('bad-request');
  if (header.v !== PROTOCOL) return refusal('version');
  if (!OPS.includes(header.op)) return refusal('bad-request', `Unknown op: ${String(header.op).slice(0, 40)}.`);
  if (header.source !== undefined && !['accept', 'accept-profile', 'check'].includes(header.op)) return refusal('bad-request', 'Only an accept or a check carries source.');
  if (header.line !== undefined && (header.op !== 'accept' || !lineOk(header.line))) return refusal('bad-request', 'Only an accept asks for a place in line, with its slots and its limit.');
  const open = OPEN_OPS.includes(header.op);
  if (header.op === 'hello') {
    if (header.coordinator !== undefined && !coordinatorOk(header.coordinator, false)) return refusal('bad-request', 'coordinator');
    return null;
  }
  if (PROFILE_OPS.includes(header.op)) {
    const problem = profileHeaderProblem(header);
    if (problem) return refusal('bad-request', `Invalid ${problem}.`);
    if (header.op !== 'accept-profile') return null;
  } else if (!coordinatorOk(header.coordinator, true)) return refusal('bad-request', 'coordinator');
  if (header.op === 'pair' && (typeof header.code !== 'string' || !PAIRING_CODE.test(header.code))) return refusal('bad-code');
  if (open) return null;
  if (header.op === 'check') {
    const problem = checkProblem(header);
    return problem ? refusal('bad-request', `Invalid ${problem}.`) : null;
  }
  if (header.op === 'accept' || header.op === 'accept-profile') {
    if (header.op === 'accept' && header.job?.profile !== undefined) return refusal('bad-request', 'A protected profile needs its own operation.');
    const problem = jobProblem(header.job);
    if (problem) return refusal('bad-request', `Invalid ${problem}.`);
    if (header.source !== undefined) {
      if (!sourceOk(header.source)) return refusal('bad-request', 'source');
      if (!header.job.revision) return refusal('bad-request', 'Source needs a revision.');
    }
    return null;
  }
  if (['status', 'result', 'cancel', 'withdraw'].includes(header.op) && !JOB_ID.test(header.jobId ?? '')) return refusal('bad-request', 'jobId');
  return null;
}

/** A request as its bytes: the header line, then the source, if any. */
export function encodeRequest(header, source = null) {
  const problem = checkRequest(header);
  if (problem) throw Error(`A pool request that does not hold up: ${problem.message}`);
  const line = Buffer.from(`${JSON.stringify(header)}\n`, 'utf8');
  if (line.length > MOST_HEADER_BYTES) throw Error('A pool request header is too large.');
  return source ? Buffer.concat([line, source]) : line;
}

/**
 * Reads one request from a stream: the header line, then exactly the source bytes it announces, checked against their
 * hash. Resolves `{ header, source }` or `{ refused }`, never throws on what the sender sent.
 */
export async function readRequest(input) {
  const chunks = [];
  let size = 0;
  let header = null;
  let headerEnd = -1;
  for await (const piece of input) {
    const chunk = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
    const prevSize = size;
    chunks.push(chunk);
    size += chunk.length;
    if (headerEnd < 0) {
      const nl = chunk.indexOf(10);
      if (nl < 0) {
        if (size > MOST_HEADER_BYTES) return { refused: refusal('bad-request', 'The request header is too large.') };
      } else {
        headerEnd = prevSize + nl;
        if (headerEnd >= MOST_HEADER_BYTES) return { refused: refusal('bad-request', 'The request header is too large.') };
        const joined = chunks.length === 1 ? chunk : Buffer.concat(chunks);
        try {
          header = JSON.parse(joined.subarray(0, headerEnd).toString('utf8'));
        } catch {
          return { refused: refusal('bad-request', 'The request header is not JSON.') };
        }
        const problem = checkRequest(header);
        if (problem) return { refused: problem };
        chunks.splice(0, chunks.length, joined);
      }
    }
    const expected = headerEnd < 0 ? null : headerEnd + 1 + (header.source?.bytes ?? 0);
    if (expected !== null && size > expected) return { refused: refusal('bad-source', 'More bytes came than the request announced.') };
  }
  if (headerEnd < 0) return { refused: refusal('bad-request', 'The request ended before its header did.') };
  if (!header.source) return { header, source: null };
  const joined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
  const source = joined.subarray(headerEnd + 1);
  if (source.length !== header.source.bytes || sha256(source) !== header.source.sha256) return { refused: refusal('bad-source') };
  return { header, source };
}

export const encodeReply = reply => `${REPLY_MARK}${JSON.stringify({ v: PROTOCOL, ...reply })}\n`;

/** The reply in what a worker printed: its last marked line, or null when there is none that reads as one. */
export function parseReply(text) {
  const lines = String(text).split('\n').filter(line => line.startsWith(REPLY_MARK));
  if (!lines.length) return null;
  try {
    const reply = JSON.parse(lines.at(-1).slice(REPLY_MARK.length));
    return isObject(reply) && typeof reply.ok === 'boolean' ? reply : null;
  } catch {
    return null;
  }
}
