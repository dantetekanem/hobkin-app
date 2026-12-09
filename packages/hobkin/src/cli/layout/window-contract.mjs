// Shared by the public CLI, host and owner window. Nothing here interprets DOM selectors or runs commands.
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const shape = (v, ...keys) => record(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const width = v => integer(v, 360, 720);
const uuid = v => typeof v === 'string' && v.length === 36 && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const agent = v => typeof v === 'string' && !/\s/.test(v) && /^(?:job|durable):[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const sides = ['left', 'right', 'top', 'bottom'];
const indexes = v => (v.line === null || integer(v.line, 0, 2)) && integer(v.after, 0, 1);
const operations = { ui: ['show', 'resize', 'reset'], agents: ['join', 'move', 'swap', 'separate', 'focus'] };

export function isUiDriveLayoutAction(v) {
  if (!record(v) || v.kind !== 'layout') return false;
  if (v.op === 'show') return shape(v, 'kind', 'op');
  if (!uuid(v.ref)) return false;
  const fields = (...extra) => shape(v, 'kind', 'op', 'ref', ...extra);
  switch (v.op) {
    case 'focus': case 'separate': return fields('agent') && agent(v.agent);
    case 'move': case 'join': case 'swap': {
      if (!agent(v.agent) || !agent(v.target) || v.agent === v.target) return false;
      return v.op === 'swap' ? fields('agent', 'target') : fields('agent', 'target', 'side') && sides.includes(v.side);
    }
    case 'resize': case 'reset': {
      if (v.target === 'conversation') return v.op === 'resize' ? fields('target', 'width') && width(v.width) : fields('target');
      if (v.target !== 'grid' || !indexes(v)) return false;
      return v.op === 'reset' ? fields('target', 'line', 'after') : fields('target', 'line', 'after', 'direction') && ['less', 'more'].includes(v.direction);
    }
    default: return false;
  }
}

const paneFields = ['left', 'top', 'width', 'height'];
const divider = v => shape(v, 'line', 'after', 'axis', 'position') && indexes(v) && ['row', 'column'].includes(v.axis) && integer(v.position, 0, 100);
const atDivider = (receipt, {line, after}) => receipt.dividers.find(d => d.line === line && d.after === after);
const atPane = (receipt, handle) => receipt.panes.find(p => p.agent === handle);
const equalRect = (a, b) => a && b && paneFields.every(key => a[key] === b[key]);
const overlap = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

export function isLayoutReceipt(v) {
  if (!shape(v, 'ref', 'action', 'panes', 'focusedAgent', 'conversationWidth', 'dividers') || !uuid(v.ref) || !isUiDriveLayoutAction(v.action) || v.action.ref === v.ref) return false;
  if (!Array.isArray(v.panes) || v.panes.length > 6 || !Array.isArray(v.dividers) || v.dividers.length !== Math.max(0, v.panes.length - 1)) return false;
  if (v.conversationWidth !== null && !width(v.conversationWidth) || !v.panes.length && v.conversationWidth === null) return false;
  for (const [index, p] of v.panes.entries()) {
    if (!shape(p, 'agent', ...paneFields) || !agent(p.agent) || !integer(p.left, 0, 65535) || !integer(p.top, 0, 65535) || !integer(p.width, 1, 65535) || !integer(p.height, 1, 65535)) return false;
    if (v.panes.slice(0, index).some(other => other.agent === p.agent || overlap(other, p))) return false;
  }
  if (v.focusedAgent !== null && !atPane(v, v.focusedAgent)) return false;
  if (!v.dividers.every(divider)) return false;
  if (v.panes.length <= 1) return !v.dividers.length;
  // A horizontal cut crosses at most three tiles, and a vertical cut at most two.
  for (const p of v.panes) {
    if (v.panes.filter(q => q.top <= p.top && p.top < q.top + q.height).length > 3
        || v.panes.filter(q => q.left <= p.left && p.left < q.left + q.width).length > 2) return false;
  }
  // Native grids have at least two outer lines. Dividers identify contiguous gaps
  // in those lines (or inside one such line), never a missing or foreign gap.
  const outer = v.dividers.filter(d => d.line === null), axis = outer[0]?.axis;
  if (!outer.length || outer.length > (axis === 'row' ? 2 : 1)) return false;
  return v.dividers.every(d => {
    const peers = v.dividers.filter(other => other.line === d.line);
    return d.after < peers.length && peers.filter(other => other.after === d.after).length === 1
      && (d.line === null ? d.axis === axis : d.line <= outer.length && d.axis !== axis && peers.length <= (axis === 'row' ? 1 : 2));
  });
}

/** Check the exact request and observed result, not just a generic acknowledgment for the family. */
export function matchesLayoutReceipt(action, v) {
  if (!isUiDriveLayoutAction(action) || !isLayoutReceipt(v) || !Object.keys(action).every(k => action[k] === v.action[k])) return false;
  const p = atPane(v, action.agent), target = atPane(v, action.target);
  switch (action.op) {
    case 'show': return true;
    case 'focus': return v.focusedAgent === action.agent;
    case 'separate': return !p && v.panes.length > 0;
    case 'swap': return !!p && !!target && v.focusedAgent === action.agent;
    case 'join': case 'move':
      if (!p || !target || v.focusedAgent !== action.agent) return false;
      switch (action.side) {
        case 'left': return p.left + p.width <= target.left;
        case 'right': return target.left + target.width <= p.left;
        case 'top': return p.top + p.height <= target.top;
        case 'bottom': return target.top + target.height <= p.top;
      }
      return false;
    case 'resize': case 'reset':
      if (action.target === 'conversation') return v.conversationWidth === (action.op === 'reset' ? 460 : action.width);
      const d = atDivider(v, action);
      return !!d && (action.op !== 'reset' || d.position === 50);
  }
}

/** Before dispatch the host knows the exact previously attested layout of this seat. The window
 * must independently compare its current owners, membership, selection and rendered layout. */
export function canApplyLayout(action, before) {
  if (action.op === 'show') return true;
  if (!before || before.ref !== action.ref) return false;
  const present = !!atPane(before, action.agent), target = !!atPane(before, action.target);
  switch (action.op) {
    case 'join': return !present && target && before.panes.length < 6;
    case 'move': case 'swap': return present && target;
    case 'separate': return present && before.panes.length > 1;
    case 'focus': return present;
    case 'resize': case 'reset': return action.target === 'conversation' ? before.conversationWidth !== null : !!atDivider(before, action);
  }
}

/** Require the intended set of agents after a mutation. A handy-looking receipt from another
 * pane, a no-op swap, or a nudge in the opposite direction cannot establish this result. */
export function matchesLayoutChange(action, before, after) {
  if (!matchesLayoutReceipt(action, after)) return false;
  if (action.op === 'show') return true;
  if (!canApplyLayout(action, before)) return false;
  const expected = new Set(before.panes.map(p => p.agent));
  if (action.op === 'join') expected.add(action.agent);
  if (action.op === 'separate') expected.delete(action.agent);
  if (after.panes.length !== expected.size || after.panes.some(p => !expected.has(p.agent))) return false;
  if (action.op === 'move') return before.panes.some(p => !equalRect(p, atPane(after, p.agent)));
  if (action.op === 'swap') return equalRect(atPane(before, action.agent), atPane(after, action.target)) && equalRect(atPane(before, action.target), atPane(after, action.agent));
  if (action.op === 'focus') return before.panes.every(p => equalRect(p, atPane(after, p.agent)));
  if (action.op === 'resize' && action.target === 'grid') {
    const prev = atDivider(before, action), next = atDivider(after, action);
    return prev.axis === next.axis && (action.direction === 'more' ? next.position > prev.position : next.position < prev.position);
  }
  return true;
}

export function isUiDriveLayoutView(v) {
  return shape(v, 'screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'layout') && v.screen === 'layout' && v.visible === true && v.focus === null && v.overlay === null && v.selection === null && integer(v.revision, 0, Number.MAX_SAFE_INTEGER) && isLayoutReceipt(v.layout);
}
export function projectLayoutWindowView(action, view, token) {
  if (!isUiDriveLayoutView(view) || !matchesLayoutReceipt(action, view.layout) || (token && JSON.stringify(view).includes(token))) throw Error('Invalid UI layout receipt from Hobkin host.');
  return view;
}

export const LAYOUT_HELP = `  ui layout show [--json]  read the visible layout and its ref (no focus change)
  ui layout resize conversation WIDTH | reset conversation  set width (360–720 px) or restore 460
  ui layout resize grid LINE AFTER less|more | reset grid LINE AFTER  nudge or equalize a visible divider
    LINE is outer or a zero-based line index; AFTER is a zero-based index in that line.
  agents layout join|move AGENT TARGET left|right|top|bottom  join from outside or move a shown pane
  agents layout swap AGENT TARGET | separate AGENT | focus AGENT  arrange shown panes, never end a job
    Use job:ID or durable:ID. Every change requires --ref REF from the current layout; no automatic retry.
`;
export function parseLayoutArgs(command, args) {
  const words = [...args], op = words.shift();
  const invalid = () => { throw Error(`Invalid ${command} layout command. Run hobkin ${command} layout --help.`); };
  if (!Object.hasOwn(operations, command) || !operations[command].includes(op)) invalid();
  const number = () => { const word = words.shift(); return typeof word === 'string' && /^(0|[1-9][0-9]{0,2})$/.test(word) && !/\s/.test(word) ? Number(word) : NaN; };
  const action = {kind:'layout', op};
  if (op === 'resize' || op === 'reset') {
    action.target = words.shift();
    if (action.target === 'conversation' && op === 'resize') action.width = number();
    else if (action.target === 'grid') {
      if (words[0] === 'outer') { words.shift(); action.line = null; } else action.line = number();
      action.after = number();
      if (op === 'resize') action.direction = words.shift();
    }
  } else if (op !== 'show') {
    action.agent = words.shift();
    if (['join','move','swap'].includes(op)) action.target = words.shift();
    if (op === 'join' || op === 'move') action.side = words.shift();
  }
  let json = false;
  while (words.length) {
    const flag = words.shift();
    if (flag === '--json' && !json) json = true;
    else if (flag === '--ref' && !Object.hasOwn(action, 'ref')) action.ref = words.shift();
    else invalid();
  }
  if (!isUiDriveLayoutAction(action)) invalid();
  return {action, json};
}

export function formatLayout(layout) {
  const lines = [`Layout ref: ${layout.ref}`, `Conversation: ${layout.conversationWidth === null ? 'not observed' : `${layout.conversationWidth} px`}`];
  for (const p of layout.panes) lines.push(`${p.agent}${p.agent === layout.focusedAgent ? ' (focused)' : ''}  ${p.left},${p.top}  ${p.width}×${p.height}`);
  for (const d of layout.dividers) lines.push(`Divider ${d.line ?? 'outer'} ${d.after}: ${d.axis} ${d.position}%`);
  return lines.join('\n');
}
