import type { IntegrationCatalogEntry, ReviewedScreen } from '#shared/protocol/messages.ts'

export interface ActivityRow {
  kind: 'integration'
  key: string
  at: number
  title: string
  text: string
  style: 'step' | 'reply' | 'working'
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Revisions, never conversation text, travel in the public window state. */
export function sourceKeys(id: string, screens: readonly Pick<ReviewedScreen, 'integration' | 'agentActivity'>[],
  slices: Record<string, unknown>, catalog?: readonly IntegrationCatalogEntry[] | null) {
  const sources = new Map<string, string>()
  function add(integration: string) {
    const part = slices[integration]
    if (!record(part) || !record(part.agentActivity)) return
    const revision = part.agentActivity[id]
    if (typeof revision === 'string' && revision && revision.length <= 160) sources.set(integration, revision)
  }
  for (const screen of screens) if (screen.agentActivity === true) add(screen.integration)
  for (const entry of catalog ?? []) if (entry.running && entry.agentActivity === true) add(entry.id)
  return [...sources]
}

/** No markup, tools, links or assistant turn metadata from an external part. */
export function activityRows(source: string, id: string, answer: unknown): ActivityRow[] {
  if (!record(answer) || answer.id !== id || !Array.isArray(answer.items)) return []
  const seen = new Set<string>()
  const rows: ActivityRow[] = []
  for (const item of answer.items.slice(-256)) {
    if (!record(item)) continue
    const { key, at, title, text, kind } = item
    if (typeof key !== 'string' || !key || key.length > 160 || seen.has(key) ||
        typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 || at > 8.64e15 ||
        typeof title !== 'string' || !title.trim() || title.length > 240 || typeof text !== 'string' || !text.trim() ||
        (kind !== 'step' && kind !== 'reply' && kind !== 'working')) continue
    seen.add(key)
    rows.push({ kind: 'integration', key: 'activity:' + source + ':' + key, at, title, text: text.slice(0, 8192), style: kind })
  }
  return rows
}

/** Preserve undated steps, stable ordinary keys and scroll position. Merge before grouping schedule runs. */
export function interleaveActivity<Row>(rows: readonly Row[], extra: readonly ActivityRow[], timeOf: (row: Row) => number | null): readonly (Row | ActivityRow)[] {
  if (!extra.length) return rows
  const merged: (Row | ActivityRow)[] = []
  let index = 0
  for (const row of rows) {
    const at = timeOf(row)
    if (at !== null) while (index < extra.length && extra[index]!.at < at) merged.push(extra[index++]!)
    merged.push(row)
  }
  return merged.concat(extra.slice(index))
}
