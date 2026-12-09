export type UpdateWindowSource = 'source' | 'packaged'
export type UpdateReadiness = 'ready' | 'not-ready' | 'unsupported' | 'busy'
export interface UpdateSourceAgent { id: string | null; state: 'working' | 'waiting' | 'missing' | 'unknown'; run: string | null }
export interface UpdateSourceState {
  localState: 'clean' | 'dirty' | 'unknown'
  localObservedAt: string | null
  previousObservedAt: string | null
  checkedAt: string | null
  current: string | null
  newest: string | null
  available: boolean | null
  cachedInTheWay: string | null
  problem: string | null
  updaterAgent: UpdateSourceAgent
}
export type UpdateWindowAction =
  | { kind: 'update-window'; op: 'status' | 'open' | 'check' | 'restart' }
  | { kind: 'update-window'; op: 'later'; version: string }
export type UpdateWindowReceipt =
  | { op: 'status'; source: UpdateWindowSource; version: string; readiness: UpdateReadiness; readyVersion: string | null; sourceState: UpdateSourceState | null }
  | { op: 'open'; source: UpdateWindowSource; version: string; result: 'opened'; target: 'notice'; noticeVersion: string; agentId: null; message: null }
  | { op: 'open'; source: UpdateWindowSource; version: string; result: 'opened'; target: 'agent'; noticeVersion: null; agentId: string; message: null }
  | { op: 'open'; source: UpdateWindowSource; version: string; result: 'human-handoff'; target: null; noticeVersion: null; agentId: null; message: string }
  | { op: 'later'; source: 'source'; version: string; result: 'later'; noticeVersion: string; until: number }
  | { op: 'check'; source: UpdateWindowSource; version: string; result: 'human-handoff'; performed: false; message: string }
  | { op: 'restart'; source: UpdateWindowSource; version: string; result: 'human-handoff'; performed: false; readiness: UpdateReadiness; readyVersion: string | null; sourceState: UpdateSourceState | null; message: string }
export function isUpdateWindowAction(value: unknown): value is UpdateWindowAction
export function isUpdateWindowView(value: unknown): boolean
export function matchesUpdateWindowReceipt(action: unknown, value: unknown): boolean
export const UPDATE_HELP: string
export function parseUpdateWindow(command: string, args: string[]): { action: UpdateWindowAction; json: boolean } | { help: true }
