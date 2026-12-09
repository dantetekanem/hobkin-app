export const historyBadge: Readonly<Record<'main' | 'agent' | 'claude' | 'antigravity', string>>;
export function matchesHistory(row: { title: string; source?: keyof typeof historyBadge }, query: string): boolean;
