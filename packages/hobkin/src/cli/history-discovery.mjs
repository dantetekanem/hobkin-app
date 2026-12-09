import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { historyBadge, matchesHistory } from './history-metadata.mjs';

const MAIN = /^(?:main(?:-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})?|legacy-[\da-f]{64})\.jsonl$/i;
const AGENT = /^hobkin:[a-f0-9]{8}$/;
const unavailable = () => Error('Conversation history unavailable in the selected running Hobkin.');
const plain = (text, max) => typeof text === 'string' && text.trim() && text.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);

export async function readHistory(root, args) {
  const [action, ...words] = args;
  const query = words.join(' ').trim();
  if (!(action === 'list' && words.length === 0 || action === 'search' && query)) throw Error('Usage: hobkin history list | search TEXT [--home directory]');
  let rows;
  try {
    const home = await realpath(root);
    const dataRoot = resolveDataRoot(home);
    const { port, token } = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8'));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw unavailable();
    const response = await fetch(`http://127.0.0.1:${port}/history/list`, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot) } });
    if (!response.ok || !response.body) throw unavailable();
    const chunks = []; let bytes = 0;
    for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 1024 * 1024) throw unavailable(); chunks.push(chunk); }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body?.ok !== true || body.home !== home || !Array.isArray(body.conversations)) throw unavailable();
    rows = body.conversations.map(({ source, id, title, badge, at, messages, current, cut }) => {
      if (typeof source !== 'string' || typeof id !== 'string' || !Object.hasOwn(historyBadge, source) || !(source === 'main' ? MAIN : AGENT).test(id) || badge !== historyBadge[source] || !plain(title, 256) || !Number.isFinite(at) || !Number.isSafeInteger(messages) || messages < 0 || typeof current !== 'boolean' || typeof cut !== 'boolean') throw unavailable();
      const row = { source, id, title, badge, at, messages, current, cut };
      if (JSON.stringify(row).includes(token)) throw unavailable();
      return row;
    });
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw unavailable();
  } catch { throw unavailable(); }
  return `${JSON.stringify(action === 'search' ? rows.filter(row => matchesHistory(row, query)) : rows, null, 2)}\n`;
}
