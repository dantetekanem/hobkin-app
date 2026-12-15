import { localDay, SHIP_FIRST_AT, workloadOf } from './store.mjs';

/** How much finished work may wait on a project before new work there holds, unless the user sets another number. */
export { SHIP_FIRST_AT };

// Rows the Done tab lists to land. A layer with one under it that has not landed has the gap `stacked`, so only the layer that can land counts.
const gapsThatMove = ['land', 'rebase', 'unlanded'];

export const pileOf = rows => rows.filter(({ gap }) => gapsThatMove.includes(gap));

const newWorkToday = ({ ship }, now) => ship?.newWorkOn === localDay(now);

/**
 * `pile` is the total for Done. Each project reaches the bar on its own; `holding` means at least one did, and nothing running stops.
 * The user's workload sets the bar or turns it off, and the user can still let new work start for the rest of the day.
 */
export function shipFirst(rows, mode, now) {
  const waiting = pileOf(rows);
  const pile = waiting.length;
  const { shipFirst: on, shipFirstAt: bar } = workloadOf(mode);
  const counts = new Map();
  if (on && pile >= bar && !newWorkToday(mode, now)) {
    for (const { slug } of waiting) {
      if (slug) counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
  }
  const heldProjects = [...counts.keys()].filter(slug => counts.get(slug) >= bar).sort();
  const holding = heldProjects.length > 0;
  const held = heldProjects.map(slug => `${slug} (${counts.get(slug)} finished and waiting)`);
  const line = holding ? `Shipping first: ${held.join(', ')}. New work on each listed project starts below ${bar}.` : null;
  return { pile, bar, holding, line, heldProjects };
}

export const holdsProject = ({ heldProjects }, slug) => Boolean(slug) && heldProjects.includes(slug);
