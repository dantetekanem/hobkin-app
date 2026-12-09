// Only stable report IDs, never paths, titles or selectors. history.mjs publishes
// migrated identities as the canonical JSON tuple of origin, kind and original ID.
const simple = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const migrated = /^\["session:[a-f0-9]{64}","(?:report|question)","[A-Za-z0-9][A-Za-z0-9._:-]{0,159}"\]$/;
export const isReportWindowId = id => typeof id === 'string' && (simple.test(id) || migrated.test(id));
export const isReportPart = part => part === 'full' || part === 'short';
const keys = (v, ...names) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === names.length && names.every(key => Object.hasOwn(v, key));
const validRef = ref => typeof ref === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ref);
const validControl = c => keys(c,'ref','kind','step','open','entryKind') && ['user','assistant','tool-result','other'].includes(c.entryKind) && validRef(c.ref) && Number.isSafeInteger(c.step) && c.step > 0 && typeof c.kind === 'string' && (['step','tool-output','tool-parameters','stored-content'].includes(c.kind) ? c.open === null : (['thinking','fields','codemode'].includes(c.kind) || /^(tool-output|tool-parameters|stored-content|thinking|fields|codemode-output|codemode-source|codemode-fields)-(more|less)$/.test(c.kind)) && typeof c.open === 'boolean');
const validInspection = i => keys(i,'steps','omitted','controls') && Number.isSafeInteger(i.steps) && i.steps >= 0 && Number.isSafeInteger(i.omitted) && i.omitted >= 0 && Array.isArray(i.controls) && i.controls.length <= 256 && i.controls.every(c=>validControl(c) && c.step <= i.steps) && new Set(i.controls.map(c=>c.ref)).size === i.controls.length;
export function isUiDriveReportAction(v) {
  return (keys(v, 'kind', 'id') || (keys(v, 'kind', 'id', 'part') && isReportPart(v.part)) || (keys(v, 'kind', 'id', 'navigation') && ['saved-run', 'back', 'delete', 'undo', 'saved-inspect'].includes(v.navigation)) || (keys(v,'kind','id','navigation','ref') && ['saved-focus','saved-toggle'].includes(v.navigation) && validRef(v.ref))) && v.kind === 'open-report' && isReportWindowId(v.id);
}
const isReportReceipt = r => (keys(r,'id','part','inspection') && r.part==='saved-run-inspect' && validInspection(r.inspection) || keys(r,'id','part','ref') && r.part==='saved-run-action' && validRef(r.ref) || keys(r, 'id', 'part') && (isReportPart(r.part) || ['saved-run', 'undone'].includes(r.part)) ||
  keys(r, 'id', 'part', 'until') && r.part === 'pending-delete' && Number.isSafeInteger(r.until) && r.until > 0 && r.until <= 8640000000000000) && isReportWindowId(r.id);
export function matchesReportReceipt(action, receipt) {
  if (!isUiDriveReportAction(action) || !isReportReceipt(receipt) || action.id !== receipt.id) return false;
  if (action.navigation === 'saved-inspect') return receipt.part === 'saved-run-inspect';
  if (action.navigation === 'saved-focus' || action.navigation === 'saved-toggle') return receipt.part === 'saved-run-action' && receipt.ref === action.ref;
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
