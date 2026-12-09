import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { matchesReminderReceipt, parseReminderCommand, REMINDER_HELP } from './reminder-window-contract.mjs';

async function address(root) {
  try {
    const home = await realpath(root);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error();
    const dataRoot = resolveDataRoot(home), client = join(home,'client'), file = join(client,'host.json');
    const info = await lstat(file);
    if (!(await lstat(client)).isDirectory() || !info.isFile() || info.size > 8192) throw Error();
    const {token,port} = JSON.parse(await readFile(file,'utf8'));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token) || home.includes(token) || dataRoot.includes(token)) throw Error();
    return {home,dataRoot,token,port};
  } catch { throw Error('Could not reach the selected verified Hobkin home.'); }
}
async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512*1024) throw Error();
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  } finally { await reader.cancel().catch(()=>{}); }
}
export async function runReminderCommand(root,args) {
  const parsed = parseReminderCommand(args);
  if (parsed.help) return REMINDER_HELP;
  const {action,json} = parsed, {home,dataRoot,token,port} = await address(root);
  const uncertain = () => { throw Error('Reminder request was not confirmed. No retry was made; inspect reminders list.'); };
  let response, body;
  try {
    response = await fetch(`http://127.0.0.1:${port}/reminders/occurrence`,{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(70_000),
      headers:{authorization:`Bearer ${token}`,'x-hobkin-home':encodeURIComponent(home),'x-hobkin-data-root':encodeURIComponent(dataRoot),'content-type':'application/json'},
      body:JSON.stringify(action),
    });
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw Error(); }
    body = await boundedJson(response);
  } catch { uncertain(); }
  if (!response.ok) {
    if (body?.ok === false && ['invalid','forbidden','unauthorized','unavailable','stale','not-found','cancelled','unconfirmed'].includes(body.code)) throw Error(`Reminder request ${body.code}. No retry was made.`);
    uncertain();
  }
  if (!matchesReminderReceipt(action,body,home) || JSON.stringify(body).includes(token)) uncertain();
  if (json) return `${JSON.stringify(body)}\n`;
  if ('rows' in body) return `${body.rows.map(v=>`${v.id} · ${v.status} · ${v.title}\n  Supporting report: ${v.supportingReport ?? 'unavailable'}`).join('\n') || 'No reminder occurrences.'}\n`;
  if ('report' in body) return `Opened supporting report ${body.report.report.id}. Completion was not changed.\n`;
  return `${body.occurrence.id}: ${body.occurrence.status}${body.result === 'already-resolved' ? ' (already resolved; no change)' : ' (native user approval)'}\n`;
}
