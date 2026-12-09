import { create } from 'zustand'

interface ViewerState {
  /** The file the viewer shows, or last showed: it stays while the sheet leaves, so it does not empty as it goes. */
  path: string | null
  open: boolean
  /** A distinct read, even if the same link is opened again while its last sheet is leaving. */
  generation: number
  openFile: (path: string) => void
  closeViewer: () => void
}

/** The file viewer sheet: which file, and whether it is open. Not kept between runs. */
export const useViewer = create<ViewerState>()((set) => ({
  path: null,
  open: false,
  generation: 0,
  openFile: (path) => set(state => ({ path, open: true, generation: (state.generation ?? 0) + 1 })),
  closeViewer: () => set({ open: false }),
}))
