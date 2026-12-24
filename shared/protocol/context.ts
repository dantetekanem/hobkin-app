/**
 * How full an agent's context is (`083-context-meter`), read the way Pi's footer reads it: the share of the model's
 * window the conversation holds and the size of that window. hobkin's runtime reads it
 * from the agent's engine. The snapshot carries working runs' readings under `contexts`, by run id, and a finished run's
 * row and a durable hobkin's summary carry their last as `context`. A host from before sends none.
 */

/** One reading. */
export interface AgentContext {
  /** Whose numbers these are. What compacting by itself means differs by engine. */
  engine: 'pi' | 'claude' | 'antigravity'
  /** Tokens the context holds. Null when unknown: after a compaction, until the next reply, as in Pi. */
  tokens: number | null
  /** The model's context window in tokens. Null until the engine gives it: Claude Code gives it when its turn ends. */
  window: number | null
  /** Latest cumulative cost estimate in USD reported by this session's engine, not a bill. */
  sessionCostUsd?: number
  /** The window is the one the last session on this model reported, until this session reports its own. */
  windowRemembered?: boolean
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

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

/** Use lowercase k for thousands and M for millions. */
export function formatTokens(count: number): string {
  return compact.format(count).replace('K', 'k')
}

export interface ConversationMeta {
  /** On-disk size of the conversation's session file in bytes, when available. */
  bytes?: number
  /** When the conversation started, as an ISO timestamp. */
  startedAt?: string
  /** When a finished run ended, as an ISO timestamp (omitted while ongoing). */
  endedAt?: string
}

const KB = 1024
const MB = KB * 1024
const GB = MB * 1024

/** Compact conversation size as shown in the context tooltip: e.g. `512B`, `48.2Kb`, `12.4Mb`, `1.2Gb`. */
export function formatConversationSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0B'
  if (bytes < KB) return `${Math.round(bytes)}B`
  if (bytes < MB) {
    const kb = bytes / KB
    return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)}Kb`
  }
  if (bytes < GB) {
    const mb = bytes / MB
    return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)}Mb`
  }
  return `${(bytes / GB).toFixed(1)}Gb`
}

/** Elapsed conversation duration as shown in the context tooltip: e.g. `42s`, `17m`, `1h 17m`, `2d 3h`. */
export function formatConversationDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s'
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) return `${Math.max(1, totalSeconds)}s`
  const totalMinutes = Math.floor(totalSeconds / 60)
  if (totalMinutes < 60) return `${totalMinutes}m`
  const totalHours = Math.floor(totalMinutes / 60)
  if (totalHours < 24) {
    const minutes = totalMinutes % 60
    return minutes > 0 ? `${totalHours}h ${minutes}m` : `${totalHours}h`
  }
  const days = Math.floor(totalHours / 24)
  const hours = totalHours % 24
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`
}

/** Combined size and duration line below the context bar: e.g. `"12.4Mb - 1h 17m"`. */
export function conversationMetaLine(meta: ConversationMeta | null | undefined, now: number): string | null {
  if (!meta) return null
  const parts: string[] = []
  if (typeof meta.bytes === 'number' && Number.isFinite(meta.bytes) && meta.bytes >= 0) {
    parts.push(formatConversationSize(meta.bytes))
  }
  if (meta.startedAt) {
    const start = Date.parse(meta.startedAt)
    const end = meta.endedAt ? Date.parse(meta.endedAt) : now
    if (Number.isFinite(start) && Number.isFinite(end)) {
      parts.push(formatConversationDuration(Math.max(0, end - start)))
    }
  }
  return parts.length ? parts.join(' - ') : null
}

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
 * The meter as Pi's footer writes it, with its tones: `45.2%/272k`, `?/272k` after a compaction, the
 * tokens alone with no window yet, and `Compacting…` while one runs. Null when there is nothing to say.
 */
export function contextMeter(context: AgentContext | null | undefined): { text: string; tone: ContextTone } | null {
  if (!context) return null
  if (context.compacting) return { text: 'Compacting…', tone: 'plain' }

  if (context.window === null) {
    if (context.tokens === null) return null
    return { text: formatTokens(context.tokens), tone: 'plain' }
  }

  const share = shareOf(context)
  const shown = share === null ? '?' : `${Number(share.toFixed(1))}%`
  return { text: `${shown}/${formatTokens(context.window)}`, tone: toneOf(share) }
}

/** Position of the automatic compaction threshold, when the engine supplies one. */
export function compactionLimit({ auto, compactAt, window }: AgentContext): number | null {
  if (!auto || !window || compactAt === undefined || !(compactAt > 0 && compactAt <= window)) return null
  return compactAt / window
}

/** Fraction of the bar occupied by tokens. Unknown is different from empty. */
export function contextFill(context: AgentContext): number | null {
  const used = shareOf(context)
  if (context.compacting || used === null) return null
  return Math.max(0, Math.min(1, used / 100))
}

/**
 * The reading an agent's page shows: its turn's while one runs, else its last. A turn's reading with no window yet takes
 * the last one's window when both are the same engine's, as Claude Code gives its window only when a turn ends. A
 * remembered window stays marked as one.
 */
export function currentContext(live: AgentContext | null | undefined, last: AgentContext | null | undefined): AgentContext | null {
  if (!live) return last ?? null
  if (live.window !== null || !last || last.engine !== live.engine) return live
  return { ...live, window: last.window, ...(last.windowRemembered ? { windowRemembered: true } : {}) }
}

const NO_CONTEXTS: Readonly<Record<string, AgentContext>> = Object.freeze({})

/** The readings of a snapshot's working runs by run id, as it carries them, or one empty object when it carries none. */
export function contextsOf(snapshot: { readonly [key: string]: unknown }): Readonly<Record<string, AgentContext>> {
  const { contexts } = snapshot
  if (typeof contexts !== 'object' || contexts === null || Array.isArray(contexts)) return NO_CONTEXTS
  return contexts as Record<string, AgentContext>
}
