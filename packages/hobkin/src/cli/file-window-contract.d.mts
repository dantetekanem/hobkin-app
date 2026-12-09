export type FileWindowAction = { kind: 'open-file'; path: string; system: boolean }
export type FileWindowReceipt = { path: string; status: 'text' | 'image' | 'refused' | 'broken' | 'closed'; ref: string | null }
export function filePath(value: unknown): value is string
export function isFileWindowAction(value: unknown): value is FileWindowAction
export function isFileWindowView(value: unknown): boolean
export function matchesFileWindow(action: unknown, view: unknown): boolean
export type LinkWindowReceipt = { kind: 'report' | 'agent' | 'review' | 'system-file' | 'chrome' | 'web' | 'mail' | 'slack'; target: string | null; status: 'landed' | 'handoff' | 'closed'; ref: string | null }
export function isLinkWindowView(value: unknown): boolean
export function matchesLinkWindow(action: unknown, view: unknown): boolean
