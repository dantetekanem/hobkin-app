import { isReportWindowId } from './report-window-contract.mjs';
import { isRoutineHandoff } from './routine-outcome-contract.mjs';
import { isRoutineDefinitionAction, matchesRoutineDefinitionReceipt } from './routine-definition-contract.mjs';
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const id = v => typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(v);
const controls = ['run','enable','disable'];
const regions = ['schedule','prompt','history','latest-report','scratch-memory','warm-memory','compiled-memory'];
const browse = ['row','timeline','sky'];
const operations = ['inspect',...controls,...regions,...browse];
const groups = ['daily','weekly','monthly','once','annual'];
const viewOps = ['view','group-expand','group-collapse'];
const views = ['all','week'];
const groupRef = ref => groups.some(group=>ref===`routine-group-${group}`);
export const ROUTINE_WINDOW_HELP = 'routines inspect|schedule|prompt|history|latest-report|scratch-memory|warm-memory|compiled-memory|run|enable|disable ID [--json] (open routine ID first; Run/Enable/Disable require your click) | routines row|timeline|sky ID [--json] (visible list/sky, unique target only) | routines view [all|week] [--json] | routines group REF expand|collapse [--json]';
export function isRoutineWindowAction(action) {
  return exact(action,['kind','op','id']) && action.kind === 'routine-window' && (operations.includes(action.op) && id(action.id) || action.op==='view' && (action.id===null || views.includes(action.id)) || ['group-expand','group-collapse'].includes(action.op) && groupRef(action.id));
}
export function parseRoutineWindowArgs(args) {
  const words = [...args]; const json = words.at(-1) === '--json'; if (json) words.pop();
  const action = words[0]==='view' && words.length<=2 ? {kind:'routine-window',op:'view',id:words[1]??null} : words[0]==='group' && words.length===3 ? {kind:'routine-window',op:`group-${words[2]}`,id:words[1]} : words.length===2 && !viewOps.includes(words[0]) ? {kind:'routine-window',op:words[0],id:words[1]} : null;
  if(!isRoutineWindowAction(action)) throw Error(`Usage: hobkin ${ROUTINE_WINDOW_HELP}`);
  return {action,json};
}
const validTime = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v));
export function isRoutineWindowReceipt(v) {
  if (viewOps.includes(v?.op)) {
    return exact(v,['id','op','status','view','groups']) && isRoutineWindowAction({kind:'routine-window',op:v.op,id:v.id}) && v.status==='read-only' && views.includes(v.view) && Array.isArray(v.groups) && v.groups.length<=groups.length && (v.view==='all'||v.groups.length===0) && v.groups.every(row=>exact(row,['ref','group','expanded'])&&groups.includes(row.group)&&row.ref===`routine-group-${row.group}`&&typeof row.expanded==='boolean') && new Set(v.groups.map(row=>row.ref)).size===v.groups.length && new Set(v.groups.map(row=>row.group)).size===v.groups.length;
  }
  return exact(v,v?.op==='latest-report'?['id','op','status','enabled','occurrences','reportId']:controls.includes(v?.op)&&Object.hasOwn(v,'handoff')?['id','op','status','enabled','occurrences','handoff']:['id','op','status','enabled','occurrences']) && (!Object.hasOwn(v,'handoff')||isRoutineHandoff(v.handoff)) && (v.op!=='latest-report'||v.reportId===null||isReportWindowId(v.reportId)) && id(v.id) && operations.includes(v.op) && v.status === (controls.includes(v.op) ? 'requires your click' : 'read-only') && typeof v.enabled === 'boolean' && Array.isArray(v.occurrences) && v.occurrences.length <= 3 && (!browse.includes(v.op) || v.occurrences.length===0) && v.occurrences.every(validTime) && new Set(v.occurrences).size === v.occurrences.length;
}
export function matchesRoutineWindowReceipt(action,v) {
  return isRoutineWindowAction(action) && isRoutineWindowReceipt(v) && action.id === v.id && action.op === v.op && (action.op !== 'enable' || !v.enabled) && (action.op !== 'disable' || v.enabled) && (action.op!=='view'||action.id===null||v.view===action.id) && (!['group-expand','group-collapse'].includes(action.op)||v.view==='all'&&v.groups.some(row=>row.ref===action.id&&row.expanded===(action.op==='group-expand')));
}
export function routineReceiptView(action, view) {
  const definition = isRoutineDefinitionAction(action);
  const field = definition ? 'routineDefinition' : 'routineWindow';
  return exact(view,['screen','revision','visible','focus','overlay','selection','overlayStack',field]) && view.screen === 'routines' && Number.isSafeInteger(view.revision) && view.revision >= 0 && view.visible === true && view.focus === null && view.overlay === null && view.selection === null && Array.isArray(view.overlayStack) && !view.overlayStack.length && (definition ? matchesRoutineDefinitionReceipt(action,view[field]) : matchesRoutineWindowReceipt(action,view[field]));
}
export function isRoutineReceiptView(view) {
  if (!object(view)) return false;
  const r = view.routineWindow ?? view.routineDefinition;
  if (!object(r)) return false;
  return routineReceiptView(view.routineWindow ? {kind:'routine-window',op:r.op,id:r.id} : {kind:'routine-definition',op:r.op,...(r.op === 'draft' ? {} : {id:r.id})},view);
}
