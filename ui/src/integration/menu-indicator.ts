/** The icons an integration may give its menu tab instead of its screen's own. */
export const MENU_ICONS = ['target', 'compass', 'check', 'flame', 'puzzle'] as const
export type MenuIcon = (typeof MENU_ICONS)[number]

/** A tab's health: green when good, orange when close, red when failing, grey when nothing is tracked yet. */
export const MENU_TONES = ['ok', 'warn', 'bad', 'quiet'] as const
export type MenuTone = (typeof MENU_TONES)[number]

export interface MenuAsk {
  label: string
  prompt: string
}

export interface MenuItem {
  label: string
  value?: string
  tone?: MenuTone
  /** Clicking the row drafts this in the composer. */
  ask?: string
}

/** What an integration's menu tab shows of its state, cleaned. */
export interface MenuIndicator {
  icon?: MenuIcon
  tone?: MenuTone
  badge?: string
  /** Between 0 and 1. */
  progress?: number
  title?: string
  items?: readonly MenuItem[]
  ask?: MenuAsk
}

const LIMITS = { badge: 12, title: 160, label: 60, value: 16, prompt: 600, askLabel: 48, items: 5 } as const

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null

/** A string trimmed and cut to its limit, or undefined when it is not a string or is blank. */
function text(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, limit) : undefined
}

const tone = (value: unknown): MenuTone | undefined => (MENU_TONES as readonly unknown[]).includes(value) ? (value as MenuTone) : undefined
const icon = (value: unknown): MenuIcon | undefined => (MENU_ICONS as readonly unknown[]).includes(value) ? (value as MenuIcon) : undefined

function progress(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : undefined
}

function item(value: unknown): MenuItem | null {
  const raw = record(value)
  const label = text(raw?.label, LIMITS.label)
  if (!raw || !label) return null
  const value_ = text(raw.value, LIMITS.value)
  const tone_ = tone(raw.tone)
  const ask = text(raw.ask, LIMITS.prompt)
  return { label, ...(value_ ? { value: value_ } : {}), ...(tone_ ? { tone: tone_ } : {}), ...(ask ? { ask } : {}) }
}

function ask(value: unknown): MenuAsk | undefined {
  const raw = record(value)
  const label = text(raw?.label, LIMITS.askLabel)
  const prompt = text(raw?.prompt, LIMITS.prompt)
  return label && prompt ? { label, prompt } : undefined
}

/**
 * What an integration's state slice asks its menu tab to show: `menuByScreen[screenId]` first, else `menu`. Anything
 * that does not fit the contract is dropped, and nothing valid left gives null.
 */
export function menuIndicatorFor(slices: Readonly<Record<string, unknown>>, integrationId: string, screenId: string): MenuIndicator | null {
  const slice = record(slices[integrationId])
  if (!slice) return null
  const raw = record(record(slice.menuByScreen)?.[screenId]) ?? record(slice.menu)
  if (!raw) return null
  const items = Array.isArray(raw.items) ? raw.items.map(item).filter((row): row is MenuItem => row !== null).slice(0, LIMITS.items) : []
  const found: MenuIndicator = {
    icon: icon(raw.icon),
    tone: tone(raw.tone),
    badge: text(raw.badge, LIMITS.badge),
    progress: progress(raw.progress),
    title: text(raw.title, LIMITS.title),
    ...(items.length ? { items } : {}),
    ask: ask(raw.ask),
  }
  const kept = Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined)) as MenuIndicator
  return Object.keys(kept).length ? kept : null
}

/** Whether the tab has a hover card of its own: rows or a footer ask. */
export const hasCard = (indicator: MenuIndicator | null): indicator is MenuIndicator & ({ items: readonly MenuItem[] } | { ask: MenuAsk }) =>
  Boolean(indicator && (indicator.items?.length || indicator.ask))
