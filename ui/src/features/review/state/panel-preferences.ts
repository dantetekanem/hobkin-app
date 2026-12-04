import { createStore } from 'zustand/vanilla'
import { readMode } from '../story/mode.ts'
import type { MemoryState, ReviewMemoryStore } from './memory.ts'

type Layout = Pick<MemoryState, 'panelShare' | 'splitDiff' | 'panelPinned' | 'reviewMode'>
function panelLayout(value: unknown): Layout {
  const v = (value ?? {}) as Partial<Layout>
  return {
    panelShare: typeof v.panelShare === 'number' && Number.isFinite(v.panelShare) ? Math.min(.7, Math.max(.2, v.panelShare)) : null,
    splitDiff: v.splitDiff === true, panelPinned: v.panelPinned === true, reviewMode: readMode(v.reviewMode),
  }
}

const same = (a: Layout, b: Layout) => a.panelShare === b.panelShare && a.splitDiff === b.splitDiff && a.panelPinned === b.panelPinned && a.reviewMode === b.reviewMode

/** The review itself loads on demand. Keep only these four global choices available to the settings file. */
const cacheKey = 'hobkin-review-panel'
function cache(layout: Layout) {
  try { localStorage.setItem(cacheKey, JSON.stringify(layout)) } catch { /* Optional offline mirror. */ }
}
export const panelPreferences = createStore<Layout>(() => {
  try {
    const kept = localStorage.getItem(cacheKey)
    if (kept) return panelLayout(JSON.parse(kept))
    // One-time migration from the old mixed store. Future starts need not parse per-review notes or graphs.
    const layout = panelLayout(JSON.parse(localStorage.getItem('hobkin-client-review') ?? 'null')?.state)
    cache(layout)
    return layout
  } catch { return panelLayout(null) }
})
panelPreferences.subscribe(cache)

export function applyPanelLayout(value: unknown) {
  const next = panelLayout(value)
  if (!same(next, panelPreferences.getState())) panelPreferences.setState(next, true)
}

export function bindPanelLayout(memory: ReviewMemoryStore) {
  const restore = (next: Layout) => { if (!same(next, memory.getState())) memory.setState(next) }
  restore(panelPreferences.getState())
  const a = memory.subscribe((now, before) => { if (!same(now, before)) applyPanelLayout(now) })
  const b = panelPreferences.subscribe(restore)
  return () => { a(); b() }
}
