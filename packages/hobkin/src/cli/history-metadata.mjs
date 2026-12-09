/** Badges and title matching are also used by the native History veil. */
export const historyBadge = Object.freeze({ main: 'Main', agent: 'Agent', claude: 'Claude Code', antigravity: 'Antigravity' });
export function matchesHistory(row, query) {
  return `${row.title} ${historyBadge[row.source ?? 'main']}`.toLowerCase().includes(query.trim().toLowerCase());
}
