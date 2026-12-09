// Closed navigation-only contract. No selectors, write commands, arbitrary links or host actions.
import { isYoloChoiceAction, isYoloChoiceReceipt } from './yolo-choice-contract.mjs';
export const YOLO_RULE_KEYS = Object.freeze(['testsPass','wayBackKnown','noModelBreaks','brokenModelFixMayMerge','holdAfterRegression','mergePulls','mergeWhenChecksUnlisted','lowestRate','floorCoverage','floorProof','floorSafety','floorVisibility','floorRollback','kinds','mostLines','mostAreas','deletedTestsMayMerge','oneWayUndoMayMerge','earlierBranchesMayMerge','leftNoteMayMerge','askPaths','mergesAPass','reviewPulls','keptCurrent','tries']);
const globalOnly = ['reviewPulls','keptCurrent','tries'];
const keys = (v, list) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === list.length && list.every(k => Object.hasOwn(v,k));
const slug = v => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(v) && v.length <= 60 && (!v.endsWith('-') || v.length === 60);
const scope = v => v === null || slug(v);
const ruleValue = v => v === null || typeof v === 'boolean' || typeof v === 'string' || Number.isFinite(v) || Array.isArray(v) && v.every(x=>typeof x==='string');
const date = v => v === null || typeof v === 'string' && Number.isFinite(Date.parse(v));
export function isYoloWindowAction(v) {
  return isYoloChoiceAction(v) || (keys(v,['kind','project','rule']) && v.kind==='open-yolo' && scope(v.project) && YOLO_RULE_KEYS.includes(v.rule) && (!v.project || !globalOnly.includes(v.rule))) || (keys(v,['kind','project','readiness']) && v.kind==='open-yolo' && slug(v.project) && v.readiness===true) || (keys(v,['kind','project']) && v.kind==='open-yolo' && slug(v.project));
}
export function parseOpenYoloArgs(args) {
  const invalid=()=>{throw Error('Use open yolo [--project SLUG] [--readiness | --rule KEY | --inspect | --follow REF] [--json].')};
  const remaining=[...args], action={kind:'open-yolo'}; let json=false;
  while(remaining.length){const flag=remaining.shift();if(flag==='--json'&&!json){json=true;continue;}if(flag==='--readiness'&&!Object.hasOwn(action,'readiness')){action.readiness=true;continue;}if(flag==='--inspect'&&!Object.hasOwn(action,'inspect')){action.inspect=true;continue;}const name=flag==='--project'?'project':flag==='--rule'?'rule':flag==='--follow'?'follow':null;if(!name||Object.hasOwn(action,name)||!remaining.length)invalid();action[name]=remaining.shift();}
  if(Object.keys(action).length===1)return {action:{kind:'open',screen:'yolo'},json};
  if((action.rule || action.inspect || action.follow)&&!Object.hasOwn(action,'project'))action.project=null;
  if(!isYoloWindowAction(action))invalid();return {action,json};
}
export function isYoloWindowView(v) {
  if(!keys(v,['screen','revision','visible','focus','overlay','overlayStack','selection','yolo'])||!Number.isSafeInteger(v.revision)||v.revision<0||v.visible!==true||v.focus!==null||v.selection!==null||!Array.isArray(v.overlayStack))return false;
  const r=v.yolo;
  if(isYoloChoiceReceipt(r,v.screen))return v.overlay===null && !v.overlayStack.length;
  if(v.screen!=='yolo')return false;
  if(keys(r,['project','rule','source','value']))return v.overlay==='dialog'&&v.overlayStack.length===1&&v.overlayStack[0]==='dialog'&&scope(r.project)&&YOLO_RULE_KEYS.includes(r.rule)&&(!r.project?r.source==='global':!globalOnly.includes(r.rule)&&['inherited','override'].includes(r.source))&&ruleValue(r.value);
  if(v.overlay!==null||v.overlayStack.length)return false;
  if(keys(r,['project','readiness','checkedAt','ready','parts']))return slug(r.project)&&r.readiness===true&&date(r.checkedAt)&&typeof r.ready==='boolean'&&Array.isArray(r.parts)&&r.parts.every(p=>keys(p,['name','state'])&&typeof p.name==='string'&&['done','pr','user','doing','todo'].includes(p.state));
  return keys(r,['project'])&&slug(r.project);
}
export function matchesYoloWindow(action,view){
  return isYoloWindowAction(action) && isYoloWindowView(view) && action.project===view.yolo.project &&
    ['rule','readiness','inspect','follow'].every(key=>action[key]===view.yolo[key]);
}
export function projectYoloWindowView(action,view,token){if(!matchesYoloWindow(action,view)||token&&JSON.stringify(view).includes(token))throw Error('Invalid YOLO window receipt from Hobkin host.');return view;}
