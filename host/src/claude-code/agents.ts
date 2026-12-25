import type { AntigravitySettings } from '#shared/protocol/antigravity.ts'
import type { ClaudeCodeSettings } from '#shared/protocol/claude-code.ts'
import type { AntigravityTiers } from '#shared/tiers/antigravity.ts'
import type { ClaudeTiers } from '#shared/tiers/claude-code.ts'
import type { KeptAcpSessions } from '../antigravity/acp-client.ts'
import type { AntigravityCommands } from '../antigravity/commands.ts'
import { antigravityDirections } from '../antigravity/directions.ts'
import { runAntigravityHarness, type AntigravityHarnessOptions, type AntigravityHarnessRequest } from '../antigravity/harness.ts'
import type { AntigravityMcpBridge } from '../antigravity/mcp-bridge.ts'
import type { AntigravityRuns } from '../antigravity/runs.ts'
import type { AntigravitySubagents } from '../antigravity/subagents.ts'
import type { Ask } from '../questions.ts'
import type { ContextWindows } from './context-windows.ts'
import { claudeDirections } from './directions.ts'
import { runClaudeHarness, type ClaudeHarnessOptions, type ClaudeHarnessRequest } from './harness.ts'
import { routeHarness, type Harness, type HarnessRoute } from './route.ts'
import type { ClaudeRuns } from './runs.ts'
import { workTier } from './tier.ts'

export interface AntigravityHooks {
  settings: () => AntigravitySettings & { tiers?: AntigravityTiers }
  findAgy: () => string | null
  runs?: AntigravityRuns
  kept?: KeptAcpSessions
  subagents?: AntigravitySubagents
  commands?: AntigravityCommands
  mcp?: AntigravityMcpBridge
  sharedPi?: () => string
  skills?: () => string
  /** Whether agents have opted into Hobkin's native Canvas browser (false by default). */
  nativeBrowser?: () => boolean
}

/** What the host lends the agents' harness: Claude Code & Antigravity settings, binaries, and the question sheet. */
export interface ClaudeCodeHooks {
  settings: () => ClaudeCodeSettings & { tiers?: ClaudeTiers }
  findClaude: () => string | null
  ask: Ask
  /** The private desktop confirmation channel, only for an exact native agy write child of a Pi durable turn. */
  confirmAgySlotEdit?: (edit: { name: string; runId: string; file: string }, signal: AbortSignal) => Promise<boolean>
  agySlotBindings?: (cwd: string) => Promise<Record<string, { model: string; effort: string }>>
  runs?: ClaudeRuns
  /** The environment a run on Claude Code keeps its schedules with, from hobkin's runtime (056-agent-schedules). */
  scheduling?: HarnessRoute['scheduling']
  /** Pi's AGENTS.md for a run that would otherwise lack its rules, read for each run (`sharedPiDirections`). */
  sharedPi?: () => string
  /** The window each model last reported, for a run's context meter until the run reports its own (083-context-meter). */
  windows?: ContextWindows
  /** Integration MCP bridge exposing Hobkin tools (including `browser_run` on Canvas) to Claude Code. */
  mcp?: AntigravityMcpBridge
  /** Whether agents have opted into Hobkin's native Canvas browser (false by default). */
  nativeBrowser?: () => boolean
  /** Antigravity CLI routing hooks (`092-antigravity-cli`). */
  antigravity?: AntigravityHooks
}

/**
 * The `runHarness` a live home gives hobkin (`033-claude-code-agents`). A run the settings leave on Pi gets hobkin's own
 * harness, built as hobkin builds it when given none (`HobkinApplication.open`). With a launcher configured, hobkin
 * puts it on each request and runs the plain harness, so this does the same. The rest run on Claude Code.
 */
