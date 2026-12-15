export interface PropertyEvidence {
  id: string
  state: 'pending' | 'running' | 'stalled' | 'interrupted' | 'unavailable' | 'violated' | 'passed'
  durationMs?: number
}
export function readVerification(root: string, slug: string, head: string): PropertyEvidence[]
export function writeVerification(root: string, slug: string, head: string, rows: readonly (PropertyEvidence & { digest: string; trace?: string[] })[]): void
