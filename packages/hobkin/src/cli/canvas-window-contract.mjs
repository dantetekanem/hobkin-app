export const canvasControls = ['reload','save','close','external','saved-open','fallback','back','forward','release','take'];
export const canvasOwner = v => typeof v === 'string' && /^(?:main|durable:[0-9a-f]{8})$/.test(v);
const revision = v => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
export const handoffControl = v => ['external','saved-open','fallback'].includes(v);
export function isCanvasToolbarAction(a) {
  return canvasOwner(a?.owner) && a.kind === 'canvas-toolbar' && (a.op === 'status' ? exact(a,['kind','op','owner']) : a.op === 'action' && exact(a,['kind','op','owner','control','revision']) && canvasControls.includes(a.control) && revision(a.revision));
}
export function isCanvasToolbarView(v) {
  const c = v?.canvasToolbar;
  return exact(v,['screen','revision','visible','overlay','focus','selection','canvasToolbar']) && exact(c,['owner','revision','controls','receipt']) && canvasOwner(c.owner) && revision(c.revision) && v.visible === true && v.overlay === null && v.focus === null && v.selection === c.owner && v.screen === (c.owner === 'main' ? 'canvas' : 'agent') && Number.isSafeInteger(v.revision) && v.revision >= 0 && Array.isArray(c.controls) && c.controls.length === canvasControls.length && c.controls.every((row,i) => exact(row,['id','state']) && row.id === canvasControls[i] && ['enabled','disabled','unavailable','handoff'].includes(row.state) && (row.state !== 'handoff' || handoffControl(row.id)) && (row.id !== 'take' || row.state === 'unavailable')) && (c.receipt === null || exact(c.receipt,['control','status']) && canvasControls.includes(c.receipt.control) && c.receipt.control !== 'take' && c.receipt.status === (handoffControl(c.receipt.control) ? 'human-handoff' : 'dispatched'));
}
export function matchesCanvasToolbar(a,v) { return isCanvasToolbarAction(a) && isCanvasToolbarView(v) && a.owner === v.canvasToolbar.owner && (a.op === 'status' ? v.canvasToolbar.receipt === null : a.revision === v.canvasToolbar.revision && v.canvasToolbar.receipt?.control === a.control && v.canvasToolbar.controls.some(row => row.id === a.control && row.state === (handoffControl(a.control) ? 'handoff' : 'enabled'))); }
