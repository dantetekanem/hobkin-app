export const MCP_WINDOW_USAGE: string
export type McpWindowAction = { kind: 'mcp-window'; op: 'open' | 'close' | 'remove-arm' | 'remove-cancel'; server: string }
export type McpWindowReceipt = { server: string; status: 'open' | 'closed' | 'remove-armed' | 'remove-cancelled' }
export function isMcpWindowAction(v: unknown): v is McpWindowAction
export function isMcpWindowReceipt(v: unknown): v is McpWindowReceipt
export function parseMcpWindowArgs(args: readonly string[]): { action: McpWindowAction; json: boolean }
export function matchesMcpWindow(action: unknown, view: unknown): boolean
export function isMcpWindowView(view: unknown): boolean
