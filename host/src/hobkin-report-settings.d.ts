/** The operator uses the native runtime's guarded configuration projection. */
declare module 'hobkin/src/cli/report-settings.mjs' {
  import type { CatchUpState } from '#shared/protocol/reports.ts'
  type Triggers = { daily?: string | null; pileUp?: number | null }
  type Body = { kind: 'short'; version?: string; on?: boolean } | { kind: 'catch-up'; version?: string; daily?: string | null; pileUp?: number | 'restore' | null }
  type Change = Triggers | { on: boolean }
  type Settings = { kind: 'short'; version: string; settings: { on: boolean; since: string | null }; effective: { status: 'read-on-next-report'; shortFirst: 'when-saved' } }
    | { kind: 'catch-up'; version: string; settings: CatchUpState; effective: { status: 'applied' | 'pending-next-tick'; triggers: Required<Triggers> | null } }
  export function validReportSettingsRequest(body: unknown): body is Body
  export function inspectReportSettings(root: string, kind: Body['kind']): Settings
  export function reportSettingsIntent(root: string, body: Body): { before: Settings; change: Change } | null
  export function applyReportSettings(root: string, kind: Body['kind'], change: Change, version: string): Settings
}
