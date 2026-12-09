const keys = (value, names) => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key));
const text = (value, max = 512) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const sources = ['source', 'packaged'];
const readiness = ['ready', 'not-ready', 'unsupported', 'busy'];
const updateVersion = value => typeof value === 'string' && /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);
const agentId = value => typeof value === 'string' && /^[0-9a-f]{8}$/.test(value);
const sourceProblems = [null, 'No previous source version lookup is available for this checkout; update status does not perform one.', 'Source lookup is unavailable outside a Git checkout.', 'Source lookup is unavailable in this runtime.', 'The source version lookup found no version.', 'The source version lookup failed; details withheld.'];
const sourceBlockers = [null, 'This source copy has uncommitted changes.', 'This source copy is on a different branch from its origin.', 'This source copy has local commits not on its origin.', 'The source copy may need attention before an update; details withheld.'];
const buildVersion = value => text(value, 128) && (updateVersion(value) || value === 'unknown');

export function isUpdateWindowAction(action) {
  if (action?.kind !== 'update-window') return false;
  if (['status', 'open', 'check', 'restart'].includes(action.op)) return keys(action, ['kind', 'op']);
  return action.op === 'later' && keys(action, ['kind', 'op', 'version']) && updateVersion(action.version);
}

function sourceStateOk(state) {
  if (!keys(state, ['localState', 'localObservedAt', 'previousObservedAt', 'checkedAt', 'current', 'newest', 'available', 'cachedInTheWay', 'problem', 'updaterAgent'])) return false;
  const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
  if (!['clean', 'dirty', 'unknown'].includes(state.localState) || !(state.localObservedAt === null && state.localState === 'unknown' || date(state.localObservedAt)) || !(state.previousObservedAt === null || date(state.previousObservedAt))) return false;
  const safeVersionOrNull = value => value === null || updateVersion(value);
  if (!(state.checkedAt === null || typeof state.checkedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(state.checkedAt) && Number.isFinite(Date.parse(state.checkedAt))) ||
      !safeVersionOrNull(state.current) || !safeVersionOrNull(state.newest) || !(state.available === null || typeof state.available === 'boolean') ||
      !sourceBlockers.includes(state.cachedInTheWay) || !sourceProblems.includes(state.problem)) return false;
  const agent = state.updaterAgent;
  if (!keys(agent, ['id', 'state', 'run']) || !['working', 'waiting', 'missing', 'unknown'].includes(agent.state)) return false;
  if (agent.state === 'unknown') return (agent.id === null || agentId(agent.id)) && agent.run === null;
  if (!agentId(agent.id)) return false;
  if (agent.state === 'missing') return agent.run === null;
  return agent.run === null || text(agent.run, 256);
}

function receiptOk(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || !sources.includes(receipt.source) || !buildVersion(receipt.version)) return false;
  if (receipt.op === 'status') {
    return keys(receipt, ['op', 'source', 'version', 'readiness', 'readyVersion', 'sourceState']) && readiness.includes(receipt.readiness) &&
      (receipt.readiness === 'ready' ? updateVersion(receipt.readyVersion) : receipt.readyVersion === null) &&
      (receipt.source === 'source' ? sourceStateOk(receipt.sourceState) && (receipt.readiness === 'unsupported' || receipt.readiness === 'busy') : receipt.sourceState === null);
  }
  if (receipt.op === 'open') {
    return keys(receipt, ['op', 'source', 'version', 'result', 'target', 'noticeVersion', 'agentId', 'message']) &&
      (receipt.result === 'opened' ? receipt.message === null &&
        (receipt.target === 'notice' && updateVersion(receipt.noticeVersion) && receipt.agentId === null ||
         receipt.target === 'agent' && receipt.noticeVersion === null && agentId(receipt.agentId)) :
        receipt.result === 'human-handoff' && receipt.target === null && receipt.noticeVersion === null && receipt.agentId === null && text(receipt.message));
  }
  if (receipt.op === 'later') {
    return keys(receipt, ['op', 'source', 'version', 'result', 'noticeVersion', 'until']) && receipt.source === 'source' &&
      receipt.result === 'later' && updateVersion(receipt.noticeVersion) && Number.isSafeInteger(receipt.until) && receipt.until > 0;
  }
  if (receipt.op === 'check') {
    return keys(receipt, ['op', 'source', 'version', 'result', 'performed', 'message']) && receipt.result === 'human-handoff' &&
      receipt.performed === false && text(receipt.message) && /not performed/i.test(receipt.message);
  }
  if (receipt.op === 'restart') {
    return keys(receipt, ['op', 'source', 'version', 'result', 'performed', 'readiness', 'readyVersion', 'sourceState', 'message']) &&
      receipt.result === 'human-handoff' && receipt.performed === false && readiness.includes(receipt.readiness) &&
      (receipt.readiness === 'ready' ? updateVersion(receipt.readyVersion) : receipt.readyVersion === null) && text(receipt.message) && /not performed/i.test(receipt.message) &&
      (receipt.source === 'source' ? sourceStateOk(receipt.sourceState) && (receipt.readiness === 'unsupported' || receipt.readiness === 'busy') : receipt.sourceState === null);
  }
  return false;
}

export function isUpdateWindowView(view) {
  return keys(view, ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'update']) && view.screen === 'update' &&
    Number.isSafeInteger(view.revision) && view.revision >= 0 && typeof view.visible === 'boolean' &&
    (['status', 'check', 'restart'].includes(view.update?.op) || view.visible === true) && view.focus === null && view.overlay === null &&
    view.selection === null && receiptOk(view.update);
}

export function matchesUpdateWindowReceipt(action, value) {
  const receipt = value?.screen === 'update' ? value.update : value;
  if (!isUpdateWindowAction(action) || !receiptOk(receipt) || receipt.op !== action.op) return false;
  return action.op !== 'later' || receipt.noticeVersion === action.version;
}

export const UPDATE_HELP = `  update status [--json]  read fresh local source checkout state, previous version lookup and native ready-to-restart state (never checks a provider)\n  update check [--json]  hand off to the human; no provider check is performed\n  update restart [--json]  hand off to the human; read-only readiness only, no restart is performed\n  update later --version VERSION [--json]  put off that exact current source notice for 24 hours\n  open update [--json]  reveal the exact current update notice or known live updater agent; never starts one\n    Local checkout state is fresh, local-only, and independent of the previous version lookup.\n`;

export function parseUpdateWindow(command, args) {
  const words = [...args];
  if (words.length === 1 && ['help', '--help', '-h'].includes(words[0])) return { help: true };
  let json = false;
  if (words.at(-1) === '--json') { words.pop(); json = true; }
  let action;
  if (command === 'open') {
    if (words.length === 1 && words[0] === 'update') action = { kind: 'update-window', op: 'open' };
  } else if (command === 'update') {
    if (words.length === 1 && ['status', 'check', 'restart'].includes(words[0])) action = { kind: 'update-window', op: words[0] };
    else if (words.length === 3 && words[0] === 'later' && words[1] === '--version') action = { kind: 'update-window', op: 'later', version: words[2] };
  }
  if (!isUpdateWindowAction(action)) throw Error('Invalid update operation. Run hobkin update --help.');
  return { action, json };
}
