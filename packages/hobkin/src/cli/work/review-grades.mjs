import { isDeepStrictEqual } from 'node:util';
import { keptReview } from './classified.mjs';
import { readItems, updateItem } from './store.mjs';
import { readUnmerged } from './unmerged.mjs';

/**
 * The door Change Review's ratings come in by (spec 063). After a change's review finishes, the host calls `recordGrades` with its five scores and
 * kind. It is not a `hobkin work` command and no tool names it, and the `item` command takes no `review` from a run, so no
 * agent writes a grade. YOLO mode reads a review only when it says `by: 'change-review'`, which only this writes.
 */

export const GRADED_BY = 'change-review';
const fullCommit = /^[0-9a-f]{40}$/;

/** Native grades without a verified pending range predate the provenance check. Keep them as history only. */
export function gradesMatch(review, unit, stack) {
  return review?.by === GRADED_BY && fullCommit.test(unit?.diffBase ?? '') && !unit.readFailed
    && unit.homeActionable !== false && unit.sha === review.head && review.base !== review.head
    && review.base === (unit.kind !== 'pr' && stack?.below ? stack.base : unit.diffBase) && fullCommit.test(review.base ?? '');
}

const numbered = /^_specs\/\d{3}-[\w-]+\/spec\.md$/;
const modulePath = /^_specs\/tla\/(?:[\w-]+\/)+[\w-]+\.tla$/;
const testPath = /^(?:[\w-]+\/)*(?:test|tests|__tests__)\/(?:[\w-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/;
const listOf = (list, pattern) => Array.isArray(list) && list.length > 0 && list.every(path => typeof path === 'string' && pattern.test(path));
/**
 * What a review of proof work says it matched: a numbered spec, the models that cover it and the tests that compare them with the code. It is
 * kept with the ratings as what the review saw. It decides no merge: proof work lands on Hobkin's own checks (`proof-lane.mjs`).
 */
export const isProofCoverage = receipt => Boolean(receipt) && numbered.test(receipt.spec) && listOf(receipt.models, modulePath) && listOf(receipt.tests, testPath);
// Finished work waiting to merge, as a branch or as its own pull request.
const FINISHED = ['branch', 'pr'];

/** The commit the last survey read for the item's branch or pull request, or null when it read none. */
function currentHead(root, slug, item) {
  const kind = item.state === 'pr' ? 'pr' : 'branch';
  const unit = (readUnmerged(root).projects[slug]?.open ?? []).find(open => open.kind === kind && open.branch === item.branch);
  return unit?.sha ?? null;
}

/** A replacement assessment cannot keep shipping on the scores it is replacing. The item log retains the old record. */
export function withdrawGrades(root, slug, id, head, base) {
  const review = readItems(root, slug).find(entry => entry.id === id)?.review;
  if (review?.by === GRADED_BY && review.head === head && review.base === base) updateItem(root, slug, id, { review: null });
}

/**
 * Keeps a change's five scores, its kind and the commit they were made at, as the review of the change at that commit. The answer must carry
 * every score with a line of evidence, a kind and a full commit (`assertReview`). The item must exist and be finished work, and the commit must
 * be the one the survey last read for it, unless the survey has read none. Answers the review as kept, with `by` and `at`. The host sends every
 * rating again after it starts, so one the item holds already is left as it is, with the time it was made.
 */
export function recordGrades(root, slug, id, grades, now = Date.now()) {
  const kept = keptReview(grades);
  const item = readItems(root, slug).find(entry => entry.id === id);
  if (!item) throw Error(`There is no item ${id} on ${slug} to rate.`);
  if (!FINISHED.includes(item.state)) throw Error(`"${item.title}" is ${item.state}, not finished work, so it has nothing to rate yet.`);
  const head = currentHead(root, slug, item);
  if (head && kept.head !== head) throw Object.assign(Error(`The ratings are for ${kept.head.slice(0, 7)}, and "${item.title}" is at ${head.slice(0, 7)} now.`), { code: 'STALE_SURVEY_HEAD' });
  if (!fullCommit.test(grades.base ?? '') || grades.base === grades.head) throw Error('Ratings need the base of the exact pending comparison.');
  if (kept.decision?.candidate?.base && kept.decision.candidate.base !== grades.base) {
    throw Error('Ratings decision base does not match the pending comparison base.');
  }
  const decisionBlocksProof = kept.decision && (kept.decision.proof === 'missing' || kept.decision.proof === 'contradicted');
  const coverage = isProofCoverage(grades.proofCoverage) && !kept.missing && !decisionBlocksProof ? { proofCoverage: grades.proofCoverage } : {};
  const review = { ...kept, base: grades.base, ...coverage, by: GRADED_BY, at: new Date(now).toISOString() };
  if (isDeepStrictEqual({ ...item.review, at: review.at }, review)) return item.review;
  updateItem(root, slug, id, { review }, now);
  return review;
}
