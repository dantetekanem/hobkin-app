const id = /^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9._-]{0,79}$/;
const epoch = /^[A-Za-z0-9._:-]{1,256}$/;
const version = /^[0-9a-f]{64}$/;
const handoff = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const ref = value => typeof value === 'string' && value.length >= 1 && value.length <= 256 && !/[^\x21-\x7e]/.test(value);
const keys = (value, ...allowed) => Object.keys(value).length === allowed.length && allowed.every(key => Object.hasOwn(value, key));
export function isWorkflowTargetId(value) { return typeof value === 'string' && id.test(value); }
export function isWorkflowTargetAction(value) {
  return !!(object(value) && keys(value, 'kind', 'id', 'epoch', 'version', 'enabled', 'presses', 'operation', ...(Object.hasOwn(value, 'spotlightRef') ? ['spotlightRef'] : [])) && value.kind === 'workflow-target' && isWorkflowTargetId(value.id) && typeof value.epoch === 'string' && epoch.test(value.epoch) && typeof value.version === 'string' && version.test(value.version) && typeof value.enabled === 'boolean' && typeof value.presses === 'boolean' && (!Object.hasOwn(value, 'spotlightRef') || ref(value.spotlightRef) && value.operation === 'run') && (value.operation === 'run' ? value.enabled && value.presses : value.operation === 'enable' ? !value.enabled : value.operation === 'disable' && value.enabled));
}
export function matchesWorkflowTarget(action, view) {
  if (!isWorkflowTargetAction(action) || !object(view) || !keys(view, 'screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'workflowTarget') || view.screen !== 'routines' || !Number.isSafeInteger(view.revision) || view.revision < 0 || view.visible !== true || view.focus !== null || view.overlay !== null || view.selection !== null || !Array.isArray(view.overlayStack) || view.overlayStack.length !== 0) return false;
  const receipt = view.workflowTarget;
  if (!object(receipt) || !keys(receipt, 'id', 'operation', 'enabled', 'presses', 'handedOff', 'executed', ...(Object.hasOwn(receipt, 'handoff') ? ['handoff'] : []), ...(action.spotlightRef ? ['spotlightRef'] : []))) return false;
  if (Object.hasOwn(receipt, 'handoff') && !(typeof receipt.handoff === 'string' && handoff.test(receipt.handoff))) return false;
  if (action.spotlightRef && (receipt.spotlightRef !== action.spotlightRef || !receipt.handoff)) return false;
  return receipt.id === action.id && receipt.operation === action.operation && receipt.enabled === action.enabled && receipt.presses === action.presses && receipt.handedOff === true && receipt.executed === false;
}
/** Shell choice receipt: a focus-only workflow handoff, correlated to the exact opaque Spotlight ref. */
export function matchesSpotlightWorkflowReceipt(spotlightRef, view) {
  return ref(spotlightRef) && matchesWorkflowTarget({kind: 'workflow-target', id:view?.workflowTarget?.id, epoch:'view', version:'0'.repeat(64), enabled:true, presses:true, operation:'run', spotlightRef}, view);
}
