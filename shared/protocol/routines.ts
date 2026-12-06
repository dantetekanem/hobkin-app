/** Wire contract for `routine.detail`: live run log, working memory, and stratified dream/warm/hot memory. */

export interface RoutineMemoryPolicyWire {
  mode: 'hours' | 'runs'
  hot: { runs?: number; hours?: number }
  warm: { days?: number; runs?: number }
  focus: 'delta' | 'threads' | 'trend' | 'ledger'
}

export interface RoutineHotEpisode {
  runId: string
  at: string
  trigger: string
  status: string
  quiet: boolean
  triage?: string
  summary: string
  observed?: string[]
  actionsTaken?: string[]
}

export interface RoutineDetailWire {
  id: string
  log: string[]
  memory: string
  memoryTruncated: boolean
  policy: RoutineMemoryPolicyWire
  dream: { text: string; dreamtAt: string | null; basedOnRuns: number | null } | null
  warm: { text: string; updatedAt: string | null } | null
  hot: RoutineHotEpisode[]
  latestReport: { id: string; title: string; at?: string; body: string; short?: string; outcome: string } | null
  reportCount: number
}
