// Only stable report IDs, never paths, titles or selectors. history.mjs publishes
// migrated identities as the canonical JSON tuple of origin, kind and original ID.
const simple = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const migrated = /^\["session:[a-f0-9]{64}","(?:report|question)","[A-Za-z0-9][A-Za-z0-9._:-]{0,159}"\]$/;
export const isReportWindowId = id => typeof id === 'string' && (simple.test(id) || migrated.test(id));
export const isReportPart = part => part === 'full' || part === 'short';
const keys = (v, ...names) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === names.length && names.every(key => Object.hasOwn(v, key));
export function isUiDriveReportAction(v) {
  return (keys(v, 'kind', 'id') || (keys(v, 'kind', 'id', 'part') && isReportPart(v.part)) || (keys(v, 'kind', 'id', 'navigation') && ['saved-run', 'back', 'delete', 'undo'].includes(v.navigation))) && v.kind === 'open-report' && isReportWindowId(v.id);
}
const isReportReceipt = r => (keys(r, 'id', 'part') && (isReportPart(r.part) || ['saved-run', 'undone'].includes(r.part)) ||
  keys(r, 'id', 'part', 'until') && r.part === 'pending-delete' && Number.isSafeInteger(r.until) && r.until > 0 && r.until <= 8640000000000000) && isReportWindowId(r.id);
export function matchesReportReceipt(action, receipt) {
  if (!isUiDriveReportAction(action) || !isReportReceipt(receipt) || action.id !== receipt.id) return false;
  if (action.navigation === 'saved-run') return receipt.part === 'saved-run';
  if (action.navigation === 'delete') return receipt.part === 'pending-delete';
  if (action.navigation === 'undo') return receipt.part === 'undone';
  return isReportPart(receipt.part) && (action.part === undefined || action.part === receipt.part);
}
export function isUiDriveReportView(v) {
  return keys(v, 'screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'report')
    && v.screen === 'reports' && Number.isSafeInteger(v.revision) && v.revision >= 0 && v.visible === true
    && v.focus === null && v.overlay === null && v.selection === null && Array.isArray(v.overlayStack) && v.overlayStack.length === 0 && isReportReceipt(v.report);
}
