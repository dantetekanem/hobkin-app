import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson } from './config.mjs';
import { isGuardedKind } from './outward.mjs';

/**
 * How much a task class may do alone (075-chief-of-staff). Trust belongs to a task class, never to an agent, because what an agent does
 * well in one kind of work says nothing about another (notes §5). The ledger is local, in `runtime/autonomy.json`:
 *
 *   {
 *     "version": 1,
 *     "classes": {
 *       "code-fix:hobkin": {
 *         "level": "recommend",
 *         "runs": 7,                      every run's own outcome
 *         "cleanStreak": 2,               clean runs in a row since the level last changed, an override, an undo or the user's no
 *         "checks": { "passed": 6, "failed": 1 },
 *         "overrides": 1,
 *         "undos": 0,
 *         "reviewMinutes": { "sum": 31, "count": 5, "recent": [4, 9, ...] },  measured, never asked; `recent` keeps the median
 *         "changedAt": "..."              when the level last changed, or null
 *       }
 *     }
 *   }
 *
 * A task class is a kind of work, `<kind>` or `<kind>:<project slug>`: lowercase words joined by hyphens, then the project's work-mode
 * slug when the class is one project's. `code-fix` is fixes anywhere and `code-fix:hobkin` fixes in that one project. Each key is its own
 * class with its own row, so trust earned in one project does not carry to another. Only a standing level (`SEEDED_LEVELS`) is set by
 * kind, and reaches every project's class of that kind.
 */
export const autonomyPath = root => join(root, 'runtime', 'autonomy.json');

/** The five levels, from the one the user watches most to the one they watch least. */
export const LEVELS = ['draft', 'recommend', 'deadline', 'report', 'log'];

/** Where a class starts when nothing set it: hobkin recommends and the user decides. */
const STARTING_LEVEL = 'recommend';

/** Review times kept one by one, for the median. The sum and the count keep every one. */
const RECENT_REVIEWS = 25;

/** Branch work on code, in any project. */
export const CODE_BRANCH_WORK = 'code-branch';

/** The user's choices of 2026-11-26, the first rows: code branch work acts and reports in the digest. */
export const SEEDED_LEVELS = Object.freeze({ [CODE_BRANCH_WORK]: 'report' });

const TASK_CLASS = /^[a-z][a-z0-9-]{0,59}(?::[a-z0-9][a-z0-9-]{0,59})?$/;
// A brief's `Task class: code-fix:hobkin` line, in any case, with what follows the colon taken as written.
const TASK_CLASS_LINE = /^[ \t]*task class:[ \t]*(.*?)\s*$/im;
const GUARD_CEILING = LEVELS.indexOf('recommend');

function assertTaskClass(taskClass) {
  if (typeof taskClass !== 'string' || !TASK_CLASS.test(taskClass)) {
    throw Error('A task class is a lowercase kind joined by hyphens, with a project slug after one colon or none, such as code-fix:hobkin.');
  }
}

const kindOf = taskClass => taskClass.split(':')[0];

/**
 * Whether a class stays at recommend or above without a standing rule: sending anything in the user's name, spending, deleting, committing
 * the user's time to other people, anything irreversible, and anything about health, money or law, by any word of the class (`outward.mjs`).
 */
export function needsStandingRule(taskClass) {
  assertTaskClass(taskClass);
  return isGuardedKind(taskClass);
}

/** A level no further from draft than the class may go. */
function capped(taskClass, level) {
  const pastTheGuard = needsStandingRule(taskClass) && LEVELS.indexOf(level) > GUARD_CEILING;
  return pastTheGuard ? LEVELS[GUARD_CEILING] : level;
}

const startingLevel = taskClass => capped(taskClass, SEEDED_LEVELS[kindOf(taskClass)] ?? STARTING_LEVEL);

const count = value => (Number.isInteger(value) && value >= 0 ? value : 0);
const isMinutes = value => Number.isFinite(value) && value >= 0;
const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** A row as saved, with what a hand edit or an older file lacks filled in. A level hobkin does not know is the class's start. */
function rowOf(taskClass, saved = {}) {
  const reviews = record(saved.reviewMinutes) ? saved.reviewMinutes : {};
  const recentReviews = Array.isArray(reviews.recent) ? reviews.recent : [];
  return {
    level: capped(taskClass, LEVELS.includes(saved.level) ? saved.level : startingLevel(taskClass)),
    runs: count(saved.runs),
    cleanStreak: count(saved.cleanStreak),
    checks: { passed: count(saved.checks?.passed), failed: count(saved.checks?.failed) },
    overrides: count(saved.overrides),
    undos: count(saved.undos),
    reviewMinutes: {
      sum: isMinutes(reviews.sum) ? reviews.sum : 0,
      count: count(reviews.count),
      recent: recentReviews.filter(isMinutes).slice(-RECENT_REVIEWS),
    },
    changedAt: typeof saved.changedAt === 'string' ? saved.changedAt : null,
  };
}

/** Every saved class whose key is a task class. A file that cannot be read is a fresh start, as the other runtime files are. */
function readLedger(root) {
  try {
    const saved = JSON.parse(readFileSync(autonomyPath(root), 'utf8'));
    if (saved?.version !== 1 || !record(saved.classes)) return {};
    return Object.fromEntries(Object.entries(saved.classes).filter(([key, row]) => TASK_CLASS.test(key) && record(row)));
  } catch {
    return {};
  }
}