export async function agentHarness(hooks: ClaudeCodeHooks, runFor: HarnessRoute['runFor']): Promise<Harness> {
  const harnesses = await import('hobkin/src/cli/harnesses.mjs')
  const { readingUsage } = await import('hobkin/src/cli/work/usage.mjs')
  const store = await import('hobkin/src/cli/work/store.mjs')
  const piHarness = harnesses.namingExtensions(readingUsage(harnesses.runHarness))
  const claudeNativeBrowser = hooks.nativeBrowser ?? (() => false)
  const agyNativeBrowser = hooks.antigravity?.nativeBrowser ?? claudeNativeBrowser
  const claudeWorkDirections = (purpose: string, build: { buildParts?: string[]; workAbout?: string[] } = {}) => harnesses.workDirections(purpose, { ...build, nativeBrowser: claudeNativeBrowser() })
  const claudeBackground = () => harnesses.backgroundDirections({ nativeBrowser: claudeNativeBrowser() })
  const agyWorkDirections = (purpose: string, build: { buildParts?: string[]; workAbout?: string[] } = {}) => harnesses.workDirections(purpose, { ...build, nativeBrowser: agyNativeBrowser() })
  const agyBackground = () => harnesses.backgroundDirections({ nativeBrowser: agyNativeBrowser() })
  return routeHarness({
    pi: async (request, options) => {
      hooks.runs?.onPi(String(request.id))
      hooks.antigravity?.runs?.onOther(String(request.id))
      const binding = request.purpose === 'durable' && !request.launcher && typeof request.cwd === 'string'
        ? await hooks.agySlotBindings?.(request.cwd) : undefined
      const slots = Object.keys(binding ?? {})
      const piOptions = slots.length ? { ...(options as Record<string, unknown> | undefined), agySlotBindings: binding,
        confirmAgySlotEdit: slots.some(slot => slot.startsWith('write-')) ? hooks.confirmAgySlotEdit : undefined } : options
      return (request.launcher ? harnesses.runHarness : piHarness)(request, piOptions)
    },
    claude: (request, options, launch) => {
      hooks.antigravity?.runs?.onOther(String(request.id))
      return runClaudeHarness(request as unknown as ClaudeHarnessRequest, (options ?? {}) as ClaudeHarnessOptions, {
        ...launch, ask: hooks.ask, onBinding: hooks.runs?.routed(String(request.id)), windows: hooks.windows, mcp: hooks.mcp,
      })
    },
    ...(hooks.antigravity
      ? {
          antigravity: {
            run: (request, options, launch) => {
              hooks.runs?.onPi(String(request.id))
              const agy = hooks.antigravity!
              return runAntigravityHarness(request as unknown as AntigravityHarnessRequest, (options ?? {}) as AntigravityHarnessOptions, {
                ...launch,
                ask: hooks.ask,
                onBinding: agy.runs?.routed(String(request.id)),
                kept: agy.kept,
                subagents: agy.subagents,
                commands: agy.commands,
                mcp: agy.mcp,
              })
            },
            settings: hooks.antigravity.settings,
            findAgy: hooks.antigravity.findAgy,
            directions: antigravityDirections(agyWorkDirections, agyBackground, hooks.antigravity.sharedPi, hooks.antigravity.skills, agyNativeBrowser),
            ...(hooks.antigravity.sharedPi ? { sharedPi: hooks.antigravity.sharedPi } : {}),
            ...(hooks.antigravity.skills ? { skills: hooks.antigravity.skills } : {}),
            nativeBrowser: agyNativeBrowser,
          },
        }
      : {}),
    settings: hooks.settings,
    workTier: (run, root) => (root ? workTier(store, root, run) : null),
    findClaude: hooks.findClaude,
    runFor,
    directions: claudeDirections(claudeWorkDirections, claudeBackground, hooks.sharedPi, claudeNativeBrowser),
    ...(hooks.sharedPi ? { sharedPi: hooks.sharedPi } : {}),
    ...(hooks.scheduling ? { scheduling: hooks.scheduling } : {}),
  })
}
