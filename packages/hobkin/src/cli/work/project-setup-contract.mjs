// Closed operator grammar. Never interpret a project name as a path or make a legacy add.
export const PROJECT_SETUP_HELP = `work project inspect PATH
work project new PATH --kind code|goal [--wants-file -] [--yolo] [--confirm VERSION]
work discover FOLDER --list
work setup FOLDER --pick PATH [--pick PATH ...] [--confirm VERSION]
Registration and setup first produce a read-only preview. Repeat the exact options with its confirmation version; native approval is still required.`;
const shape = (value, required, optional = []) => value !== null && typeof value === 'object' && !Array.isArray(value) && required.every(k => Object.hasOwn(value, k)) && Object.keys(value).every(k => required.includes(k) || optional.includes(k));
const path = v => typeof v === 'string' && v.length > 0 && v.length <= 4096 && (v.startsWith('/') || v === '~' || v.startsWith('~/')) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v) && v.trim() === v;
const version = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const MAX_WANTS_BYTES = 20000;
export function isProjectSetupRequest(v) {
  if (!v || !path(v.path)) return false;
  if (v.action === 'inspect' || v.action === 'discover') return shape(v, ['action', 'path']);
  if (v.confirm !== undefined && !version(v.confirm)) return false;
  if (v.action === 'new') return shape(v, ['action','path','kind','yolo'], ['wants','confirm']) && ['code','goal'].includes(v.kind)
    && typeof v.yolo === 'boolean' && !(v.yolo && v.kind === 'goal') && (v.wants === undefined || typeof v.wants === 'string' && new TextEncoder().encode(v.wants).length <= MAX_WANTS_BYTES && !v.wants.includes('\0'));
  if (v.action === 'setup') return shape(v, ['action','path','picks'], ['confirm']) && Array.isArray(v.picks) && v.picks.length > 0 && v.picks.length <= 300 && v.picks.every(path) && new Set(v.picks).size === v.picks.length;
  return false;
}
const text = v => typeof v === 'string' && v.length <= 8192;
const nullable = (v, check) => v === null || check(v);
const boolFields = (v, keys) => shape(v, keys) && keys.every(key => typeof v[key] === 'boolean');
const natural = v => Number.isSafeInteger(v) && v >= 0;
const known = v => shape(v, ['slug','name','state']) && text(v.slug) && text(v.name) && ['chosen','proposed','skipped','dropped'].includes(v.state);
const look = (v, asked) => shape(v, ['typed','folder','found','git','name','known','namesake']) && v.typed === asked && typeof v.git === 'boolean' && (v.found === 'folder' ? text(v.folder) && text(v.name) && nullable(v.known,known) && nullable(v.namesake,text) : ['file','missing'].includes(v.found) && v.folder === null && v.name === null && v.known === null && v.namesake === null && !v.git);
const fate = v => ['taken','proposed','left','skipped'].includes(v.outcome) && (v.why === null || ['known','not-folder','not-git','namesake','refused'].includes(v.why)) && nullable(v.reason,text);
const choice = v => shape(v,['requested','path','name','outcome','why','reason']) && text(v.requested) && text(v.path) && text(v.name) && fate(v);
const choices = (v, picks) => Array.isArray(v) && v.length === picks.length && v.every((row,i) => choice(row) && row.requested === picks[i]);
const listing = v => shape(v,['folder','found','projects','more']) && text(v.folder) && typeof v.found === 'boolean' && natural(v.more) && Array.isArray(v.projects) && v.projects.length <= 300 && v.projects.every(row => shape(row,['name','path','git','resolved','outcome','why','reason']) && text(row.name) && text(row.path) && typeof row.git === 'boolean' && nullable(row.resolved,text) && fate(row));
const base = ['ok','home','epoch','path','action','status'];
export function matchesProjectSetupReceipt(request, receipt, home) {
  if (!receipt || receipt.ok !== true || receipt.home !== home || receipt.action !== request.action || receipt.path !== request.path || !text(receipt.epoch) || !receipt.epoch) return false;
  const status = request.action === 'inspect' || request.action === 'discover' ? 'read' : request.confirm ? 'applied' : 'preview';
  if (receipt.status !== status) return false;
  if (request.action === 'inspect') return shape(receipt,[...base,'look']) && look(receipt.look,request.path);
  if (request.action === 'discover') return shape(receipt,[...base,'listing']) && listing(receipt.listing);
  if (status === 'preview') {
    if (!nullable(receipt.version,version) || !nullable(receipt.blocker,text) || (receipt.version === null) !== (receipt.blocker !== null)) return false;
    if (request.action === 'new') return shape(receipt,[...base,'look','effects','blocker','version','filesystemEntries']) && look(receipt.look,request.path) && nullable(receipt.filesystemEntries,natural)
      && boolFields(receipt.effects,['register','initializeGit','initialLocalCommit','saveDirections','requestYolo','workEnabled','autoPick','startsWork']) && !receipt.effects.startsWork && receipt.effects.register === (receipt.blocker === null) && receipt.effects.initializeGit === receipt.effects.initialLocalCommit && receipt.effects.requestYolo === (request.yolo && receipt.blocker === null);
    return shape(receipt,[...base,'folder','choices','effects','blocker','version']) && nullable(receipt.folder,text) && choices(receipt.choices,request.picks) && shape(receipt.effects,['saveFolder','savedFolder','startsWork','workEnabled','autoPick']) && ['saveFolder','startsWork','workEnabled','autoPick'].every(k=>typeof receipt.effects[k] === 'boolean') && !receipt.effects.startsWork && nullable(receipt.effects.savedFolder,text);
  }
  if (request.action === 'new') return shape(receipt,[...base,'project','yolo','gitInitialized']) && typeof receipt.gitInitialized === 'boolean' && shape(receipt.project,['slug','name','kind','path','state']) && text(receipt.project.slug) && !!receipt.project.slug && text(receipt.project.name) && text(receipt.project.path) && receipt.project.kind === request.kind && receipt.project.state === 'chosen' && (request.yolo ? ['enabled','refused'].includes(receipt.yolo) : receipt.yolo === 'not-requested');
  return shape(receipt,[...base,'folder','projects','workMode']) && shape(receipt.folder,['typed','saved','changed','problem']) && text(receipt.folder.typed) && nullable(receipt.folder.saved,text) && typeof receipt.folder.changed === 'boolean' && nullable(receipt.folder.problem,text) && boolFields(receipt.workMode,['enabled','autoPick']) && choices(receipt.projects,request.picks);
}
export function parseWorkProjectSetup(args) {
  const words = [...args];
  let action;
  if (words[0] === 'project' && ['inspect','new'].includes(words[1])) { action = words[1]; words.splice(0,2); }
  else if (words[0] === 'discover' || words[0] === 'setup') { action = words.shift(); }
  else return null;
  const bad = () => { throw Error(`Usage: hobkin ${PROJECT_SETUP_HELP}`); };
  let json = false, wantsStdin = false;
  const flags = new Set();
  const request = { action, path: words.shift() };
  if (action === 'new') request.yolo = false;
  if (action === 'setup') request.picks = [];
  while (words.length) {
    const flag = words.shift();
    if (flags.has(flag) && flag !== '--pick') bad();
    flags.add(flag);
    if (flag === '--json') json = true;
    else if (flag === '--list' && action === 'discover') { /* exact listing only */ }
    else if (flag === '--kind' && action === 'new') request.kind = words.shift();
    else if (flag === '--wants-file' && action === 'new' && words.shift() === '-') wantsStdin = true;
    else if (flag === '--yolo' && action === 'new') request.yolo = true;
    else if (flag === '--pick' && action === 'setup') request.picks.push(words.shift());
    else if (flag === '--confirm' && ['new','setup'].includes(action)) { request.confirm = words.shift(); if (!version(request.confirm)) bad(); }
    else bad();
  }
  if (!isProjectSetupRequest(request) || action === 'discover' && !flags.has('--list') || action === 'new' && request.kind === 'goal' && !wantsStdin) bad();
  return { request, wantsStdin, json };
}