/** Each class hobkin knows, with the standing ones that have no run yet, by task class. */
export function readAutonomy(root) {
  const saved = readLedger(root);
  const keys = [...new Set([...Object.keys(SEEDED_LEVELS), ...Object.keys(saved)])].toSorted();
  return Object.fromEntries(keys.map(key => [key, rowOf(key, saved[key])]));
}

/** Changes one class's row and saves the ledger. */
function change(root, taskClass, edit) {
  assertTaskClass(taskClass);
  const saved = readLedger(root);
  const row = rowOf(taskClass, saved[taskClass]);
  edit(row);
  atomicJson(autonomyPath(root), { version: 1, classes: { ...saved, [taskClass]: row } });
  return row;
}

function moveTo(row, level, now) {
  if (level !== row.level) Object.assign(row, { level, changedAt: new Date(now).toISOString() });
  row.cleanStreak = 0;
}

/** The level one step back toward draft, or draft itself. */
const levelBefore = level => LEVELS[Math.max(0, LEVELS.indexOf(level) - 1)];

/** What a class may do alone now. A class with no row starts at its kind's standing level, or at recommend. */
export function levelFor(root, taskClass) {
  assertTaskClass(taskClass);
  return rowOf(taskClass, readLedger(root)[taskClass]).level;
}

/**
 * One outcome for a class. A run's own outcome carries `clean`, and only that counts a run. An override or an undo that comes later, alone,
 * is no new run. `checksPassed` is whether the run's checks passed, left out when none ran. `reviewMinutes` is how long the user took to
 * review it, as measured. A run is clean only when it says so, its checks did not fail and nobody overrode or undid it.
 *
 * An override or an undo moves the class one level back toward draft at once, with no question, and its clean streak starts again.
 */
export function recordOutcome(root, taskClass, { clean, checksPassed, override = false, undo = false, reviewMinutes } = {}, now = Date.now()) {
  assertTaskClass(taskClass);
  if (reviewMinutes !== undefined && !isMinutes(reviewMinutes)) throw Error('`reviewMinutes` is a number of minutes, 0 or more.');
  return change(root, taskClass, row => {
    if (typeof clean === 'boolean') row.runs += 1;
    if (checksPassed === true) row.checks.passed += 1;
    if (checksPassed === false) row.checks.failed += 1;
    if (override) row.overrides += 1;
    if (undo) row.undos += 1;
    if (reviewMinutes !== undefined) {
      row.reviewMinutes.sum += reviewMinutes;
      row.reviewMinutes.count += 1;
      row.reviewMinutes.recent = [...row.reviewMinutes.recent, reviewMinutes].slice(-RECENT_REVIEWS);
    }
    if (override || undo) moveTo(row, levelBefore(row.level), now);
    else if (clean === true && checksPassed !== false) row.cleanStreak += 1;
    else if (typeof clean === 'boolean') row.cleanStreak = 0;
  });
}

function median(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The level one step further from draft, or null when the class is at log or may not go further without a standing rule. */
function nextLevel(taskClass, level) {
  const next = LEVELS[LEVELS.indexOf(level) + 1];
  return next && capped(taskClass, next) === next ? next : null;
}

/** The user's yes: the class moves one level further from draft, and its clean streak starts again. */
export function promote(root, taskClass, now = Date.now()) {
  return change(root, taskClass, row => {
    if (row.level === 'log') throw Error(`${taskClass} already acts and logs.`);
    const next = nextLevel(taskClass, row.level);
    if (!next) throw Error(`${taskClass} stays at recommend or above without a standing rule.`);
    moveTo(row, next, now);
  });
}

/** The user's no: the level stays, and the streak starts again. */
export function declinePromotion(root, taskClass) {
  return change(root, taskClass, row => {
    row.cleanStreak = 0;
  });
}

/** Branch work on code in one work-mode project, by its slug. */
export const codeBranchClass = slug => `${CODE_BRANCH_WORK}:${slug}`;

/**
 * The task class a session's brief names on a line of its own, `Task class: code-fix:hobkin`, or null when no line names one. A class hobkin
 * cannot read is refused, so the brief's writer fixes it before the session starts.
 */
export function taskClassIn(brief) {
  const named = TASK_CLASS_LINE.exec(brief)?.[1];
  if (named === undefined) return null;

  assertTaskClass(named);
  return named;
}

/**
 * Records one outcome without asking to change the class's autonomy. It never throws: the work has already happened, and a ledger
 * that cannot take it costs only the record. Gives the class's row, or null when nothing was recorded.
 */
export function noteOutcome(root, taskClass, outcome, now = Date.now()) {
  try {
    return recordOutcome(root, taskClass, outcome, now);
  } catch {
    return null;
  }
}

const classView = row => ({
  level: row.level,
  cleanStreak: row.cleanStreak,
  overrides: row.overrides,
  undos: row.undos,
  medianReviewMinutes: median(row.reviewMinutes.recent),
});

/** `hobkin telemetry autonomy`: each class's level, clean streak, overrides, undos and median review minutes. */
export function autonomyView(root) {
  const classes = Object.entries(readAutonomy(root)).map(([taskClass, row]) => [taskClass, classView(row)]);
  return { classes: Object.fromEntries(classes) };
}
