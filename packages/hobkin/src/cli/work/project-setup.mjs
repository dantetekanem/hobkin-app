import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';
import { isProjectSetupRequest, matchesProjectSetupReceipt, MAX_WANTS_BYTES, parseWorkProjectSetup } from './project-setup-contract.mjs';
export { parseWorkProjectSetup };

async function address(root) {
  try {
    const home = await realpath(root);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error();
    const dataRoot = resolveDataRoot(home), client = join(home, 'client'), file = join(client, 'host.json');
    const info = await lstat(file);
    if (!(await lstat(client)).isDirectory() || !info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || info.mode & 0o077 || info.size > 8192) throw Error();
    const { token, port, pid } = JSON.parse(await readFile(file, 'utf8'));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(pid) || pid < 1 || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || home.includes(token) || dataRoot.includes(token)) throw Error();
    process.kill(pid, 0);
    return { home, dataRoot, token, port };
  } catch { throw Error('No verified live Hobkin host in the selected home.'); }
}
async function bounded(stream, max) {
  let size = 0; const chunks = [];
  if (!stream) throw Error();
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > max) throw Error();
    chunks.push(bytes);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}
export async function runWorkProjectSetup(root, parsed, { input = process.stdin, fetch = globalThis.fetch } = {}) {
  const request = { ...parsed.request };
  if (parsed.wantsStdin) {
    if (input.isTTY) throw Error('Pipe the project directions to --wants-file -.');
    try { request.wants = await bounded(input, MAX_WANTS_BYTES); }
    catch { throw Error('Project directions unavailable or too large.'); }
  }
  if (!isProjectSetupRequest(request) || request.kind === 'goal' && !request.wants?.trim()) throw Error('A goal needs your own directions.');
  const { home, dataRoot, token, port } = await address(root);
  const uncertain = () => { throw Error('Work project setup result unconfirmed; inspect current state. No retry was made.'); };
  let response, receipt;
  try {
    response = await fetch(`http://127.0.0.1:${port}/work/project-setup`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(request.confirm ? 75000 : 8000),
      headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(dataRoot), 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (response.status >= 300 && response.status < 400) throw Error();
    receipt = JSON.parse(await bounded(response.body, 2 * 1024 * 1024));
  } catch { uncertain(); }
  if (!response.ok && receipt?.ok === false && ['invalid','forbidden','unauthorized','unavailable','stale','cancelled','busy','refused','unconfirmed'].includes(receipt.code)) throw Error(`Work project setup ${receipt.code}. Inspect current state; no retry was made.`);
  if (!response.ok || !matchesProjectSetupReceipt(request,receipt,home) || JSON.stringify(receipt).includes(token)) uncertain();
  return receipt;
}
