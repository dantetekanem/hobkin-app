import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const CHAT_SEND_HELP = `  chat turn --to TARGET  inspect the exact current turn ID, generation and available actions (no message text)
  chat steer|follow-up --to TARGET --run ID --generation GENERATION --text-file FILE|- --request-id ID
  chat stop|force|continue --to TARGET --run ID --generation GENERATION --request-id ID
    Exact native turn actions require distinct approval; queued is not delivered and a cancellation request is not a completed stop.
  chat send --to main:main|durable:ID|job:ID --text-file FILE|- --request-id ID [--home directory]\n    Ask the live native desktop to confirm sending the exact words (up to 2000 UTF-8 bytes). Use the same request ID, target and words to replay a lost receipt; unknown never resends. Main must be connected and idle. Supported waiting durable chats include local Pi, Claude Code and Antigravity sessions (including approved project handoffs), plus Pi chats on pinned ordinary worker or named workspace grants. Unsealed legacy worker grants and Autoresearch are excluded; eligible current Pi jobs are also supported. Use chat turn to discover guarded active-turn actions. Whole-queue take-back and interrupt-send are native window handoffs, not CLI mutations. Main Stop stays in the window because it can return unread words to the draft; the main composer does not offer Force. Accepted confirms native admission/queue acknowledgment only, not proof the provider or worker received it, that a reply was produced or read, or completion.\n`;
const usage = () => Error(`Invalid chat action.\n${CHAT_SEND_HELP}`);
export const CHAT_TURN_ACTIONS = ['steer', 'follow-up', 'stop', 'force', 'continue'];
export function parseChatSend(args, action) {
  if (args.length === 1 && ['help', '-h', '--help'].includes(args[0])) return { help: true };
  const fields = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1];
    if (!['--to', '--text-file', '--request-id', ...(action ? ['--run', '--generation'] : [])].includes(flag) || Object.hasOwn(fields, flag) || !value || value.startsWith('--')) throw usage();
    fields[flag] = value;
  }
  const target = fields['--to'], requestId = fields['--request-id'], file = fields['--text-file'];
  const run = fields['--run'], generation = fields['--generation'];
  const words = !action || ['steer', 'follow-up'].includes(action);
  if (action && (!CHAT_TURN_ACTIONS.includes(action) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(run ?? '') || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(generation ?? ''))) throw usage();
  if (!target || !/^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(target) || !requestId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(requestId) || Boolean(file) !== words) throw usage();
  return { target, requestId, file, ...(action ? { action, run, generation } : {}) };
}
export async function runChatSend(root, args, { input = process.stdin, fetcher = fetch, action } = {}) {
  const parsed = parseChatSend(args, action);
  if (parsed.help) return { help: CHAT_SEND_HELP, code: 0 };
  const { target, requestId, file } = parsed;
  const read = !file ? [] : file === '-' ? input : Bun.file(file).stream();
  const chunks = []; let bytes = 0;
  for await (const chunk of read) {
    const part = Buffer.from(chunk); bytes += part.length;
    if (bytes > 2000) throw Error('Chat message must contain at most 2000 UTF-8 bytes.');
    chunks.push(part);
  }
  const text = action === 'continue' ? 'Continue' : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
  if (file && (!text.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replace(/\n/g, '')))) throw Error('Chat message has empty or unsupported control characters.');
  const home = await realpath(root), dataRoot = resolveDataRoot(home);
  const { port, token } = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8'));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  let result;
  try {
    const response = await fetcher(`http://127.0.0.1:${port}/chat/send`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(75_000),
      headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot), 'content-type': 'application/json' },
      body: JSON.stringify({ target, requestId, text, ...(action ? { action, run: parsed.run, generation: parsed.generation } : {}) }) });
    const body = await response.json();
    if (!['accepted', 'invalid', 'unsupported', 'cancelled', 'stale', 'conflict', 'unknown'].includes(body?.status) || body.status === 'accepted' && (!response.ok || body.requestId !== requestId || body.target !== target || !/^[0-9a-f-]{36}$/.test(body.messageId) || typeof body.run !== 'string' || !body.run || action && !['queued', 'accepted', 'cancellation-requested', 'stopped'].includes(body.outcome))) throw Error();
    result = { status: body.status, requestId, target, ...(body.status === 'accepted' ? { messageId: body.messageId, run: body.run, ...(body.outcome ? { outcome: body.outcome } : {}) } : {}) };
  } catch { result = { status: 'unknown', requestId, target }; }
  return { result, code: result.status === 'accepted' ? 0 : 1 };
}

export async function runChatTurn(root, args, { fetcher = fetch } = {}) {
  if (args.length === 1 && ['help', '-h', '--help'].includes(args[0])) return { help: CHAT_SEND_HELP, code: 0 };
  const [flag, target] = args;
  if (args.length !== 2 || flag !== '--to' || !/^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(target)) throw usage();
  const home = await realpath(root), dataRoot = resolveDataRoot(home);
  const { port, token } = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8'));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  try {
    const response = await fetcher(`http://127.0.0.1:${port}/chat/turn`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000), headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot), 'content-type': 'application/json' }, body: JSON.stringify({ target }) });
    const body = await response.json();
    if (response.ok && body.target === target && body.status === 'accepted' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(body.turn?.run ?? '') && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(body.turn?.generation ?? '') && Array.isArray(body.turn?.actions) && body.turn.actions.every(action => CHAT_TURN_ACTIONS.includes(action))) return { code: 0, result: { status: 'accepted', target, turn: { run: body.turn.run, generation: body.turn.generation, actions: body.turn.actions } } };
    if (['unsupported', 'stale'].includes(body.status)) return { code: 1, result: { status: body.status, target } };
  } catch { /* No authenticated observation. */ }
  return { code: 1, result: { status: 'unknown', target } };
}
