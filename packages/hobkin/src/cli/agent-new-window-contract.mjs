export const AGENT_NEW_USAGE = 'open agent-new [--cancel] [--json] [--home directory]';

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v, keys) => record(v) && Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));

export function isAgentNewAction(v) {
  return exact(v, ['kind', 'op']) && v.kind === 'agent-new-window' && (v.op === 'open' || v.op === 'cancel');
}

export function isAgentNewReceipt(v) {
  return exact(v, ['status']) && (v.status === 'open' || v.status === 'cancelled');
}

export function parseAgentNewArgs(args) {
  const words = [...args];
  let cancel = false, json = false;
  while (words.length) {
    const flag = words.shift();
    if (flag === '--cancel' && !cancel) cancel = true;
    else if (flag === '--json' && !json) json = true;
    else throw Error(`Usage: hobkin ${AGENT_NEW_USAGE}`);
  }
  return { action: { kind: 'agent-new-window', op: cancel ? 'cancel' : 'open' }, json };
}

export function matchesAgentNewWindow(action, view) {
  if (!isAgentNewAction(action) || !record(view) || !isAgentNewReceipt(view.agentNewWindow)) return false;
  const expected = action.op === 'cancel' ? 'cancelled' : 'open';
  const expectedOverlay = action.op === 'cancel' ? null : 'dialog';
  const expectedStack = action.op === 'cancel' ? 0 : 1;
  return exact(view, ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'agentNewWindow'])
    && typeof view.screen === 'string' && view.screen.length > 0
    && Number.isSafeInteger(view.revision) && view.revision >= 0
    && view.visible === true && view.focus === null && view.selection === null
    && view.overlay === expectedOverlay && Array.isArray(view.overlayStack) && view.overlayStack.length === expectedStack
    && (expectedStack === 0 || view.overlayStack[0] === 'dialog')
    && view.agentNewWindow.status === expected;
}

export function isAgentNewView(view) {
  if (!record(view) || !isAgentNewReceipt(view.agentNewWindow)) return false;
  return matchesAgentNewWindow({ kind: 'agent-new-window', op: view.agentNewWindow.status === 'cancelled' ? 'cancel' : 'open' }, view);
}
