import { isRoutineHandoff } from './routine-outcome-contract.mjs';
const identifier = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(value);
const diagnostic = value => typeof value === 'string' && /^broken:[a-f0-9]{64}$/.test(value);
const template = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 128;
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export function isRoutineDefinitionAction(value) {
  if (value?.kind !== 'routine-definition') return false;
  if (value.op === 'draft') return exact(value, ['kind', 'op']);
  return exact(value, ['kind', 'op', 'id']) && (value.op === 'template' ? template(value.id) : value.op === 'repair' ? diagnostic(value.id) : ['delete', 'confirm', 'cancel'].includes(value.op) && identifier(value.id));
}
export const ROUTINE_DEFINITION_HELP = 'routines draft [--template ID|--repair ID] | routines delete ID [--confirm|--cancel] [--json]';
export function parseRoutineDefinitionArgs(args) {
  const words = [...args];
  const json = words.at(-1) === '--json';
  if (json) words.pop();
  const [op, arg, value] = words;
  const fail = () => { throw Error(`Usage: hobkin ${ROUTINE_DEFINITION_HELP}`); };
  let action;
  if (op === 'draft') {
    if (words.length === 1) action = { kind: 'routine-definition', op: 'draft' };
    else if (words.length === 3 && ['--template','--repair'].includes(arg)) action = { kind: 'routine-definition', op: arg.slice(2), id: value };
  } else if (op === 'delete' && (words.length === 2 || words.length === 3 && ['--confirm','--cancel'].includes(value))) action = { kind: 'routine-definition', op: value ? value.slice(2) : 'delete', id: arg };
  if (!isRoutineDefinitionAction(action)) fail();
  return { action, json };
}
const status = op => ({ draft: 'unsent', template: 'unsent', repair: 'unsent', delete: 'confirmation-required', confirm: 'human-handoff', cancel: 'cancelled' })[op];
export function matchesRoutineDefinitionReceipt(action, receipt) {
  return isRoutineDefinitionAction(action) && exact(receipt, action.op==='confirm' && Object.hasOwn(receipt??{},'handoff') ? ['op','id','status','handoff'] : ['op','id','status']) && (!Object.hasOwn(receipt,'handoff') || isRoutineHandoff(receipt.handoff)) && receipt.op === action.op && receipt.id === (action.id ?? null) && receipt.status === status(action.op);
}
