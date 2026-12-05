import type { HistoryEntry } from '#shared/commands/registry.ts'

export const historyBadge = { main: 'Main', agent: 'Agent', claude: 'Claude Code', antigravity: 'Antigravity' } satisfies Record<HistoryEntry['source'], string>

export function matchesHistory(row: { title: string; source?: HistoryEntry['source'] }, query: string) {
  return `${row.title} ${historyBadge[row.source ?? 'main']}`.toLowerCase().includes(query.trim().toLowerCase())
}
