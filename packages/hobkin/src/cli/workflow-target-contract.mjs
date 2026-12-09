const id = /^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9._-]{0,79}$/;
const epoch = /^[A-Za-z0-9._:-]{1,256}$/;
const version = /^[0-9a-f]{64}$/;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
export function isWorkflowTargetAction(value) {
  return !!(object(value) && Object.keys(value).length === 7 && value.kind === 'workflow-target' && typeof value.id === 'string' && id.test(value.id) && typeof value.epoch === 'string' && epoch.test(value.epoch) && typeof value.version === 'string' && version.test(value.version) && typeof value.enabled === 'boolean' && typeof value.presses === 'boolean' && (value.operation === 'run' ? value.enabled && value.presses : value.operation === 'enable' ? !value.enabled : value.operation === 'disable' && value.enabled));
}
export function matchesWorkflowTarget(action, view) {
  if (!isWorkflowTargetAction(action) || !object(view) || Object.keys(view).length !== 8 || view.screen !== 'routines' || !Number.isSafeInteger(view.revision) || view.revision < 0 || view.visible !== true || view.focus !== null || view.overlay !== null || view.selection !== null || !Array.isArray(view.overlayStack) || view.overlayStack.length !== 0) return false;
  const receipt = view.workflowTarget;
  return !!(object(receipt) && (Object.keys(receipt).length === 6 || Object.keys(receipt).length === 7 && typeof receipt.handoff === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(receipt.handoff)) && receipt.id === action.id && receipt.operation === action.operation && receipt.enabled === action.enabled && receipt.presses === action.presses && receipt.handedOff === true && receipt.executed === false);
}
