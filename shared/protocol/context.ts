/**
 * How full an agent's context is (`083-context-meter`), read the way Pi's footer reads it: the share of the model's
 * window the conversation holds, the window, and `(auto)` while the engine compacts by itself. hobkin's runtime reads it
 * from the agent's engine. The snapshot carries working runs' readings under `contexts`, by run id, and a finished run's
 * row and a durable hobkin's summary carry their last as `context`. A host from before sends none.
 */

/** One reading. */
export interface AgentContext {
  /** Whose numbers these are. What compacting by itself means differs by engine. */
  engine: 'pi' | 'claude'
  /** Tokens the context holds. Null when unknown: after a compaction, until the next reply, as in Pi. */
  tokens: number | null
  /** The model's context window in tokens. Null until the engine gives it: Claude Code gives it when its turn ends. */
  window: number | null
  /** Whether the engine compacts by itself. Null when it does not say. */
  auto: boolean | null
  /** While it compacts. */
  compacting?: boolean
  /** Pi's: it compacts by itself once the context holds more than this, its window less its reserve. */
  compactAt?: number
  /** Pi's: how many of the newest tokens a compaction keeps word for word. */
  keepRecent?: number
}

export type ContextTone = 'plain' | 'warn' | 'bad'

const ENGINE: Record<AgentContext['engine'], string> = { pi: 'Pi', claude: 'Claude Code' }

/** Pi's `formatTokens`, as its footer writes a count: `812`, `1.2k`, `46k`, `1.2M`, `12M`. */
export function formatTokens(count: number): string {
  if (count < 1000) return count.toString()
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`
  if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  return `${Math.round(count / 1_000_000)}M`
}

const words = (count: number) => count.toLocaleString('en-US')

/** The share of the window in percent, or null when the tokens or the window are unknown. */
function shareOf({ tokens, window }: AgentContext): number | null {
  return tokens !== null && window !== null && window > 0 ? (tokens / window) * 100 : null
}

/** Pi's tones for the share: trouble past 90%, a warning past 70%. An unknown share is plain. */
function toneOf(share: number | null): ContextTone {
  if (share === null || share <= 70) return 'plain'
  return share > 90 ? 'bad' : 'warn'
}

/**
 * The meter as Pi's footer writes it, with its tones: `45.2%/272k (auto)`, `?/272k (auto)` after a compaction, the
 * tokens alone with no window yet, and `Compacting…` while one runs. Null when there is nothing to say.
 */
export function contextMeter(context: AgentContext | null | undefined): { text: string; tone: ContextTone } | null {
  if (!context) return null
  if (context.compacting) return { text: 'Compacting…', tone: 'plain' }

  const auto = context.auto === true ? ' (auto)' : ''
  if (context.window === null) {
    if (context.tokens === null) return null
    return { text: `${formatTokens(context.tokens)}${auto}`, tone: 'plain' }
  }

  const share = shareOf(context)
  const shown = share === null ? '?' : `${share.toFixed(1)}%`
  return { text: `${shown}/${formatTokens(context.window)}${auto}`, tone: toneOf(share) }
}

/** What the context holds, in words. */
function heldWords(context: AgentContext): string {
  if (context.compacting) return 'Compacting now: the model is writing a summary of the older messages.'
  if (context.tokens === null) {
    const ofWindow = context.window === null ? '' : `, of a ${words(context.window)}-token window`
    return `Compacted. The count comes back with its next reply${ofWindow}.`
  }
  if (context.window === null) return `${words(context.tokens)} tokens in its context. ${ENGINE[context.engine]} gives its window when its turn ends.`
  return `${words(context.tokens)} of ${words(context.window)} tokens in its context.`
}

/** How the engine compacts by itself, in words. */
function howWords(context: AgentContext): string {
  if (context.auto === null) return `${ENGINE[context.engine]} does not say whether it compacts by itself.`
  if (context.engine === 'claude') {
    return context.auto
      ? 'Claude Code compacts it by itself as its window fills: it writes a summary of the conversation so far and carries on from it.'
      : "Claude Code's auto-compact is off in its /config, so the conversation grows until the model refuses it."
  }
  if (!context.auto) return "Pi's auto compaction is off in its settings, so the conversation grows until the model refuses it."
  const { compactAt, keepRecent, window } = context
  const when = compactAt !== undefined && window !== null
    ? `once it holds more than ${words(compactAt)} tokens, ${words(window - compactAt)} short of the window`
    : 'as it nears the window'
  const kept = keepRecent === undefined ? 'the newest ones' : `the newest ${words(keepRecent)} tokens`
  return `Pi compacts it by itself ${when}. Between model calls the model writes a summary of the older messages, and ${kept} stay word for word. If the model refuses a request as too long, Pi compacts and tries once more.`
}

/** The meter's card: how much the context holds, and how its engine compacts it by itself. */
export function contextCard(context: AgentContext): { held: string; how: string } {
  return { held: heldWords(context), how: howWords(context) }
}

/**
 * The reading an agent's page shows: its turn's while one runs, else its last. A turn's reading with no window yet takes
 * the last one's window when both are the same engine's, as Claude Code gives its window only when a turn ends.
 */
export function currentContext(live: AgentContext | null | undefined, last: AgentContext | null | undefined): AgentContext | null {
  if (!live) return last ?? null
  if (live.window !== null || !last || last.engine !== live.engine) return live
  return { ...live, window: last.window }
}

const NO_CONTEXTS: Readonly<Record<string, AgentContext>> = Object.freeze({})

/** The readings of a snapshot's working runs by run id, as it carries them, or one empty object when it carries none. */
export function contextsOf(snapshot: { readonly [key: string]: unknown }): Readonly<Record<string, AgentContext>> {
  const { contexts } = snapshot
  if (typeof contexts !== 'object' || contexts === null || Array.isArray(contexts)) return NO_CONTEXTS
  return contexts as Record<string, AgentContext>
}
