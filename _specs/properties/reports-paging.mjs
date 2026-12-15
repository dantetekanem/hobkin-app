import { PAGE, drawnCount, showing } from '../../ui/src/features/reports/paging.ts';

// A partial last page catches accidental rounding up of the number of rows actually drawn.
export default function keepEarlierReports(actions) {
  const total = 3 * PAGE + 1;
  let limit = PAGE;
  for (const action of actions) {
    const index = { next: Math.min(limit, total - 1), back: 0, last: total - 1, boundary: PAGE, missing: -1 }[action];
    const expanded = showing(index, limit);
    const visible = drawnCount(expanded, total);
    if (expanded < limit || expanded % PAGE !== 0 || visible !== Math.min(total, expanded)) return false;
    if (visible <= index || (expanded > limit && expanded - PAGE > index)) return false;
    limit = expanded;
  }
  return true;
}
