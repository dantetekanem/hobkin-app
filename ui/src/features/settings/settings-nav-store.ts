import { create } from 'zustand'
import type { SettingsSection } from '#shared/protocol/ui-drive-settings.ts'
import { blockForLabel, blockForSection, type SettingsCategoryId } from './settings-registry.ts'

export interface SettingsJumpRequest {
  /** Exact `section[aria-label]` or `data-settings-subblock` target. */
  readonly label: string
  readonly subBlockAnchor?: string
  readonly nonce: number
}

interface SettingsNavState {
  query: string
  activeCategory: SettingsCategoryId
  highlightedAnchor: string | null
  pendingJump: SettingsJumpRequest | null
  /** Auto-expand flags driven by Finder matches; read by SubscriptionsTile / ToolColorSettings. */
  expandToolColors: boolean
  expandSubscriptions: boolean
  setQuery: (query: string) => void
  clearQuery: () => void
  setActiveCategory: (category: SettingsCategoryId) => void
  setExpandHints: (hints: { toolColors: boolean; subscriptions: boolean }) => void
  flashHighlight: (anchor: string | null) => void
  requestJump: (label: string, subBlockAnchor?: string) => void
  consumeJump: (nonce: number) => void
  clearFilterIfNeeded: (sectionOrLabel?: SettingsSection | string) => void
}

let jumpNonce = 0

export const useSettingsNav = create<SettingsNavState>((set, get) => ({
  query: '',
  activeCategory: 'appearance',
  highlightedAnchor: null,
  pendingJump: null,
  expandToolColors: false,
  expandSubscriptions: false,
  setQuery: (query) => set({ query }),
  clearQuery: () => set({ query: '', expandToolColors: false, expandSubscriptions: false }),
  setActiveCategory: (activeCategory) => {
    if (get().activeCategory !== activeCategory) set({ activeCategory })
  },
  setExpandHints: ({ toolColors, subscriptions }) => {
    const state = get()
    if (state.expandToolColors !== toolColors || state.expandSubscriptions !== subscriptions) {
      set({ expandToolColors: toolColors, expandSubscriptions: subscriptions })
    }
  },
  flashHighlight: (highlightedAnchor) => set({ highlightedAnchor }),
  requestJump: (label, subBlockAnchor) => {
    const block = blockForLabel(label)
    const nextCategory = block?.category ?? get().activeCategory
    set({
      query: '',
      expandToolColors: false,
      expandSubscriptions: false,
      activeCategory: nextCategory,
      pendingJump: { label, subBlockAnchor, nonce: ++jumpNonce },
    })
  },
  consumeJump: (nonce) => {
    if (get().pendingJump?.nonce === nonce) set({ pendingJump: null })
  },
  clearFilterIfNeeded: (sectionOrLabel) => {
    const state = get()
    const block = sectionOrLabel
      ? (blockForSection(sectionOrLabel as SettingsSection) ?? blockForLabel(sectionOrLabel))
      : undefined
    const nextCategory = block?.category ?? state.activeCategory
    if (state.query || nextCategory !== state.activeCategory) {
      set({
        query: '',
        expandToolColors: false,
        expandSubscriptions: false,
        activeCategory: nextCategory,
      })
    }
  },
}))
