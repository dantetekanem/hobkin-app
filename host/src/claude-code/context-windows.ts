import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AgentContext } from '#shared/protocol/context.ts'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isWindow = (entry: [string, unknown]): entry is [string, number] => Number.isSafeInteger(entry[1]) && (entry[1] as number) > 0

/**
 * The context window each model last reported (083-context-meter), by the model as its Claude Code session names it,
 * so `claude-opus-4-6[1m]` is remembered apart from `claude-opus-4-6`. Claude Code gives a session's window only when a
 * turn ends, so until then the session's reading takes the one the last session on its model reported. Kept in
 * `<data root>/client/context-windows.json`, so a restart remembers them too.
 */
export class ContextWindows {
  private readonly file: string
  private readonly windows: Map<string, number>

  constructor(root: string) {
    this.file = join(root, 'client', 'context-windows.json')
    this.windows = this.read()
  }

  /**
   * A session's reading: with no window of its own yet, the one the last session on its model reported, marked as
   * remembered. A window the session reports is its own, and the next session on its model starts with it.
   */
  reading(model: string | null, context: AgentContext): AgentContext {
    if (!model) return context
    if (context.window !== null) {
      this.keep(model, context.window)
      return context
    }
    const window = this.windows.get(model)
    return window ? { ...context, window, windowRemembered: true } : context
  }

  /** A missing or unreadable file remembers nothing. */
  private read(): Map<string, number> {
    try {
      const saved: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      return new Map(isRecord(saved) && saved.version === 1 && isRecord(saved.windows) ? Object.entries(saved.windows).filter(isWindow) : [])
    } catch {
      return new Map()
    }
  }

  /** Written whole under another name and moved into place. A window that cannot be saved is remembered until the host restarts. */
  private keep(model: string, window: number): void {
    if (this.windows.get(model) === window) return
    this.windows.set(model, window)
    const draft = `${this.file}.${process.pid}.tmp`
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      writeFileSync(draft, `${JSON.stringify({ version: 1, windows: Object.fromEntries(this.windows) })}\n`, { mode: 0o600 })
      renameSync(draft, this.file)
    } catch {
      // The run goes on: what is drawn must not fail it.
    }
  }
}
