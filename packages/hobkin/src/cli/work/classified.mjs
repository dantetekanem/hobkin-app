import { specName } from './proofs.mjs';

/**
 * What a review says of a finished change, beside its grade: five scores from 1 to 10, each with a line of evidence, and the kind of change it is.
 * The review sends the scores and Hobkin works out the rest here, so no run can send a rate. A score says how well a question is answered, and
 * never how risky the change is: that is the review's level.
 */

/** The five questions, in the order a card says them. */
export const CRITERIA = ['coverage', 'proof', 'safety', 'visibility', 'rollback'];
export const KINDS = ['performance', 'bug-fix', 'state-machine', 'package-update', 'small-change', 'feature', 'unclear'];
/** The kinds small enough to merge by themselves. A feature, and anything a review could not place, keeps asking the user. */
export const SMALL_KINDS = KINDS.slice(0, 5);

// A deploy or data risk is the harm an average hides, a regression the monitoring would not show goes unseen, and a change that is slow to undo
// needs a person.
// A 4 or less means the review found that part missing or wrong.
export const USUAL_FLOORS = { coverage: 5, proof: 5, safety: 8, visibility: 7, rollback: 7 };
// A model Hobkin checked broke at the change's head, so the proof it was given shows the change wrong.
const BROKEN_MODEL_PROOF = 3;
const COMMIT = /^[0-9a-f]{40}$/;
const HEX_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LONGEST_LINE = 400;
const MAX_FACTS = 64;
const MAX_REQUIREMENTS = 100;
const MAX_EVIDENCE_IDS = 200;
const MAX_BLOCKING_REASONS = 100;
// What a review wrote would raise a score, in the limits it writes them in.
const MOST_ITEMS = 5;
const LONGEST_ITEM_LINE = 200;
const LONGEST_PLACE = 300;
const HIGHEST_GAIN = 9;
const EFFORTS = ['small', 'medium', 'large'];
const DECISION_RISKS = ['safe', 'risky', 'unknown'];
const DECISION_PROOFS = ['demonstrated', 'missing', 'contradicted', 'not-applicable'];
const DECISION_ELIGIBILITIES = ['eligible', 'held'];
const REQUIREMENT_STATES = ['proven', 'missing', 'contradicted', 'unknown'];

const isScore = score => Number.isInteger(score) && score >= 1 && score <= 10;
const isOneLine = text => typeof text === 'string' && text.trim().length > 0 && text.trim().length <= LONGEST_LINE && !/[\r\n]/.test(text.trim());
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function keptLineList(list, label, max) {
  if (!Array.isArray(list) || !list.every(isOneLine)) {
    throw Error(`${label} must be an array of non-empty one-line strings.`);
  }
  return [...new Set(list.map(item => item.trim()))].slice(0, max);
}

const isItemLine = (text, longest = LONGEST_ITEM_LINE) => isOneLine(text) && text.trim().length <= longest;
/** `path:line` at the change's head, or `project`. */
const isPlace = at => isItemLine(at, LONGEST_PLACE) && /^(?:project|.+:[1-9]\d*)$/.test(at.trim());
const isGain = gain => Number.isInteger(gain) && gain >= 1 && gain <= HIGHEST_GAIN;

/** What would raise a score, the first five that hold. A malformed one is left out and refuses nothing: the scores stand without it. */
function keptItems(items) {
  if (!Array.isArray(items)) return [];
  return items.flatMap(item => {
    const { at, do: action, why, gain, effort } = item ?? {};
    const holds = isPlace(at) && isItemLine(action) && isItemLine(why) && isGain(gain) && EFFORTS.includes(effort);
    return holds ? [{ at: at.trim(), do: action.trim(), why: why.trim(), gain, effort }] : [];
  }).slice(0, MOST_ITEMS);
}

