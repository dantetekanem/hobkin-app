import { isProjectWindowReceipt, matchesProjectWindowReceipt } from './project-window-contract.mjs';
export function projectWindowScreen(receipt) {
  return receipt.screen === 'project' || receipt.island && !receipt.worker ? 'project' : receipt.worker ? 'agent' : 'world';
}
export function isProjectWindowView(v) {
  return !!v && typeof v === 'object' && Object.keys(v).length === 8 && ['screen','revision','visible','focus','overlay','selection','overlayStack','projectWindow'].every(k=>Object.hasOwn(v,k)) && isProjectWindowReceipt(v.projectWindow) && v.screen===projectWindowScreen(v.projectWindow) && Number.isSafeInteger(v.revision) && v.revision>=0 && v.visible===true && v.focus===(v.projectWindow.handoff?'screen':null) && v.overlay===null && v.selection===null && Array.isArray(v.overlayStack) && v.overlayStack.length===0;
}
export function projectWindowView(action,view,token) {
  if(!isProjectWindowView(view)||!matchesProjectWindowReceipt(action,view.projectWindow)||JSON.stringify(view).includes(token)) throw Error('Invalid Project window receipt.');
  return view;
}
