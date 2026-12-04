/** One green, light and dark, for what an agent reads, searches, edits and writes: the user wants them the same. */
const GREEN = ['#426421', '#b7db87'] as const

/**
 * The number in a row that adds steps up, "Read 3 files" or a script's "3 read": a whiter gold beside the tool's
 * color, with the rest of the words plain (the user, 2026-12-03: "3 in a more white golden color").
 */
export const COUNT_COLOR = 'light-dark(#7a5c12, #f3e2b0)'

/** The lines a read took after its path, host.ts:1184-1238: a yellow orange (the user, 2026-12-03). */
export const RANGE_COLOR = 'light-dark(#9a5a07, #f5b04b)'

/** Tools whose names have a color of their own. A command has none: its line is read as it is. */
export const TOOL_COLORS = {
  codemode: ['#6848a5', '#c4afff'],
  read: GREEN,
  edit: GREEN,
  write: GREEN,
  grep: GREEN,
  find: GREEN,
  ls: ['#365c95', '#a6caff'],
  search: GREEN,
  web_search: GREEN,
  web_read: GREEN,
  agentic_search: GREEN,
  sparsity_scan: GREEN,
  sparsity_collect: GREEN,
} as const

export type ToolColors = Record<string, string>

export function toolColorKey(name: string): string {
  return name.trim().toLowerCase()
}

export function isToolColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

export function validToolName(name: string): boolean {
  return /^[a-z0-9_][a-z0-9_.:-]{0,99}$/i.test(name)
}

/** Storage is untrusted, and only literal hex colors reach the transcript. */
export function readToolColors(value: unknown): ToolColors {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([name, color]) => validToolName(name) && isToolColor(color)).map(([name, color]) => [toolColorKey(name), (color as string).toLowerCase()]))
}

export function defaultToolColor(name: string, theme?: 'light' | 'dark'): string {
  const key = toolColorKey(name)
  if (!Object.hasOwn(TOOL_COLORS, key)) return theme ? (theme === 'dark' ? '#f0ead6' : '#16181f') : 'var(--hb-text)'
  const [light, dark] = TOOL_COLORS[key as keyof typeof TOOL_COLORS]
  return theme ? (theme === 'dark' ? dark : light) : `light-dark(${light}, ${dark})`
}

/** The color a tool's name is drawn in, or none, so a tool with no color of its own reads as the words around it. */
export function colorOfTool(colors: ToolColors, name: string): string | undefined {
  const key = toolColorKey(name)
  const color = Object.hasOwn(colors, key) ? colors[key] : undefined
  if (isToolColor(color)) return color
  return Object.hasOwn(TOOL_COLORS, key) ? defaultToolColor(name) : undefined
}