function keptRequirement(requirement) {
  if (!isPlainObject(requirement)) throw Error('Each decision requirement must be an object.');
  const { id, summary, mandatory, state, evidenceIds, expected, observed, digest } = requirement;
  if (!isOneLine(id)) throw Error('Each decision requirement needs a one-line id.');
  if (!isOneLine(summary)) throw Error('Each decision requirement needs a one-line summary.');
  if (typeof mandatory !== 'boolean') throw Error('Each decision requirement needs a boolean mandatory flag.');
  if (!REQUIREMENT_STATES.includes(state)) throw Error(`Each decision requirement state must be one of: ${REQUIREMENT_STATES.join(', ')}.`);
  const keptEvidenceIds = keptLineList(evidenceIds, 'decision requirement evidenceIds', MAX_FACTS);
  if (expected !== undefined && expected !== null && !isOneLine(expected)) throw Error('decision requirement expected must be a one-line string.');
  if (observed !== undefined && observed !== null && !isOneLine(observed)) throw Error('decision requirement observed must be a one-line string.');
  if (digest !== undefined && digest !== null && !isOneLine(digest)) throw Error('decision requirement digest must be a one-line string.');
  return {
    id: id.trim(),
    summary: summary.trim(),
    mandatory,
    state,
    evidenceIds: keptEvidenceIds,
    ...(expected ? { expected: expected.trim() } : {}),
    ...(observed ? { observed: observed.trim() } : {}),
    ...(digest ? { digest: digest.trim() } : {}),
  };
}

function keptException(exception) {
  if (!isPlainObject(exception)) throw Error('decision.exception must be an object.');
  const { by, scope, reason, expiresAt } = exception;
  if (!isOneLine(by)) throw Error('decision.exception.by must be a one-line string.');
  if (!isOneLine(scope)) throw Error('decision.exception.scope must be a one-line string.');
  if (!isOneLine(reason)) throw Error('decision.exception.reason must be a one-line string.');
  if (!isOneLine(expiresAt) || Number.isNaN(Date.parse(expiresAt.trim()))) {
    throw Error('decision.exception.expiresAt must be a valid ISO timestamp.');
  }
  return { by: by.trim(), scope: scope.trim(), reason: reason.trim(), expiresAt: expiresAt.trim() };
}

function keptDecision(decision, head) {
  if (!isPlainObject(decision)) throw Error('decision must be an object.');
  const { policyVersion, candidate, risk, proof, eligibility, requirements, evidenceIds, blockingReasons, nextAction, exception } = decision;
  if (policyVersion !== 1) throw Error('decision.policyVersion must be 1.');
  if (!isPlainObject(candidate) || !COMMIT.test(candidate.head ?? '')) {
    throw Error('decision.candidate needs head as a full 40-character commit SHA.');
  }
  if (head && candidate.head !== head) throw Error('decision.candidate.head must match the review head.');
  if (candidate.base !== undefined && candidate.base !== null && !COMMIT.test(candidate.base)) {
    throw Error('decision.candidate.base must be a full 40-character commit SHA.');
  }
  if (candidate.effectiveTree !== undefined && candidate.effectiveTree !== null && !HEX_OID.test(candidate.effectiveTree)) {
    throw Error('decision.candidate.effectiveTree must be a git tree OID.');
  }
  if (!DECISION_RISKS.includes(risk)) throw Error(`decision.risk must be one of: ${DECISION_RISKS.join(', ')}.`);
  if (!DECISION_PROOFS.includes(proof)) throw Error(`decision.proof must be one of: ${DECISION_PROOFS.join(', ')}.`);
  if (!DECISION_ELIGIBILITIES.includes(eligibility)) throw Error(`decision.eligibility must be one of: ${DECISION_ELIGIBILITIES.join(', ')}.`);
  if (!Array.isArray(requirements)) throw Error('decision.requirements must be an array.');
  const keptRequirements = requirements.slice(0, MAX_REQUIREMENTS).map(keptRequirement);
  const keptEvidenceIds = keptLineList(evidenceIds, 'decision.evidenceIds', MAX_EVIDENCE_IDS);
  const keptBlockingReasons = keptLineList(blockingReasons, 'decision.blockingReasons', MAX_BLOCKING_REASONS);
  if (nextAction !== undefined && nextAction !== null && !isOneLine(nextAction)) {
    throw Error('decision.nextAction must be a one-line string or null.');
  }
  const keptExc = exception !== undefined && exception !== null ? keptException(exception) : null;
  return {
    policyVersion,
    candidate: {
      ...(candidate.base ? { base: candidate.base } : {}),
      head: candidate.head,
      ...(candidate.effectiveTree ? { effectiveTree: candidate.effectiveTree } : {}),
    },
    risk,
    proof,
    eligibility,
    requirements: keptRequirements,
    evidenceIds: keptEvidenceIds,
    blockingReasons: keptBlockingReasons,
    nextAction: nextAction ? nextAction.trim() : null,
    ...(keptExc ? { exception: keptExc } : {}),
  };
}

