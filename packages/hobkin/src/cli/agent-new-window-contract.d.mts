export const AGENT_NEW_USAGE: string
export type AgentNewAction = { kind: 'agent-new-window'; op: 'open' | 'cancel' }
export type AgentNewReceipt = { status: 'open' | 'cancelled' }
export function isAgentNewAction(v: unknown): v is AgentNewAction
export function isAgentNewReceipt(v: unknown): v is AgentNewReceipt
export function parseAgentNewArgs(args: readonly string[]): { action: AgentNewAction; json: boolean }
export function matchesAgentNewWindow(action: unknown, view: unknown): boolean
export function isAgentNewView(view: unknown): boolean
