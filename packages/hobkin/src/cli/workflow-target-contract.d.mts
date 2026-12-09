export interface WorkflowTargetAction {
  kind: 'workflow-target'
  id: string
  operation: 'run' | 'enable' | 'disable'
  epoch: string
  version: string
  enabled: boolean
  presses: boolean
  /** Host-issued ref to exactly one currently mounted Spotlight row, when applicable. */
  spotlightRef?: string
}
export interface WorkflowTargetReceipt {
  id: string
  operation: WorkflowTargetAction['operation']
  enabled: boolean
  presses: boolean
  handedOff: true
  executed: false
  handoff?: string
  spotlightRef?: string
}
export function isWorkflowTargetId(value: unknown): value is string
export function matchesSpotlightWorkflowReceipt(ref: unknown, view: unknown): boolean
export function isWorkflowTargetAction(value: unknown): value is WorkflowTargetAction
export function matchesWorkflowTarget(action: unknown, view: unknown): boolean
