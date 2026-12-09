import { constants, openSync, closeSync, fstatSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const BACKUP_CONTROL_HELP = `backup list|status|config
  backup config --auto on|off --cadence hourly|daily --retention 1..100 --if-version VERSION
  backup inspect|preview|restore NAME | backup cancel | backup now
  Preview and restore only identify a restore point; select it in native Settings > Backup and type restore there.
  Now and configuration changes require independent native approval.`;
const revision = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const name = value => typeof value === 'string' && /^hobkin-backup-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(-before-restore)?\.zip$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function validBackupRequest(body) {
  if (!record(body)) return false;
  const keys = Object.keys(body);
  if (['list','status','now','cancel'].includes(body.kind)) return keys.length === 1;
  if (['inspect','preview','restore'].includes(body.kind)) return keys.length === 2 && name(body.name);
  if (body.kind !== 'config') return false;
  if (keys.length === 1) return true;
  return keys.length >= 3 && revision(body.version) && keys.every(key => ['kind','version','enabled','cadence','limit'].includes(key)) &&
    (!Object.hasOwn(body,'enabled') || typeof body.enabled === 'boolean') &&
    (!Object.hasOwn(body,'cadence') || ['hourly','daily'].includes(body.cadence)) &&
    (!Object.hasOwn(body,'limit') || Number.isInteger(body.limit) && body.limit >= 1 && body.limit <= 100);
}
export function parseBackupControl(words) {
  const [kind,...flags] = words;
  const body = { kind };
  const invalid = () => { throw Error(`Usage: hobkin ${BACKUP_CONTROL_HELP}`); };
  if (['inspect','preview','restore'].includes(kind) && flags.length === 1) body.name = flags.shift();
  if (kind === 'config') {
    const seen = new Set();
    while (flags.length) {
      const flag = flags.shift(), value = flags.shift();
      if (seen.has(flag) || value === undefined) invalid();
      seen.add(flag);
      if (flag === '--auto' && ['on','off'].includes(value)) body.enabled = value === 'on';
      else if (flag === '--cadence') body.cadence = value;
      else if (flag === '--retention' && /^\d+$/.test(value)) body.limit = Number(value);
      else if (flag === '--if-version') body.version = value;
      else invalid();
    }
  }
  if (flags.length || !validBackupRequest(body)) invalid();
  return body;
}

export async function runBackupControl(root, words, { env = process.env } = {}) {
  const args = [...words], json = args.at(-1) === '--json';
  if (json) args.pop();
  if (args.length === 1 && ['help','--help','-h'].includes(args[0])) return `${BACKUP_CONTROL_HELP}\n`;
  const body = parseBackupControl(args);
  if (!['list','status'].includes(body.kind) && Object.keys(env).some(key => /^HOBKIN_(TURN|RUN|SCHEDULE|ROUTINE|SESSION|JOB)(_|$)/.test(key) && env[key])) throw Error('Only the user can request backup settings or restore-point operations.');
  const home = realpathSync(root), dataRoot = resolveDataRoot(home);
  let address;
  try {
    const fd = openSync(join(home,'client','host.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > 1024) throw Error();
      const buffer = Buffer.alloc(1025), size = readSync(fd, buffer, 0, buffer.length, 0);
      if (size !== stat.size) throw Error();
      address = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0,size)));
    } finally { closeSync(fd); }
    if (!Number.isInteger(address.port) || address.port < 1 || address.port > 65535 || !/^[A-Za-z0-9_-]{43}$/.test(address.token) || !Number.isInteger(address.pid) || address.pid < 1) throw Error();
    process.kill(address.pid,0);
  } catch { throw Error('No verified live Hobkin host in the selected home.'); }
  let response, result;
  try {
    response = await fetch(`http://127.0.0.1:${address.port}/backup/control`, { method:'POST', redirect:'manual', signal:AbortSignal.timeout(120000), headers:{ authorization:`Bearer ${address.token}`, 'content-type':'application/json', 'x-hobkin-home':encodeURIComponent(home), 'x-hobkin-data-root':encodeURIComponent(dataRoot) },body:JSON.stringify(body) });
    let size = 0; const chunks = [];
    for await (const chunk of response.body) { size += chunk.length; if (size > 1024*1024) throw Error(); chunks.push(chunk); }
    result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw Error('Backup outcome unknown. Read status before repeating any action.'); }
  if (!response.ok && result?.ok === false && ['invalid','forbidden','unauthorized','unavailable','busy','stale','declined','unsupported','indeterminate'].includes(result.code)) throw Error(`Backup: ${result.code}.`);
  if (!response.ok || !validReceipt(body,result) || JSON.stringify(result).includes(address.token)) throw Error('Invalid backup receipt. Read status again.');
  return `${JSON.stringify(result,null,json ? 0 : 2)}\n`;
}

const string = value => typeof value === 'string';
const exact = (value, fields) => record(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value,field));
const entry = value => exact(value,['name','at','bytes','identity']) && name(value.name) && Number.isSafeInteger(value.at) && Number.isSafeInteger(value.bytes) && value.bytes >= 0 && revision(value.identity);
const config = value => exact(value,['enabled','cadence','limit']) && typeof value.enabled === 'boolean' && ['hourly','daily'].includes(value.cadence) && Number.isInteger(value.limit) && value.limit >= 1 && value.limit <= 100;
const skipped = value => value === null || exact(value,['name','paths']) && name(value.name) && Array.isArray(value.paths) && value.paths.every(string);
const strays = value => value === null || exact(value,['name','entries']) && name(value.name) && Array.isArray(value.entries) && value.entries.every(item => exact(item,['path','bytes']) && string(item.path) && (item.bytes === null || Number.isFinite(item.bytes)));
const textOrNull = value => value === null || string(value);
function validReceipt(body, result) {
  const base = ['ok','kind','status'];
  if (!record(result) || result.ok !== true || result.kind !== body.kind) return false;
  if (body.kind === 'cancel') return exact(result,[...base,'note']) && result.status === 'cancelled' && string(result.note);
  if (['inspect','preview','restore'].includes(body.kind)) return exact(result,[...base,'entry','excluded','skipped','strays','archiveInspected','waitsFor','nativeRestore']) && result.status === (body.kind === 'inspect' ? 'read' : 'preview-only') && entry(result.entry) && result.entry.name === body.name && result.archiveInspected === false && Array.isArray(result.excluded) && result.excluded.every(string) && skipped(result.skipped) && strays(result.strays) && textOrNull(result.waitsFor) && string(result.nativeRestore);
  return exact(result,[...base,'config','configVersion','backups','busy','nextAt','lastError','skipped','strays','excluded']) && result.status === (body.kind === 'now' ? 'completed' : body.version ? 'saved' : 'read') && config(result.config) && revision(result.configVersion) && Array.isArray(result.backups) && result.backups.every(entry) && [null,'backup','restore'].includes(result.busy) && (result.nextAt === null || Number.isSafeInteger(result.nextAt)) && textOrNull(result.lastError) && skipped(result.skipped) && strays(result.strays) && Array.isArray(result.excluded) && result.excluded.every(string) && (!body.version || ['enabled','cadence','limit'].every(key => !Object.hasOwn(body,key) || result.config[key] === body[key]));
}
