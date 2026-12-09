export type ProjectSetupRequest = { action: 'inspect' | 'discover'; path: string } | { action: 'new'; path: string; kind: 'code' | 'goal'; yolo: boolean; wants?: string; confirm?: string } | { action: 'setup'; path: string; picks: string[]; confirm?: string }
export const PROJECT_SETUP_HELP: string
export const MAX_WANTS_BYTES: number
export function isProjectSetupRequest(value: unknown): value is ProjectSetupRequest
export function matchesProjectSetupReceipt(request: ProjectSetupRequest, receipt: unknown, home: string): boolean
export function parseWorkProjectSetup(args: string[]): { request: ProjectSetupRequest; wantsStdin: boolean; json: boolean } | null
