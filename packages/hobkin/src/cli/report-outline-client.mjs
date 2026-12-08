import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const validOutlineReportId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const kinds = new Set(['user-message', 'assistant-message', 'tool-call', 'tool-result', 'other']);
const tools = new Set(['read', 'write', 'edit', 'bash', 'other']);
const maxBytes = 64 * 1024;
const exactKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const count = value => Number.isSafeInteger(value) && value >= 0;
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

async function limitedJson(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw Error('Oversized receipt.');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// Only the projection route is called. Never attempt a window command or open a saved branch locally.
// A null result deliberately hides all transport/host details; undefined means no discovered host.
// The CLI explains the human fallback without consuming a raw error response.
export async function readSavedRunOutline(requestedRoot, report) {
  if (!validOutlineReportId(report)) return null;
  try {
    const home = await realpath(requestedRoot);
    if (controls.test(home) || (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration')) return null;
    resolveDataRoot(home);
    let address;
    try { address = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8')); }
    catch (error) { return error?.code === 'ENOENT' ? undefined : null; }
    const { port, token } = address ?? {};
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)
      || home.includes(token) || report.includes(token)) return null;
    const response = await fetch(`http://127.0.0.1:${port}/reports/saved-run`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'Content-Type': 'application/json' },
      body: JSON.stringify({ report }),
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const body = await limitedJson(response);
    if (!exactKeys(body, ['ok', 'home', 'report', 'source', 'total', 'omitted', 'skippedFinal', 'entries'])
      || body.ok !== true || body.home !== home || body.report !== report || body.source !== 'saved-branch-outline'
      || !count(body.total) || !count(body.omitted) || typeof body.skippedFinal !== 'boolean'
      || !Array.isArray(body.entries) || body.entries.length > 256 || body.total !== body.entries.length + body.omitted) return null;
    for (const entry of body.entries) {
      if (!exactKeys(entry, ['kind', 'at', 'tool']) || !kinds.has(entry.kind) || (entry.at !== null && !timestamp(entry.at))
        || (entry.kind === 'tool-call' || entry.kind === 'tool-result' ? !tools.has(entry.tool) : entry.tool !== null)) return null;
    }
    // Reject even coincidental token matches rather than echoing credential bytes from a projection.
    if ([body.source, ...body.entries.flatMap(({ kind, at, tool }) => [kind, at, tool])].some(value => typeof value === 'string' && value.includes(token))) return null;
    return body;
  } catch { return null; }
}
