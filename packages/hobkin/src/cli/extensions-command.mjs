/** Closed request vocabulary. Paths are Pi's returned identifiers, never names or file-open requests. */
import { isQualifiedResourcePath } from './resource-path.mjs'

const exact = (v, ...keys) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !/[\p{Cc}\p{Cf}]/u.test(v);
const path = v => text(v) && (isQualifiedResourcePath(v) || /^builtin:[A-Za-z0-9._-]+$/.test(v));
const ops = ['list','refresh','check-updates','show','open','enable','disable'];
export function isExtensionsDriveAction(a) {
  if (a?.kind !== 'extensions-drive' || !ops.includes(a.op)) return false;
  if (['list','refresh','check-updates'].includes(a.op)) return exact(a,'kind','op');
  if (a.op === 'open' && exact(a,'kind','op')) return true;
  if (['show','open'].includes(a.op) && exact(a,'kind','op','source')) return text(a.source);
  return exact(a,'kind','op','path') && path(a.path);
}
export const EXTENSIONS_DRIVE_HELP = `extensions list | refresh | check-updates [--json]\n  extensions show PATH | show --package SOURCE\n  extensions enable PATH | disable PATH (native confirmation required)\n  open extensions [--extension PATH | --package SOURCE]\n  Use exact discovered paths or configured package sources. No installs or updates are performed. Settings changes take effect on the next engine reload.\n`;
export function parseExtensionsDrive(command, args) {
  const w = [...args];
  if (command !== 'extensions' && !(command === 'open' && w[0] === 'extensions')) return;
  if(command==='extensions'&&w.length===1&&['--help','-h','help'].includes(w[0]))return {help:true};
  let json = false;
  if (w.at(-1) === '--json') { w.pop(); json = true; }
  const op = command === 'open' ? (w.shift(), 'open') : w.shift();
  const action = {kind:'extensions-drive',op};
  if (w.length === 2 && w[0] === '--package') action.source = w[1];
  else if (w.length === 2 && w[0] === '--extension') action.path = w[1];
  else if (w.length === 1) action.path = w[0];
  else if (w.length) throw Error('Invalid extension operation');
  if (!isExtensionsDriveAction(action)) throw Error('Use extensions list|refresh|check-updates|show PATH|show --package SOURCE|enable PATH|disable PATH; open extensions [--extension PATH|--package SOURCE]. Changes require native confirmation.');
  return {action,json};
}
const nullable = v => v === null || text(v);
const bool = v => typeof v === 'boolean';
const row = r => exact(r,'path','name','file','on','from') && path(r.path) && text(r.name) && nullable(r.file) && bool(r.on) && ['folder','settings','package','built-in'].includes(r.from) && (r.from==='built-in' ? r.file===null : r.file!==null);
const pkg = p => exact(p,'source','name','kind','version','folder','installed','pinned','update','extensions','skills') && text(p.source) && text(p.name) && ['npm','git','local'].includes(p.kind) && nullable(p.version) && nullable(p.folder) && bool(p.installed) && bool(p.pinned) && [null,'available','none'].includes(p.update) && Array.isArray(p.extensions) && p.extensions.every(r=>row(r)&&r.from==='package') && Number.isSafeInteger(p.skills) && p.skills>=0;
function state(s) {
  return exact(s,'settings','packages','own','builtIn','updates','problems','readAt','error') && text(s.settings) && text(s.readAt) && s.error===null && Array.isArray(s.problems) && s.problems.every(text) && Array.isArray(s.packages) && s.packages.every(pkg) && Array.isArray(s.own) && s.own.every(r=>row(r)&&['folder','settings'].includes(r.from)) && Array.isArray(s.builtIn) && s.builtIn.every(r=>row(r)&&r.from==='built-in') && exact(s.updates,'checking','checkedAt') && bool(s.updates.checking) && nullable(s.updates.checkedAt);
}
function matches(a,r) {
  if (!isExtensionsDriveAction(a) || !exact(r,'op','status','catalog','selection','persisted','takesEffect') || r.op!==a.op || !state(r.catalog) || r.persisted!==false || r.takesEffect!=='next-engine-reload') return false;
  if (a.op==='enable'||a.op==='disable') { if(r.status!=='awaiting-user')return false; }
  else if (r.status!==(a.op==='list'?'cached':a.op==='refresh'?'fresh':a.op==='check-updates'?'checked':'shown')) return false;
  if ('source' in a) return exact(r.selection,'source') && r.selection.source===a.source && r.catalog.packages.filter(p=>p.source===a.source).length===1;
  if ('path' in a) {
    const rows=[...r.catalog.own,...r.catalog.builtIn,...r.catalog.packages.flatMap(p=>p.extensions)].filter(e=>e.path===a.path);
    return exact(r.selection,'path') && r.selection.path===a.path && rows.length===1;
  }
  return r.selection===null && (a.op!=='check-updates'||(!r.catalog.updates.checking&&r.catalog.updates.checkedAt!==null));
}
export function isExtensionsDriveView(v) {
  if (!exact(v,'screen','revision','visible','focus','overlay','overlayStack','selection','extensionsDrive') || v.screen!=='extensions' || !Number.isSafeInteger(v.revision) || v.revision<0 || v.visible!==true || v.focus!==null || v.overlay!==null || !Array.isArray(v.overlayStack) || v.overlayStack.length!==0 || v.selection!==null) return false;
  const r=v.extensionsDrive;
  return matches({kind:'extensions-drive',op:r?.op,...r?.selection},r);
}
export function matchesExtensionsDrive(a,v) { return isExtensionsDriveView(v) && matches(a,v.extensionsDrive); }
