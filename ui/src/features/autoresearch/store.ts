import { create } from 'zustand'

/**
 * Which hobkin's dashboard shows every run, as `/autoresearch dashboard` opens pi-autoresearch's fullscreen view in Pi's
 * terminal (_specs/080-autoresearch), and which pages show a dashboard now, so that command opens it there instead of
 * asking Pi, which would answer that it works only in a terminal.
 */
interface AutoresearchPanel {
  opened: string | null
  showing: Readonly<Record<string, true>>
  open: (id: string) => void
  close: () => void
  setShowing: (id: string, showing: boolean) => void
}

export const useAutoresearchPanel = create<AutoresearchPanel>((set) => ({
  opened: null,
  showing: {},
  open: (id) => set({ opened: id }),
  close: () => set({ opened: null }),
  setShowing: (id, showing) =>
    set((state) => {
      if (Boolean(state.showing[id]) === showing) return state
      const next = { ...state.showing }
      if (showing) next[id] = true
      else delete next[id]
      // A dashboard that goes takes its opened table with it.
      const closes = !showing && state.opened === id
      return closes ? { showing: next, opened: null } : { showing: next }
    }),
}))
