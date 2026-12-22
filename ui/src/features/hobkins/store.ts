import type { AutoresearchLaunch } from 'hobkin/src/cli/autoresearch-launch-contract.mjs'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { AntigravityTiers } from '#shared/tiers/antigravity.ts'
import type { ClaudeTiers } from '#shared/tiers/claude-code.ts'
import type { HobkinEngine } from '#shared/protocol/hobkins.ts'
import type { AntigravityChoice, ClaudeChoice, EngineChoice } from './rules.ts'

/** A hobkin this window started. It starts with no message, so its first turn begins on its page. */
interface StartedHobkin {
  id: string
  warning?: string
}

/** A prompt the sheet carries from the full prompt editor: its words become the new hobkin's first message. */
export interface SheetPrompt {
  text: string
  /** How many images the draft holds. `hobkin.start` takes none, so they stay in the draft. */
  images: number
  /** The hobkin started with these words, so they leave the editor. Never called when the sheet closes or the start is refused. */
  onStarted: () => void
}

interface LaunchRoutes {
  claude?: { installed: boolean; tiers: ClaudeTiers }
  antigravity?: { installed: boolean; tiers: AntigravityTiers }
}

type LastChoice = { cwd: string | null; engine: EngineChoice | null; claude?: ClaudeChoice; antigravity?: AntigravityChoice }

function withEngine(last: LastChoice, engine: EngineChoice): LastChoice {
  if (engine.kind === 'autoresearch') return last
  return {
    ...last,
    // ⌘N + Enter should not silently start another Persistent chat. Keep the model, not the opt-in.
    engine: engine.kind === 'pi' && engine.effort === 'persistent' ? { ...engine, effort: null } : engine,
    ...(engine.kind === 'claude' && engine.model && engine.effort && { claude: { model: engine.model, effort: engine.effort } }),
    ...(engine.kind === 'antigravity' && engine.model && engine.effort && { antigravity: { model: engine.model, effort: engine.effort } }),
  }
}

export type PreparedAutoresearch = AutoresearchLaunch & { cwd: string; pin: string | null; home: string; epoch: number }

interface NewHobkinState {
  prepared: PreparedAutoresearch | null
  prepare: (draft: PreparedAutoresearch) => void
  /** The New hobkin sheet is open. */
  open: boolean
  /** The prompt this opening of the sheet carries, or null for Command+N. Kept while the sheet leaves, so it keeps its size. */
  prompt: SheetPrompt | null
  /** The last folder and ordinary engine. Autoresearch is only selected for one launch. */
  last: LastChoice
  /** Last known tier routing for this host, not account or execution permissions. */
  routes: (LaunchRoutes & { home: string }) | null
  cacheRoutes: (home: string, routes: LaunchRoutes) => void
  selectEngine: (engine: EngineChoice) => void
  /** The hobkin this window started last. Its page waits for it rather than saying it ended. */
  started: (StartedHobkin & { onClaude: boolean; onAntigravity?: true }) | null

  /** Opens the sheet, carrying a prompt from the editor, or none. */
  openSheet: (prompt?: SheetPrompt) => void
  closeSheet: () => void
  /**
   * A hobkin was started with these choices, and the prompt the sheet carried went with it. `ranOn` is its engine when the
   * destination fixed one, so its page shows the right companion without changing the next local start.
   */
  remember: (started: StartedHobkin, cwd: string, engine: EngineChoice, ranOn?: HobkinEngine) => void
}

/**
 * The New hobkin sheet (Command+N) and its last folder and engine in the window's storage, as the tiers are
 * (`tiers/store.ts`). See _specs/034-durable-hobkins.
 */
export const useNewHobkin = create<NewHobkinState>()(
  persist(
    (set, get) => ({
      open: false,
      prepared: null,
      prepare: draft => set({ prepared: draft, open: true, prompt: draft.goal ? { text: draft.goal, images: 0, onStarted: () => {} } : null }),
      prompt: null,
      last: { cwd: null, engine: null },
      started: null,
      routes: null,
      cacheRoutes: (home, update) => set(({ routes }) => ({ routes: { ...(routes?.home === home && routes), home, ...update } })),
      selectEngine: (engine) => { if (engine.kind !== 'autoresearch') set(({ last }) => ({ last: withEngine(last, engine) })) },
      openSheet: (prompt) => set({ open: true, prompt: prompt ?? null, prepared: null }),
      closeSheet: () => set({ open: false, prepared: null }),
      remember: (started, cwd, engine, ranOn) => {
        get().prompt?.onStarted()
        const { kind } = ranOn ?? engine
        set(({ last }) => ({
          started: {
            ...started,
            onClaude: kind === 'claude',
            ...(kind === 'antigravity' ? { onAntigravity: true as const } : {}),
          },
          last: { ...(ranOn ? last : withEngine(last, engine)), cwd },
        }))
      },
    }),
    {
      name: 'hobkin-client-new-hobkin',
      version: 2,
      partialize: ({ last, routes }) => ({ last, routes }),
      migrate: (saved) => {
        const last = (saved as Pick<NewHobkinState, 'last'> | null)?.last ?? { cwd: null, engine: null }
        return { last: last.engine?.kind === 'autoresearch' ? { ...last, engine: null } : last }
      },
    },
  ),
)
