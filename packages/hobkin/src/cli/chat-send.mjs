import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const CHAT_SEND_HELP = `  chat send --to main:main|durable:ID|job:ID --text-file FILE|- --request-id ID [--home directory]\n    Ask the live native desktop to confirm sending the exact words (up to 2000 UTF-8 bytes). Use the same request ID, target and words to replay a lost receipt; unknown never resends. Main must be connected and idle; only waiting local Pi durable conversations without project handoff or workspace/worker grants, and eligible current Pi jobs, are supported. Accepted means native admission/queue acknowledgment, not delivery, read, or completion.\n`;
const usage = () => Error(`Invalid chat send.\n${CHAT_SEND_HELP}`);
export function parseChatSend(args) {
  if (args.length === 1 && ['help', '-h', '--help'].includes(args[0])) return { help: true };
  const fields = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1];
    if (!['--to', '--text-file', '--request-id'].includes(flag) || Object.hasOwn(fields, flag) || !value || value.startsWith('--')) throw usage();
    fields[flag] = value;
  }
  const target = fields['--to'], requestId = fields['--request-id'], file = fields['--text-file'];
  if (!target || !/^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(target) || !requestId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(requestId) || !file) throw usage();
  return { target, requestId, file };
}
export async function runChatSend(root, args, { input = process.stdin, fetcher = fetch } = {}) {
  const parsed = parseChatSend(args);
  if (parsed.help) return { help: CHAT_SEND_HELP, code: 0 };
  const { target, requestId, file } = parsed;
  const read = file === '-' ? input : Bun.file(file).stream();
  const chunks = []; let bytes = 0;
  for await (const chunk of read) {
    const part = Buffer.from(chunk); bytes += part.length;
    if (bytes > 2000) throw Error('Chat message must contain at most 2000 UTF-8 bytes.');
    chunks.push(part);
  }
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
  if (!text.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replace(/\n/g, ''))) throw Error('Chat message has empty or unsupported control characters.');
  const home = await realpath(root), dataRoot = resolveDataRoot(home);
  const { port, token } = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8'));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  let result;
  try {
    const response = await fetcher(`http://127.0.0.1:${port}/chat/send`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(75_000),
      headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot), 'content-type': 'application/json' },
      body: JSON.stringify({ target, requestId, text }) });
    const body = await response.json();
    if (!['accepted', 'invalid', 'unsupported', 'cancelled', 'stale', 'conflict', 'unknown'].includes(body?.status) || body.status === 'accepted' && (!response.ok || body.requestId !== requestId || body.target !== target || !/^[0-9a-f-]{36}$/.test(body.messageId) || typeof body.run !== 'string' || !body.run)) throw Error();
    result = { status: body.status, requestId, target, ...(body.status === 'accepted' ? { messageId: body.messageId, run: body.run } : {}) };
  } catch { result = { status: 'unknown', requestId, target }; }
  return { result, code: result.status === 'accepted' ? 0 : 1 };
}
