export const MCP_WINDOW_USAGE = 'open integrations --server NAME [--close | --remove [--cancel]] [--json] [--home directory]';

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v, keys) => record(v) && Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
const safeName = v => typeof v === 'string' && /^(?!-)[A-Za-z0-9_-]{1,120}$/.test(v);

export function isMcpWindowAction(v) {
  return exact(v, ['kind', 'op', 'server']) && v.kind === 'mcp-window'
    && ['open', 'close', 'remove-arm', 'remove-cancel'].includes(v.op) && safeName(v.server);
}

export function isMcpWindowReceipt(v) {
  return exact(v, ['server', 'status']) && safeName(v.server)
    && ['open', 'closed', 'remove-armed', 'remove-cancelled'].includes(v.status);
}

export function parseMcpWindowArgs(args) {
  const words = [...args];
  let server, close = false, remove = false, cancel = false, json = false;
  while (words.length) {
    const flag = words.shift();
    if (flag === '--server' && server === undefined) server = words.shift();
    else if (flag === '--close' && !close) close = true;
    else if (flag === '--remove' && !remove) remove = true;
    else if (flag === '--cancel' && !cancel) cancel = true;
    else if (flag === '--json' && !json) json = true;
    else throw Error(`Usage: hobkin ${MCP_WINDOW_USAGE}`);
  }
  if (!safeName(server) || (close && (remove || cancel)) || (cancel && !remove)) {
    throw Error(`Usage: hobkin ${MCP_WINDOW_USAGE}`);
  }
  const op = close ? 'close' : remove ? (cancel ? 'remove-cancel' : 'remove-arm') : 'open';
  return { action: { kind: 'mcp-window', op, server }, json };
}

export function matchesMcpWindow(action, view) {
  if (!isMcpWindowAction(action) || !record(view) || !isMcpWindowReceipt(view.mcpWindow)) return false;
  const expected = { open: 'open', close: 'closed', 'remove-arm': 'remove-armed', 'remove-cancel': 'remove-cancelled' }[action.op];
  const expectDetail = action.op !== 'close';
  return exact(view, ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'mcpWindow'])
    && view.screen === 'integrations' && Number.isSafeInteger(view.revision) && view.revision >= 0
    && view.visible === true && view.focus === null && view.selection === null
    && view.overlay === (expectDetail ? 'detail' : null)
    && Array.isArray(view.overlayStack) && view.overlayStack.length === (expectDetail ? 1 : 0)
    && (!expectDetail || view.overlayStack[0] === 'detail')
    && view.mcpWindow.server === action.server && view.mcpWindow.status === expected;
}

export function isMcpWindowView(view) {
  if (!record(view) || !isMcpWindowReceipt(view.mcpWindow)) return false;
  const op = { open: 'open', closed: 'close', 'remove-armed': 'remove-arm', 'remove-cancelled': 'remove-cancel' }[view.mcpWindow.status];
  return matchesMcpWindow({ kind: 'mcp-window', op, server: view.mcpWindow.server }, view);
}
