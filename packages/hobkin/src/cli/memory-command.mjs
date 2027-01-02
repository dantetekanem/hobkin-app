import { askRunning, TURN_TOKEN } from './hobkin-tell.mjs';
import { memoryHandler } from './memory-tools.mjs';
import { MEMORY_KINDS, memoryIndex, RUN_MARKER } from './memories.mjs';

export { RUN_MARKER };

/**
 * `hobkin memory`: how an agent with a shell and no Hobkin tools reads and keeps Hobkin's memories (057-shared-memory),
 * as `hobkin_recall`, `hobkin_remember` and `hobkin_suggest_memory` do on Pi. Inside a durable Hobkin's turn it asks the
 * running Hobkin, which knows the turn by its token (`HOBKIN_TURN`), reads private memories for it and saves as that
 * Hobkin. Anywhere else it reads the home's shared memories itself, never a private one, saves nothing, and a
 * suggestion goes to the main Hobkin's inbox from the run that `HOBKIN_RUN` names.
 */

export const MEMORY_REQUESTS = 'memory-requests';
/** Set on durable Hobkins spawned with `privateMemories: false` so CLI requests stay restricted to shared memories. */
export const TURN_MEMORY_SCOPE = 'HOBKIN_TURN_MEMORY_SCOPE';
export const MEMORY_USAGE = 'Usage: hobkin memory [list [kind] | tree [branch] | hot | routine <id> | get <name> | search <words> [--kind kind] [--limit n] | add | change | forget <name> | restore <name> | suggest]. add, change and suggest read the memory as JSON on standard input, with the fields hobkin_remember takes.';
const LIST_BYTES = 65536;
const MOST_INPUT = 16384;
const TOKEN = /^[0-9a-f]{32}$/;
const SHARED_TOKEN = /^shared:([0-9a-f]{32})$/;
const SAVES_IN_A_TURN = "Nothing was saved: hobkin memory saves only inside a durable Hobkin's turn. From your own session, use hobkin remember <text>, which saves it at once; from a run Hobkin started, use hobkin memory suggest only if asked to pass on a lasting fact about the user.";
const SAVE_IT = 'Inside your turn you save a memory yourself: use hobkin memory add.';

async function readAll(input) {
  const pieces = [];
  let bytes = 0;
  for await (const piece of input) {
    pieces.push(Buffer.from(piece));
    bytes += piece.length;
    if (bytes > MOST_INPUT) throw Error('A memory is at most 16 KB of JSON.');
  }
  return Buffer.concat(pieces).toString('utf8');
}

