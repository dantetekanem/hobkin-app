/**
 * Shared category labels and sort order for routines and reports.
 * Matches `packages/hobkin/src/cli/routine-categories.mjs`; custom valid slugs render in title case.
 */

export const CATEGORY_ORDER = [
  'communication',
  'calendar',
  'finances',
  'health',
  'code',
  'projects',
  'home',
  'life',
  'work',
  'dream',
  'catch-up',
  'general',
] as const

export const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  communication: 'Communication',
  calendar: 'Calendar & Day',
  finances: 'Finances',
  health: 'Health',
  code: 'Code & Dev',
  projects: 'Projects',
  home: 'Home',
  life: 'Life',
  work: 'Work mode',
  dream: 'Dreaming',
  'catch-up': 'Catch-up',
  general: 'General',
}

export const CATEGORY_SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/

export function validCategory(value: unknown): value is string {
  return typeof value === 'string' && CATEGORY_SLUG.test(value)
}

export function categoryLabel(category: string): string {
  if (Object.hasOwn(CATEGORY_LABELS, category)) return CATEGORY_LABELS[category]!
  return category
    .split('-')
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ')
}

export function compareCategories(left: string, right: string): number {
  const a = CATEGORY_ORDER.indexOf(left as (typeof CATEGORY_ORDER)[number])
  const b = CATEGORY_ORDER.indexOf(right as (typeof CATEGORY_ORDER)[number])
  if (a !== -1 && b !== -1) return a - b
  if (a !== -1) return -1
  if (b !== -1) return 1
  return left.localeCompare(right)
}
