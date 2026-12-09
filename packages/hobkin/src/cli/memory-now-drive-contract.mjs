const exact = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const text = value => typeof value === 'string' && value.length <= 200 && !!value.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const revision = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const row = value => Number.isInteger(value) && value >= 1 && value <= 20;
const receipt = value => typeof value === 'string' && /^now-[0-9a-f-]{36}$/.test(value);
export const MEMORY_NOW_DRIVE_HELP = 'memory now show | memory now add --version REV TEXT | memory now edit --version REV --row N TEXT | memory now remove --version REV --row N | memory now undo RECEIPT (each supports --json)';

export function isMemoryNowDriveAction(a) {
  if (a?.kind !== 'memory-now-drive') return false;
  switch (a.op) {
    case 'show': return exact(a, ['kind', 'op']);
    case 'add': return exact(a, ['kind', 'op', 'version', 'text']) && revision(a.version) && text(a.text);
    case 'edit': return exact(a, ['kind', 'op', 'version', 'row', 'text']) && revision(a.version) && row(a.row) && text(a.text);
    case 'remove': return exact(a, ['kind', 'op', 'version', 'row']) && revision(a.version) && row(a.row);
    case 'undo': return exact(a, ['kind', 'op', 'receipt']) && receipt(a.receipt);
    default: return false;
  }
}

export function parseMemoryNowDrive(command, args) {
  if (command !== 'memory' || args[0] !== 'now') return undefined;
  const words = args.slice(1), json = words.at(-1) === '--json';
  if (json) words.pop();
  if (words.length === 1 && words[0] === '--help') return { help: true };
  const [op, ...rest] = words;
  let action = { kind: 'memory-now-drive', op };
  if (op === 'show' && rest.length === 0) {}
  else if (op === 'undo' && rest.length === 1) action = { ...action, receipt: rest[0] };
  else if (op === 'add' && rest.length === 3 && rest[0] === '--version') action = { ...action, version: rest[1], text: rest[2] };
  else if (['edit', 'remove'].includes(op) && rest.length === (op === 'edit' ? 5 : 4) && rest[0] === '--version' && rest[2] === '--row' && /^\d+$/.test(rest[3])) action = { ...action, version: rest[1], row: Number(rest[3]), ...(op === 'edit' && { text: rest[4] }) };
  else throw Error(`Usage: hobkin ${MEMORY_NOW_DRIVE_HELP}`);
  if (!isMemoryNowDriveAction(action)) throw Error(`Usage: hobkin ${MEMORY_NOW_DRIVE_HELP}`);
  return { action, json };
}

function list(r) {
  return revision(r.version) && Array.isArray(r.rows) && r.rows.length <= 20 && r.rows.every((entry, index) => exact(entry, ['row', 'text']) && entry.row === index + 1 && text(entry.text));
}
function validReceipt(r) {
  if (r?.op === 'show') return (exact(r, ['op', 'status', 'version', 'rows']) || exact(r, ['op', 'status', 'version', 'rows', 'receipt']) && receipt(r.receipt)) && r.status === 'shown' && list(r);
  if (!['add', 'edit', 'remove', 'undo'].includes(r?.op)) return false;
  return exact(r, ['op', 'status']) && r.status === 'awaiting-user';
}
export function isMemoryNowDriveView(v) {
  return exact(v, ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'memoryNowDrive']) && v.screen === 'memory' && Number.isSafeInteger(v.revision) && v.revision >= 0 && v.visible === true && v.focus === null && v.overlay === null && v.selection === null && Array.isArray(v.overlayStack) && v.overlayStack.length === 0 && validReceipt(v.memoryNowDrive);
}
export function matchesMemoryNowDrive(a, v) {
  return isMemoryNowDriveAction(a) && isMemoryNowDriveView(v) && v.memoryNowDrive.op === a.op;
}