async function jsonInput(input) {
  let value;
  try {
    value = JSON.parse(await readAll(input));
  } catch (error) {
    throw Error(/16 KB/.test(error.message) ? error.message : `Give the memory as one JSON object on standard input. ${MEMORY_USAGE}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(`Give the memory as one JSON object on standard input. ${MEMORY_USAGE}`);
  return value;
}

/** The words after the action, with `--kind` and `--limit` taken out. */
function searchOf(words) {
  const params = {};
  const rest = [];
  for (let index = 0; index < words.length; index += 1) {
    if (words[index] === '--kind' && MEMORY_KINDS.includes(words[index + 1])) params.kind = words[++index];
    else if (words[index] === '--limit' && /^\d+$/.test(words[index + 1] ?? '')) params.limit = Number(words[++index]);
    else if (words[index].startsWith('--')) throw Error(MEMORY_USAGE);
    else rest.push(words[index]);
  }
  if (!rest.length) throw Error(MEMORY_USAGE);
  return { ...params, words: rest.join(' ') };
}

/** One request as the command makes it: `{ action, params }`, the memory read from standard input where one is given. */
async function requestOf(args, input) {
  const [action = 'list', ...words] = args;
  if (action === 'list' && words.length <= 1 && (!words.length || MEMORY_KINDS.includes(words[0]))) return { action, params: words.length ? { kind: words[0] } : {} };
  if (action === 'tree' && words.length <= 1) return { action, params: { branch: words[0] ?? '' } };
  if (action === 'hot' && !words.length) return { action, params: { hot: true } };
  if (action === 'routine' && words.length === 1) return { action, params: { routine: words[0] } };
  if (['get', 'forget', 'restore'].includes(action) && words.length === 1) return { action, params: { name: words[0] } };
  if (action === 'search') return { action, params: searchOf(words) };
  if (['add', 'change', 'suggest'].includes(action) && !words.length) return { action, params: await jsonInput(input) };
  throw Error(MEMORY_USAGE);
}

/**
 * What one request answers with `handler` (`memoryHandler`), `{ text, ... }`: in the running Hobkin for a durable turn,
 * and in the command itself anywhere else. `list` with no kind is the whole index the handler's reader may have.
 */
export function answerMemoryRequest(root, handler, { action, params = {}, private: requestedPrivate } = {}, { now = Date.now(), private: includePrivate = true } = {}) {
  const allowPrivate = includePrivate !== false && requestedPrivate !== false;
  // Never let a private-capable keeper handler answer a shared-only request.
  const effectiveHandler = !allowPrivate && handler?.remember
    ? memoryHandler(root, { kind: 'run', title: 'restricted' }, { now: () => now })
    : handler;
  if (action === 'list' && !params.kind) {
    const text = memoryIndex(root, { private: allowPrivate, maxBytes: LIST_BYTES, now, recall: 'hobkin memory', by: allowPrivate ? 'hobkin' : 'run' });
    return { text: text || 'Hobkin remembers nothing yet.' };
  }
  if (action === 'list') return effectiveHandler.recall({ kind: params.kind, limit: 20 });
  if (action === 'tree') return effectiveHandler.recall({ branch: params.branch ?? '' });
  if (action === 'hot') return effectiveHandler.recall({ hot: true });
  if (action === 'routine') return effectiveHandler.recall({ routine: params.routine });
  if (action === 'get') return effectiveHandler.recall({ name: params.name });
  if (action === 'search') return effectiveHandler.recall(params);
  if (action === 'suggest') {
    if (!effectiveHandler.suggest) throw Error(SAVE_IT);
    return effectiveHandler.suggest(params);
  }
  if (['add', 'change', 'forget', 'restore'].includes(action)) {
    if (!effectiveHandler.remember) throw Error(SAVES_IN_A_TURN);
    return effectiveHandler.remember({ ...params, action });
  }
  throw Error(MEMORY_USAGE);
}

const titleOf = value => (typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 80) : '');

/**
 * `hobkin memory [list [kind] | get <name> | search <words> | add | change | forget <name> | restore <name> | suggest]`.
 * It answers `{ text, ... }`, and throws a refusal in plain words.
 */
export async function runMemoryCommand(root, args, { env = process.env, input = process.stdin, waitMs, now = Date.now(), from } = {}) {
  const request = await requestOf(args, input);
  const token = env[TURN_TOKEN];
  const sharedMatch = typeof token === 'string' ? SHARED_TOKEN.exec(token) : null;
  const sharedOnly = env[TURN_MEMORY_SCOPE] === 'shared' || Boolean(sharedMatch);
  if (sharedMatch || (typeof token === 'string' && TOKEN.test(token))) {
    if (!sharedOnly && request.action === 'suggest') throw Error(SAVE_IT);
    const rawToken = sharedMatch ? sharedMatch[1] : token;
    return askRunning(root, MEMORY_REQUESTS, { token: rawToken, ...request, ...(sharedOnly ? { private: false } : {}) }, { waitMs });
  }
  const run = titleOf(env[RUN_MARKER]);
  // Not a turn: the shared memories only, and a suggestion from the run that typed it, or from the session it names.
  const handler = memoryHandler(root, { kind: 'run', title: run || titleOf(from) || 'another session' }, { now: () => now });
  return answerMemoryRequest(root, handler, request, { now, private: false });
}
