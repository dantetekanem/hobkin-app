const shape = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value,field));
export const isShortcutSheetAction = action => shape(action,['kind','op']) && action.kind === 'shortcut-sheet' && ['open','read','close'].includes(action.op);
export function isShortcutSheetView(view) {
  const receipt=view?.shortcutSheet;
  if (!shape(view,['screen','revision','visible','overlay','overlayStack','selection','focus','shortcutSheet']) || view.screen!=='settings' || !Number.isSafeInteger(view.revision) || view.revision<0 || view.visible!==true || view.selection!==null || !Array.isArray(view.overlayStack) || !shape(receipt,['op','status','text'])) return false;
  if (receipt.op==='close') return receipt.status==='focus-restored' && receipt.text===null && view.overlay===null && !view.overlayStack.length && view.focus!==null && ['screen','chat','agents','menu'].includes(view.focus);
  return ['open','read'].includes(receipt.op) && receipt.status==='displayed' && view.overlay==='dialog' && view.overlayStack.length===1 && view.overlayStack[0]==='dialog' && view.focus==='overlay' && typeof receipt.text==='string' && receipt.text.length>0 && receipt.text.length<=12000;
}
export const matchesShortcutSheet = (action, view) => isShortcutSheetAction(action) && isShortcutSheetView(view) && action.op===view.shortcutSheet.op;
