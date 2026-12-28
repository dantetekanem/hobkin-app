/**
 * The parts of Hobkin that running its other agents on Claude Code touches (`033-claude-code-agents`), typed here
 * because Hobkin ships plain JavaScript. Hobkin stays the owner of all of it.
 */

declare module 'hobkin/src/cli/harnesses.mjs' {
  type Harness = (request: Record<string, unknown>, options?: unknown) => Promise<unknown>
  /** Hobkin's Pi harness: runs one job request on Pi and resolves its result. */
  export const runHarness: Harness
  /** A job that loads tools gets its extensions named up front. */
  export function namingExtensions(run: Harness): Harness
  /** What a background check is told, with native browser guidance only when opted in. */
  export function backgroundDirections(options?: { nativeBrowser?: boolean }): string
  /** What a work run is told, for a harness that cannot take it as a system prompt: a build's own parts when it names them. */
  export function workDirections(purpose: string, options?: { nativeBrowser?: boolean; buildParts?: string[]; workAbout?: string[] }): string
}

declare module 'hobkin/src/cli/work/usage.mjs' {
  type Harness = (request: Record<string, unknown>, options?: unknown) => Promise<unknown>
  /** Adds the usage reader to a job's extensions. */
  export function readingUsage(run: Harness): Harness
}

declare module 'hobkin/src/cli/job-activity.mjs' {
  /** The most steps a background run's feed keeps, and the most of one tool's output it keeps: its first and last halves. */
  export const MOST_STEPS: number
  export const MOST_OUTPUT: number
  /** Allowlisted display data for one run, reduced from Pi's events. */
  export class JobActivity {
    constructor(options?: { most?: number; mostOutput?: number; now?: () => number })
    accept(event: unknown): void
    snapshot(): { id: string; kind: 'assistant' | 'tool'; text?: string; name?: string; state?: string; input?: string; output?: string; outputLength?: number; at?: number }[]
  }
}

declare module 'hobkin/src/cli/claude-agents.mjs' {
  import type { TeamsAgents } from '#shared/protocol/teams.ts'
  /** The subagents a Claude Code run starts, as rows in the teams agents' own shape (046-teams-layer). Display only. */
  export class ClaudeAgents {
    constructor(options?: { now?: () => number; mostSteps?: number })
    observe(runId: string, event: unknown): void
    snapshot(active?: ReadonlySet<string>): TeamsAgents
  }
}

declare module 'hobkin/src/cli/work/store.mjs' {
  /** What a session file records a run spent, and the session it belongs to. */
  export function sessionUsage(file: string): { tokens: number; cached: number; usd: number; sessionId: string | null }
  /** What a running session has spent, reading only what was added since `seen`. */
  export function followUsage(
    file: string,
    seen?: { offset: number; tokens: number; cached: number },
  ): { offset: number; tokens: number; cached: number }
  /** What stopped a run, in the provider's own words, or null. */
  export function sessionError(file: string): string | null
}

declare module 'hobkin/src/cli/feedback/draft.mjs' {
  /** Scrubs credential values from child stderr, extension errors, and failure text without altering paths, emails, or SHAs. */
  export function redactSecrets(text: unknown): string
}