function normalizeReview(review) {
  const { kind, scores, head, missing, decision, rate } = review ?? {};
  if (!KINDS.includes(kind)) throw Error(`A review's kind must be one of: ${KINDS.join(', ')}`);
  if (!COMMIT.test(head ?? '')) throw Error('A review needs head, the full commit it read, as git rev-parse HEAD prints it.');
  if (rate !== undefined) throw Error('A review sends no rate: Hobkin works it out from the scores.');
  const kept = {};
  for (const criterion of CRITERIA) {
    const { score, evidence, facts, items, byRule } = scores?.[criterion] ?? {};
    if (!isScore(score)) throw Error(`${criterion} needs a whole score from 1 to 10.`);
    if (!isOneLine(evidence)) throw Error(`${criterion} needs one line of evidence, at most ${LONGEST_LINE} characters.`);
    const keptFacts = facts !== undefined ? keptLineList(facts, `${criterion} facts`, MAX_FACTS) : [];
    const raising = keptItems(items);
    kept[criterion] = {
      score,
      evidence: evidence.trim(),
      ...(keptFacts.length ? { facts: keptFacts } : {}),
      ...(raising.length ? { items: raising } : {}),
      // A rule set it, so nothing the change's agent does alone moves it.
      ...(byRule === true ? { byRule } : {}),
    };
  }
  if (missing !== undefined && !isOneLine(missing)) throw Error('missing is one line saying what proof is still wanted, or left out.');
  const keptDec = decision !== undefined ? keptDecision(decision, head) : null;
  return {
    kind,
    scores: kept,
    head,
    ...(missing ? { missing: missing.trim() } : {}),
    ...(keptDec ? { decision: keptDec } : {}),
  };
}

/** Refuses a review Hobkin could not stand behind, saying which part is wrong. */
export function assertReview(review) {
  normalizeReview(review);
}

/** A review as Hobkin keeps it: only what it asked for, checked. */
export function keptReview(review) {
  return normalizeReview(review);
}

/** The average of the five, cut to one decimal and never rounded up. */
export function generalRate(scores) {
  const sum = CRITERIA.reduce((total, criterion) => total + scores[criterion].score, 0);
  return Math.floor((sum * 10) / CRITERIA.length) / 10;
}

/** The scores that hold a change whatever its average, each with what it needed. `floors` is the lowest score of each question, as the user set them. */
export const brokenFloors = (scores, floors = USUAL_FLOORS) => CRITERIA
  .map(criterion => ({ criterion, score: scores[criterion].score, needs: floors[criterion] }))
  .filter(({ score, needs }) => score < needs);

/**
 * The scores with what Hobkin's own model checks at the change's head say (`modelFacts` in `proofs.mjs`). Once any model ran there, the proof
 * score's evidence is those runs, each named by its model, and marked as Hobkin's, and a model that broke there leaves it at 3 at most. A model
 * nobody ran is no evidence.
 */
export function withModelChecks(scores, models = []) {
  const ran = models.filter(({ run }) => run);
  if (!ran.length) return scores;
  const broken = ran.find(({ state }) => state === 'broken');
  const { score, facts, items } = scores.proof;
  const proof = {
    score: broken ? Math.min(score, BROKEN_MODEL_PROOF) : score,
    evidence: ran.map(({ spec, line }) => `${specName(spec)}: ${line}`).join('; ').slice(0, LONGEST_LINE),
    ...(facts?.length ? { facts } : {}),
    ...(items?.length ? { items } : {}),
    by: 'hobkin',
    run: (broken ?? ran[0]).run,
  };
  return { ...scores, proof };
}

// What the rule writes for visibility where nothing is known of a project's monitoring (`VISIBILITY_BY_RULE`, change-review). A rating kept before
// 28 December 2026 has these words and not the mark.
const NOTHING_KNOWN = 'no monitoring is known for this project, so a regression would not show';
const withRuleMark = scores => (scores.visibility.evidence === NOTHING_KNOWN ? { ...scores, visibility: { ...scores.visibility, byRule: true } } : scores);

/** A kept review with what Hobkin works out from it, and from its own model checks at the change's head. */
export function scoresOf({ kind, scores: reviewed, head, missing = null, decision = null, by }, models = [], floors = USUAL_FLOORS) {
  const scores = withRuleMark(withModelChecks(reviewed, models));
  // Whose grades they are goes with them, so a reader never takes Change Review's grades for a run of Hobkin's own.
  return { kind, scores, rate: generalRate(scores), floors: brokenFloors(scores, floors), missing, ...(decision ? { decision } : {}), head, ...(by ? { by } : {}) };
}
