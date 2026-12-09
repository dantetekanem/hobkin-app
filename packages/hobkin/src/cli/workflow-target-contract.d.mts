export interface WorkflowTargetAction {
  kind: 'workflow-target'
  id: string
  operation: 'run' | 'enable' | 'disable'
  epoch: string
  version: string
  enabled: boolean
  presses: boolean
}
export interface WorkflowTargetReceipt {
  id: string
  operation: WorkflowTargetAction['operation']
  enabled: boolean
  presses: boolean
  handedOff: true
  executed: false
  handoff?: string
}
export function isWorkflowTargetAction(value: unknown): value is WorkflowTargetAction
export function matchesWorkflowTarget(action: unknown, view: unknown): boolean
