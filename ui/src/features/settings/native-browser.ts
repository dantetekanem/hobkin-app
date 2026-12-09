import { create } from 'zustand'
import { runCommand } from '../../lib/host/client.ts'

/**
 * The opt-in "Use native Hobkin browser" switch. hobkin keeps it in config.json (off by default) so fresh setups
 * and other machines let Pi and other agents fall back to Chrome and their own default tooling.
 */

export const NATIVE_BROWSER_SAYS =
  'Let agents browse, sign in, and inspect pages in Hobkin’s built-in Canvas browser. When off, Pi and other agents fall back to Chrome and their own default tooling.'

/** The tile's heading. Until hobkin answers it reads as off, which is how every home starts. */
export const nativeBrowserValue = (on: boolean | null): string => (on ? 'On' : 'Off')

interface NativeBrowserState {
  /** hobkin's switch, or null until it has been read. */
  on: boolean | null
  saving: boolean
  /** Why the last read or save did not work, or null. */
  problem: string | null
  load: () => Promise<void>
  /** Moves the switch at once, and back when hobkin does not save it. */
  turn: (on: boolean) => Promise<void>
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Counts clicks, so a read that comes back after one does not undo it. */
let turns = 0
let reads = 0

export const useNativeBrowser = create<NativeBrowserState>()((set, get) => ({
  on: null,
  saving: false,
  problem: null,
  load: async () => {
    // Integration status can change during an optimistic click. A read started while
    // that click is still saving must not replace it with an older host value.
    if (get().saving) return
    const before = turns, read = ++reads
    try {
      const { on } = await runCommand('native-browser.read')
      if (turns === before && reads === read && !get().saving) set({ on, problem: null })
    } catch (error) {
      if (turns === before && reads === read && !get().saving) set({ problem: reason(error) })
    }
  },
  turn: async (on) => {
    const turn = ++turns
    const before = get().on
    set({ on, saving: true, problem: null })
    try {
      const saved = await runCommand('native-browser.set', { on })
      if (turn === turns) set({ on: saved.on, saving: false })
    } catch (error) {
      if (turn === turns) set({ on: before, saving: false, problem: `Not saved: ${reason(error)}` })
    }
  },
}))
