import type { AntigravityState } from '#shared/protocol/antigravity.ts'
import { changeAntigravitySettings, type AntigravityWithTiersChange as AntigravityChange } from '#shared/tiers/antigravity.ts'

/** How long the tile waits for the next change before it saves what it has. */
export const SAVE_QUIET_MS = 400

interface Saver {
  /** The settings now shown, or null before the host has answered. */
  current: () => AntigravityState | null
  /** Shows these settings at once. */
  show: (state: AntigravityState) => void
  /** Says why the last save failed, or null when a new one starts. */
  problem: (reason: string | null) => void
  apply: (change: AntigravityChange) => Promise<AntigravityState>
  wait?: number
  later?: (run: () => void, ms: number) => unknown
  cancel?: (timer: unknown) => void
}

const merged = (a: AntigravityChange, b: AntigravityChange): AntigravityChange => ({
  ...a,
  ...b,
  ...(a.kinds || b.kinds ? { kinds: { ...a.kinds, ...b.kinds } } : {}),
  ...(a.tiers || b.tiers ? { tiers: { ...a.tiers, ...b.tiers } } : {}),
})

/**
 * A change shows at once. Changes in quick succession merge and only the merged change is sent, after a short quiet
 * time, so a value the user only passed through is never saved. Saves never overlap. A failed save puts back the last
 * saved settings.
 */
export function createAntigravitySaver(saver: Saver) {
  const { wait = SAVE_QUIET_MS, later = (run, ms) => setTimeout(run, ms), cancel = (timer) => clearTimeout(timer as never) } = saver
  let pending: AntigravityChange | null = null
  let saved: AntigravityState | null = null
  let timer: unknown = null
  let sending = false

  const flush = async () => {
    timer = null
    if (sending || !pending) return
    const change = pending
    pending = null
    sending = true
    try {
      saved = await saver.apply(change)
      saver.show(pending ? { ...saved, settings: changeAntigravitySettings(saved.settings, pending) } : saved)
    } catch (error) {
      pending = null
      if (timer !== null) cancel(timer)
      timer = null
      saver.show(saved!)
      saver.problem(error instanceof Error ? error.message : String(error))
    } finally {
      sending = false
    }
    if (pending && timer === null) void flush()
  }

  return {
    change(change: AntigravityChange) {
      const now = saver.current()
      if (!now) return
      if (!pending && !sending) saved = now
      saver.problem(null)
      pending = pending ? merged(pending, change) : change
      saver.show({ ...now, settings: changeAntigravitySettings(now.settings, change) })
      if (timer !== null) cancel(timer)
      timer = later(() => void flush(), wait)
    },
  }
}
