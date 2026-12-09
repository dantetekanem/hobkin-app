/** Committed Spotlight model, scoped to its real field. No DOM values, arbitrary target callbacks or global keys. */
import type { SpotlightTarget } from './spotlight-entries.ts'
import type { WorkflowSpotlightTarget } from './workflow-target-window.ts'
import type { PartScreen } from '@/integration/screens.ts'
export type Destination = { screen: string; id?: string; setting?: string; integration?: PartScreen; entity?: object }
export interface SpotlightPort {
  text: string
  current?(): boolean
  chosen?: string
  rows: { key: string; title: string; binding?: object; workflow?: WorkflowSpotlightTarget; destination?: Destination; tip?: string }[]
  filter(text: string): void
  point(key: string): void
  close(): void
}
export const spotlightFields = new WeakMap<object, SpotlightPort>()

/** The committed port and mounted rows share this exact projection. Never expose detail from navigation rows. */
export function spotlightRows(rows: readonly SpotlightTarget[]): SpotlightPort['rows'] {
  return rows.map(row => ({ key: row.id, title: row.title, binding: {}, workflow: row.workflow, destination: row.drive === 'tip' ? undefined : row.drive, tip: row.drive === 'tip' ? row.detail : undefined }))
}
