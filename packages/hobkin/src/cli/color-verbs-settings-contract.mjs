const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const toolName = value => typeof value === 'string' && value === value.trim().toLowerCase() && /^[a-z0-9_][a-z0-9_.:-]{0,99}$/i.test(value);
const color = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const actions = ['thinking','running','working'];
const workingText = value => typeof value === 'string' && value.length <= 4_000;
const statuses = ['pending','unavailable'];

export const COLOR_VERBS_SETTINGS_HELP = 'tool-color set TOOL #RRGGBB | tool-color reset TOOL | tool-color reset-all\n  working-verbs set thinking|running|working TEXT | working-verbs reset (resets all three lists)';

export function isColorVerbsAction(action) {
  switch (action?.kind) {
    case 'tool-color-set': return exact(action,['kind','tool','color']) && toolName(action.tool) && color(action.color);
    case 'tool-color-reset': return exact(action,['kind','tool']) && toolName(action.tool);
    case 'tool-color-reset-all': return exact(action,['kind']);
    case 'working-verbs-set': return exact(action,['kind','action','text']) && actions.includes(action.action) && workingText(action.text);
    case 'working-verbs-reset': return exact(action,['kind']);
    default: return false;
  }
}

/** Main removes its final --json option before passing the scoped arguments here. */
export function parseColorVerbsArgs(noun, args) {
  const words = [...args];
  let action = null;
  if (noun === 'tool-color') {
    if (words.length === 3 && words[0] === 'set') {
      const tool = typeof words[1] === 'string' ? words[1].trim().toLowerCase() : words[1];
      action = {kind:'tool-color-set',tool,color:words[2]};
    } else if (words.length === 2 && words[0] === 'reset') {
      const tool = typeof words[1] === 'string' ? words[1].trim().toLowerCase() : words[1];
      action = {kind:'tool-color-reset',tool};
    } else if (words.length === 1 && words[0] === 'reset-all') action = {kind:'tool-color-reset-all'};
  } else if (noun === 'working-verbs') {
    if (words.length === 3 && words[0] === 'set') action = {kind:'working-verbs-set',action:words[1],text:words[2]};
    else if (words.length === 1 && words[0] === 'reset') action = {kind:'working-verbs-reset'};
  }
  if (!isColorVerbsAction(action)) throw Error(COLOR_VERBS_SETTINGS_HELP);
  return action;
}

export function isColorVerbsReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return false;
  const {status,result,...action} = receipt;
  if (!statuses.includes(status) || !isColorVerbsAction(action)) return false;
  if (status === 'pending' && Object.hasOwn(receipt,'result')) return exact(result,['handoff']) && result.handoff === true && exact(receipt,[...Object.keys(action),'status','result']);
  return !Object.hasOwn(receipt,'result') && exact(receipt,[...Object.keys(action),'status']);
}

export function matchesColorVerbsReceipt(action, receipt) {
  return isColorVerbsAction(action) && isColorVerbsReceipt(receipt) && Object.keys(action).every(key => action[key] === receipt[key]);
}
