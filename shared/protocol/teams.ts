import type { ActivityEntry } from './activity.ts'

/**
 * The agents a run's own Pi started with pi-extended-teams, as hobkin's runtime shows them (`src/cli/teams-agents.mjs`,
 * `_specs/046-teams-layer`), and the subagents a Claude Code run started with its Agent tool, in the same shape
 * (`src/cli/claude-agents.mjs`). The owning Pi or Claude Code handles live controls; these agents are never hobkin’s
 * helpers. They are not `RunChild` rows and never travel in `jobChildren`.
 */

/**
 * `done`: it reported, which does not say whether the work is right. `failed`: it could not start, or it reported a
 * failure. `unknown`: no report was seen, and its run has ended or teams no longer lists it, so how it ended is not known.
 */
export type TeamsAgentState = 'queued' | 'running' | 'done' | 'failed' | 'unknown'

/** A message between the run and the agent. `run` is the run's own agent, `agent` this one, `peer` another teams agent. */
export interface TeamsMessage {
  by: 'run' | 'agent' | 'peer'
  peer?: string
  text: string
  /** Milliseconds since the epoch. */
  at?: number
}

export interface TeamsAgent {
  /** Unique within its run: the spawn call and the name. */
  key: string
  name: string
  /** Exact admitted lifecycle from the spawn receipt, never inferred from its name. */
  lifecycle?: string
  /** What it was asked, up to 2,000 characters. Empty when neither the run nor teams said. */
  task: string
  /** Its teams tier, such as `read-collect`. */
  modelSlot?: string
  /** The model (`provider/id`, or a harness's own name) and thinking level teams started it on, when its records say. */
  model?: string
  thinking?: string
  state: TeamsAgentState
  /** teams' phase or tool for a running agent, when its runtime file has one. */
  phase?: string
  /** What a running agent last said it is doing (teams' `latestProgress`), up to 200 characters. */
  progress?: string
  /** The tokens its context held at its last whole response, read from its own session, as Pi's footer counts them. */
  tokens?: number
  /** Milliseconds since the epoch: when hobkin saw it spawn, and when it reported or failed. */
  startedAt?: number
  endedAt?: number
  /** The summary of its report. */
  summary?: string
  /** The completion group of the swarm it came in. */
  group?: string
  /**
   * `run`: only the run's own events said this. `teams`: teams' own files for the run's session filled it in. `claude`:
   * one of a Claude Code run's own subagents, as Claude Code's stream said it. `antigravity`: Antigravity CLI subagent transcript.
   */
  from: 'run' | 'teams' | 'claude' | 'antigravity'
  /** Its last steps, from its own Pi session when teams kept one, kept as any agent's are. */
  steps?: readonly ActivityEntry[]
  messages?: readonly TeamsMessage[]
}

/** By run id, only for runs that started any. */
export type TeamsAgents = Record<string, readonly TeamsAgent[]>
