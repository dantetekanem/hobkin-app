const name = v => typeof v === 'string' && /^hobkin-backup-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(-before-restore)?\.zip$/.test(v);
const identity = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const exact = (v, ...keys) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
export function isBackupWindowAction(a) {
  return exact(a,'kind','op','name','identity') && a.kind === 'backup-window' && ['open','cancel'].includes(a.op) && name(a.name) && identity(a.identity);
}
export function parseBackupWindow(args) {
  const words = [...args]; const name = words.shift();
  const flag = words.shift(), identity = words.shift();
  let json = false, op = 'open';
  for (const word of words) {
    if (word === '--json' && !json) json = true;
    else if (word === '--cancel' && op === 'open') op = 'cancel';
    else throw Error('Usage: hobkin open backup NAME --identity ID [--cancel] [--json]');
  }
  const action = {kind:'backup-window',op,name,identity};
  if (flag !== '--identity' || !isBackupWindowAction(action)) throw Error('Usage: hobkin open backup NAME --identity ID [--cancel] [--json]');
  return {action,json};
}
export function isBackupWindowView(v) {
  if (!exact(v,'screen','revision','visible','focus','overlay','selection','backupWindow') || v.screen !== 'settings' || !Number.isSafeInteger(v.revision) || v.revision < 0 || v.visible !== true || v.focus !== null || v.selection !== null) return false;
  const r = v.backupWindow;
  return exact(r,'status','name','identity') && name(r.name) && identity(r.identity) && (r.status === 'awaiting-user' && v.overlay === 'dialog' || r.status === 'cancelled' && v.overlay === null);
}
export function matchesBackupWindow(a,v) {
  return isBackupWindowAction(a) && isBackupWindowView(v) && v.backupWindow.name === a.name && v.backupWindow.identity === a.identity && v.backupWindow.status === (a.op === 'open' ? 'awaiting-user' : 'cancelled');
}
