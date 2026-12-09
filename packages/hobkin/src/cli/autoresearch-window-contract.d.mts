export type AutoresearchDetail = { kind: 'autoresearch-dashboard' | 'autoresearch-all' | 'autoresearch-fewer' | 'autoresearch-resume'; id: string }
export interface AutoresearchReceipt {
  id: string
  scope: string
  conversationState: 'waiting' | 'working'
  turn: number
  run: string | null
  workDir: string
  phase: 'on' | 'paused' | 'off' | 'unrecorded' | 'unavailable'
  playbook: boolean | null
  problem: string | null
  nativeVisible: boolean
  showing: 'none' | 'recent' | 'all'
  summary: string[]
  columns: string[]
  rows: string[][]
  earlier: number
  resume: null | 'focused'
}
export function isAutoresearchDetail(value: unknown): value is AutoresearchDetail
export function isAutoresearchReceipt(value: unknown): value is AutoresearchReceipt
export function matchesAutoresearchReceipt(action: unknown,value: unknown): boolean
