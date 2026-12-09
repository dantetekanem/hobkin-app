const name = v => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(v);
const pairing = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const exact = (v, ...keys) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

export function isComputeRemoveAction(a) {
  return exact(a, 'kind', 'op', 'name', 'pairing') && a.kind === 'compute-remove' && ['open', 'cancel'].includes(a.op) && name(a.name) && pairing(a.pairing);
}

export function parseComputeRemove(args) {
  const words = [...args];
  const machine = words.shift();
  const flag = words.shift(), id = words.shift();
  let json = false, op = 'open';
  for (const word of words) {
    if (word === '--json' && !json) json = true;
    else if (word === '--cancel' && op === 'open') op = 'cancel';
    else throw Error('Usage: hobkin open compute-remove NAME --pairing ID [--cancel] [--json]');
  }
  const action = { kind: 'compute-remove', op, name: machine, pairing: id };
  if (flag !== '--pairing' || !isComputeRemoveAction(action)) throw Error('Usage: hobkin open compute-remove NAME --pairing ID [--cancel] [--json]');
  return { action, json };
}

export function isComputeRemoveView(v) {
  if (!exact(v, 'screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'computeRemove') || v.screen !== 'settings' || !Number.isSafeInteger(v.revision) || v.revision < 0 || v.visible !== true || v.focus !== null || v.overlay !== null || v.selection !== null) return false;
  const r = v.computeRemove;
  return exact(r, 'status', 'name', 'pairing') && name(r.name) && pairing(r.pairing) && ['awaiting-user', 'cancelled'].includes(r.status);
}

export function matchesComputeRemove(a, v) {
  return isComputeRemoveAction(a) && isComputeRemoveView(v) && v.computeRemove.name === a.name && v.computeRemove.pairing === a.pairing && v.computeRemove.status === (a.op === 'open' ? 'awaiting-user' : 'cancelled');
}
