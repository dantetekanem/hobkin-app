import { CRITERIA, scoresOf } from './classified.mjs';
import { oneRead } from './one-read.mjs';
import { projectChangeRows } from './reads.mjs';
import { readItems, chosenProjects } from './store.mjs';
import { readUnmerged } from './unmerged.mjs';

const full = /^[0-9a-f]{40}$/;
const exact = (values, match, message) => {
  const found = values.filter(match);
  if (found.length !== 1) throw Error(message);
  return found[0];
};
const quality = (review, head, matches) => {
  if (!review) return { state: 'not-graded', head: null, rate: null, grades: CRITERIA.map(criterion => ({criterion, score: null, evidence: null})) };
  const grades = CRITERIA.map(criterion => ({criterion, score: review.scores?.[criterion]?.score ?? null, evidence: review.scores?.[criterion]?.evidence ?? null}));
  const complete = grades.every(g => Number.isInteger(g.score) && g.score >= 1 && g.score <= 10);
  const scored = complete && (review.rate === undefined || review.floors === undefined) ? scoresOf(review) : null;
  return {
    state: matches && full.test(head ?? '') && review.head === head ? 'current' : 'historical',
    head: review.head ?? null, base: review.base ?? null, source: review.by ?? 'legacy', kind: review.kind ?? null,
    rate: complete ? review.rate ?? scored.rate : null, grades,
    missing: review.missing ?? null, floors: complete ? review.floors ?? scored.floors : [],
  };
};

/** Saved survey projection only. No git refresh, review request, or action. */
export function showChange(root, [slug, itemId, flag, ...extra]) {
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug ?? '') || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(itemId ?? '') || extra.length || flag !== undefined && !['--grades', '--actions'].includes(flag)) throw Error('Usage: hobkin work change show PROJECT ITEM [--actions|--grades]');
  return oneRead(() => {
    const project = exact(chosenProjects(root), p => p.slug === slug, 'Exact chosen project not found.');
    const items = readItems(root, slug);
    const item = exact(items, i => i.id === itemId, 'Exact item not found.');
    const unmerged = readUnmerged(root);
    const units = unmerged.projects[slug]?.open ?? [];
    const row = exact(projectChangeRows(root, project, items, units), r => r.slug === slug && r.item === itemId, 'Exact finished change not found.');
    const unit = units.filter(u => u.branch === row.branch && u.sha === row.head);
    if (unit.length > 1) throw Error('Ambiguous saved change head.');
    const head = row.head ?? null;
    const current = row.review && !row.review.stale ? quality(row.review, head, true) : null;
    const historical = item.review && (!current || item.review.head !== head) ? quality(item.review, head, false) : null;
    const identity = { project: slug, item: itemId, key: `${slug}:${itemId}`, title: row.title, branch: row.branch, head, schedulingGrade: row.grade ?? null };
    const grades = { current: current ?? {...quality(null), state: head ? 'not-graded' : 'head-not-sampled'}, historical, safety: row.safety ?? null, letterQuality: row.quality ?? null };
    const actions = {
      window: `hobkin open work --section finished --item ${slug}:${itemId}${full.test(head ?? '') ? ` --head ${head}` : ''} --part details`,
      tryIt: `hobkin work try ${slug} ${itemId}`, review: 'Open the exact row in the native window; review preparation and review again are separate human actions.',
      reply: 'Exact native row: human action; no note is sent by showing it.', proof: 'Exact native row: human action; no proof is started by showing it.',
      pullRequest: row.pr ?? null, pullRequestHandoff: 'Open the saved PR link in the native row; no browser is started by showing it.',
      merge: 'Protected exact-head action; inspect the native choices before acting.',
    };
    if (flag === '--grades') return { ...identity, grades };
    if (flag === '--actions') return { ...identity, actions, gap: row.gap, behind: row.behind, conflict: row.conflict, stack: row.stack };
    return { ...identity, savedSurveyAt: unmerged.at, grades, actions, about: row.about, note: row.left, proof: row.proof, size: row.size, stack: row.stack, gap: row.gap, behind: row.behind, conflict: row.conflict, models: row.models ?? [], pr: row.pr ?? null };
  });
}
