import { isGoalWindowReceipt, matchesGoalWindowReceipt } from './goal-window-contract.mjs';
export function isGoalWindowView(v) {
  return !!v && typeof v==='object' && Object.keys(v).length===8 && ['screen','revision','visible','focus','overlay','selection','overlayStack','goalWindow'].every(k=>Object.hasOwn(v,k)) && isGoalWindowReceipt(v.goalWindow) && v.screen===(v.goalWindow.planner?'agent':'project') && Number.isSafeInteger(v.revision) && v.revision>=0 && v.visible===true && v.focus===null && v.overlay===null && v.selection===null && Array.isArray(v.overlayStack) && v.overlayStack.length===0;
}
export function goalWindowView(action,view,token) { if(!isGoalWindowView(view)||!matchesGoalWindowReceipt(action,view.goalWindow)||JSON.stringify(view).includes(token)) throw Error('Invalid Goal window receipt.'); return view; }
