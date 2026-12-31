import { existsSync } from 'node:fs';
import { budgetFor, costHistory, dayEndsAt, dayLine, estimateRun, fitsDay, fitsHour, hourFreesAt, hourLine, lastRunBySlug, outOfStarts, startBudgets } from './budget.mjs';
import { lookTime } from './chat.mjs';
import { watchSchedule } from './launches.mjs';
import { toolsHere } from './machines.mjs';
import { oneRead } from './one-read.mjs';
import { belowWanted, canWatch, readSignals, signalsDue } from './signals.mjs';
// `reads.mjs` imports this file too. Neither calls the other while loading, so the cycle is safe.
import { heldGoals } from './goals.mjs';
import { RAISE_KEY, unblocksLanding } from './improvement-keys.mjs';
import { readyItems } from './reads.mjs';
import { holdsProject, shipFirst } from './ship.mjs';
import { weightedTurns } from './turns.mjs';
import { BRANCH_PREFIX } from './tree.mjs';
import { aheadOfPace, readSubscription, usageWindows } from './usage.mjs';
import {
  chosenProjects, DISCOVERY_EVERY_MS, doableKinds, folderSearched, grades, hasWorkToShow, isGoal, lenses, levels, lookEveryHours, movesFinishedWork, paths, priorityOf, roomToFill,
  readDiscovery, readItems, readLaunches, readMode, readModeFrozen, readState, runnableStates, tokenEvents, tokenLabel, workHoursAt, workloadOf, workName, yoloWorksOn,
} from './store.mjs';
import { pendingMerges, readUnmerged, SHIP_KIND } from './unmerged.mjs';

/** Finished work back in the queue only for what Hobkin wants of it: its review, a model, or what would raise it. The user's own order may merge it as it is. */
export const queuedByHobkin = item => runnableStates.includes(item.state) && item.kind !== SHIP_KIND && Boolean(item.branch && !item.workNote)
  && Boolean(item.reviewAsked || item.modelAsked || item.raiseAsked);
/** What takes that want back from a change the user merges as it is. */
export const NOTHING_WANTED = Object.freeze({ reviewAsked: false, modelAsked: null, raiseAsked: null });

const HOUR_MS = 3600000;
const STUDY_RETRY_MS = HOUR_MS / 4;
const LOOKS_PER_IDEAS = 8;
const LEFT_ALONE_MS = 24 * HOUR_MS;
const SHORTEST_START_GAP_MS = 30000;
const WAIT_PER_TRY_MS = 10 * 60000;
const MOST_TRIES_COUNTED = 6;
const MOST_IDEAS = 3;
const SOME_OPEN_ITEMS = 2;
const PLENTY_OPEN_ITEMS = 5;
// With this much finished work unmerged, more work is not what a project needs. It is the point where its ideas stop too.
const SHIPPING_FIRST_AT = PLENTY_OPEN_ITEMS;
const newWorkKinds = ['feature', 'improvement'];
// A look that ended one of these ways has had its say, so an empty tab is not a reason to look again today.
const lookOutcomes = ['finished', 'failed', 'unfinished', 'cancelled'];
// A look that ended one of these ways carries on from its notes as the same look.
const outcomesThatCarryOn = ['continuing', 'interrupted'];

// Opus at max effort is the dearest run there is and shares a subscription with the user's own Claude work, so these stay few.
export const MAX_RUNS_AT_ONCE = 1;
export const MAX_RUNS_A_DAY = 6;
// Criticality times impact over effort: a quick high-value fix beats a slow low-value one, and small work is favoured.
const levelWorth = { max: 5, critical: 3, important: 2, casual: 1 };
const impactWorth = { high: 3, medium: 2, low: 1 };
const effortCost = { small: 1, medium: 2, large: 4 };
const URGENT_FACTOR = 3;
const STARTED_FACTOR = 2;
const NEW_COMMITS_FACTOR = 1.5;
// With a user waiting on an empty tab, finding projects comes first. A daily look again comes when nothing better is ready.
const FIRST_DISCOVERY_WORTH = 100;
const REPEAT_DISCOVERY_WORTH = 1;
// Older items have no impact or effort, so their kind stands in.
const impactOfKind = { attention: 'high', 'pr-fix': 'high', security: 'high', fix: 'high', update: 'medium', improvement: 'medium', feature: 'medium', chore: 'low' };
const effortOfKind = { attention: 'small', 'pr-fix': 'small', security: 'medium', fix: 'medium', update: 'small', improvement: 'medium', feature: 'large', chore: 'small' };
const lensWorth = { goal: 2, security: 3, bugs: 3, updates: 2, improvements: 2, features: 2, chores: 1, trends: 1 };
// How many grades below its project a row sits.
const impactSteps = { high: 0, medium: 1, low: 2 };
const IDEAS_STEPS = 2;
const entryOrder = ['discover', 'study', 'guide', 'watch', 'item', 'signals', 'machines', 'look', 'ideas'];
// The state-machines look comes once a week for every project, whatever its priority: it is a deep read, not a pace.
const MACHINES_EVERY_MS = 7 * 24 * HOUR_MS;
// Automatic state-machines sweeps wait once a project already carries this many runnable items.
const MACHINES_BACKLOG_LIMIT = 20;
// Two open items blocked on the same default-branch commit indicate a broken baseline; hold new ordinary items until it clears.
const BASELINE_BLOCKED_AT = 2;
const SUITE_RAISE_KEY = `${RAISE_KEY}suite:`;
const BASELINE_FIX_KINDS = ['fix', 'security', 'chore'];
const BASELINE_WAIT = 'default branch baseline blocked';

const elapsedSince = (at, now) => (at ? now - Date.parse(at) : Infinity);
const plainList = parts => parts.filter(Boolean).join(', ');
const gradeRank = grade => grades.indexOf(grade);
const gradeBelow = (grade, steps) => grades[Math.min(gradeRank(grade) + steps, grades.length - 1)];
const bestGrade = candidates => grades.find(grade => candidates.includes(grade));
const impactOf = item => item.impact ?? impactOfKind[item.kind];
// What brings finished work closer to landing goes ahead of making more, because it is the shortest way to something shipped.
const CLOSING_GRADE = 'P1';
const closesASignalGap = ({ key }) => Boolean(key?.startsWith('signal:'));
// What gets a project YOLO mode works on to land its finished work by itself (106-self-improvement). It ends both the pile of finished work and
// the changes nobody can watch, so neither puts it lower: behind the work it is there to free, it would never start.
const getsItToLand = (yoloOn, item) => Boolean(yoloOn) && unblocksLanding(item?.key);
const closesAGap = ({ yoloOn }, item) => movesFinishedWork(item) || closesASignalGap(item) || getsItToLand(yoloOn, item);
const stillRuns = item => item.state === 'doing' || item.urgent || item.kind === 'attention' || movesFinishedWork(item);

/** What the pile holds back: anything that adds to it. A pick is the user's own word, and a watch looks after what already landed. */
export const startsNewWork = ({ picked, focus, item }) => !picked && focus !== 'watch' && !(item && stillRuns(item));

/** Work that finishes what is already done: a review, the user's note or a fix that gets a branch merged. It is not new work, so it goes ahead of new work and starts with auto-pick off. */
export const finishesWork = ({ item }) => Boolean(item && movesFinishedWork(item));

/**
 * The priority whose runs a row spends when it starts by itself: its project's, or its own grade with no project, as for discovery. P0 spends none,
 * and neither does a look for projects carrying on from where it stopped, because it is the run already counted, as a started item is.
 */
export function countsAgainst(row) {
  if (!startsNewWork(row) || row.carriesOn) return null;
  const priority = row.priority ?? row.grade;
  return startBudgets[priority] ? priority : null;
}

/** Why a row waits for its priority's window to move on. With auto-pick off only what is never paced starts by itself, so nothing waits here. */
export function startBudgetWait({ mode, spent }, row) {
  if (!mode.autoPick) return null;
  const priority = countsAgainst(row);
  if (!priority) return null;
  return spent[priority] ?? null;
}

/** A project as the plan grades it: how much of its finished work waits on a merge, whether it sees less than it wants to, and whether YOLO mode works on it. */
export const withPending = (root, project, { signals = readSignals(root, project.slug), mode = readModeFrozen(root) } = {}) => ({
  ...project,
  pending: pendingMerges(root, project.slug).length,
  underSignal: belowWanted(signals),
  yoloOn: yoloWorksOn(mode, project.slug),
});

const canStepDown = ({ yoloOn }, item) => newWorkKinds.includes(item.kind) && !item.grade && !item.urgent && !item.max && !getsItToLand(yoloOn, item);

/** New work steps down a grade on a project with plenty to merge, unless someone marked it by hand. This moves a row. What stops new work is the pile across every project, in `startsNewWork`. */
const shippingFirst = (project, item) => (project.pending ?? 0) >= SHIPPING_FIRST_AT && canStepDown(project, item);

/** The same on a project that cannot see what it wants to, because more changes there are changes nobody can watch. This only ever moves a row too. */
const seeingFirst = (project, item) => Boolean(project.underSignal) && canStepDown(project, item) && !closesASignalGap(item);

/**
 * The user's grade wins. Urgent and attention work go first, and everything else follows its project down by its impact.
 * Each failed try moves an item down one more, so one that always fails cannot take every start from the work behind it.
 */
export function itemGrade(project, item) {
  if (item.grade) return item.grade;
  const first = item.urgent || item.kind === 'attention';
  const steps = impactSteps[impactOf(item)] + (shippingFirst(project, item) ? 1 : 0) + (seeingFirst(project, item) ? 1 : 0);
  const ranked = first ? 'P0' : gradeBelow(item.max ? 'P0' : priorityOf(project), steps);
  const graded = closesAGap(project, item) ? bestGrade([ranked, CLOSING_GRADE]) : ranked;
  return gradeBelow(graded, item.attempts ?? 0);
}

/** Ideas add work, so a project already full of it gets fewer, open or waiting to merge, and so does a day that has used most of its tokens. */
export function ideasWanted(root, slug, { used, limit }) {
  const open = readItems(root, slug).filter(item => runnableStates.includes(item.state)).length;
  const waiting = open + pendingMerges(root, slug).length;
  if (waiting >= PLENTY_OPEN_ITEMS) return 0;
  const wanted = waiting >= SOME_OPEN_ITEMS ? 1 : MOST_IDEAS;
  return used >= limit / 2 ? Math.min(wanted, 1) : wanted;
}

const levelWord = level => (['max', 'critical'].includes(level) ? level : '');
const triedWords = (attempts = 0) => (attempts > 0 && `tried ${attempts} ${attempts === 1 ? 'time' : 'times'}`);
// What a finished change sent back to be raised starts with: its low scores, the tests that fail with it, or its rate, which is null for one a run
// of Hobkin's own found wrong before anyone rated it (`raise.mjs`).
function raiseFirst({ rate, scores, failing }) {
  if (!scores.length && failing.length) return 'make its tests pass first';
  if (!scores.length) return rate === null ? 'put right what Hobkin found first' : 'raise its rating first';
  const named = scores.length > 1 ? `${scores.slice(0, -1).join(', ')} and ${scores.at(-1)}` : scores[0];
  return `raise its ${named} first`;
}
const ofProject = project => {
  const { slug, name = slug, level } = project;
  return { slug, project: name, level, priority: priorityOf(project) };
};

function itemEntry(project, item) {
  const { slug } = project;
  const level = item.max ? 'max' : project.level;
  const impact = impactOf(item);
  const effort = item.effort ?? effortOfKind[item.kind];
  const started = item.state === 'doing';
  const worth = levelWorth[level] * impactWorth[impact] / effortCost[effort];
  return {
    ...ofProject(project),
    key: `item:${slug}:${item.id}`,
    kind: 'item',
    lane: 'do',
    level,
    grade: itemGrade(project, item),
    title: item.title,
    effort,
    urgent: item.urgent,
    item,
    score: worth * (item.urgent ? URGENT_FACTOR : 1) * (started ? STARTED_FACTOR : 1),
    why: plainList([
      started && 'started',
      item.urgent && 'urgent',
      shippingFirst(project, item) && 'shipping first',
      seeingFirst(project, item) && 'seeing first',
      levelWord(level),
      `${impact} impact`,
      effort,
      triedWords(item.attempts),
      // A finished change sent back for the model of a state machine it touches (`yolo-pass.mjs`).
      item.modelAsked && `model of ${item.modelAsked.machines.map(({ name }) => name).join(', ')} first`,
      item.raiseAsked && raiseFirst(item.raiseAsked),
    ]),
  };
}

/** A study takes the rank of the best thing it unlocks, because nothing on the project can run before it. */
function studyEntry(project, unlocked) {
  const { slug, level } = project;
  const worth = levelWorth[level] * impactWorth.high / effortCost.medium;
  return {
    ...ofProject(project),
    key: `study:${slug}`,
    kind: 'study',
    lane: 'look',
    focus: 'study',
    grade: bestGrade([priorityOf(project), ...unlocked.map(entry => entry.grade)]),
    urgent: unlocked.some(urgentRow),
    title: 'first study',
    effort: 'medium',
    score: Math.max(worth, ...unlocked.map(entry => entry.score)),
    why: plainList(['first study', levelWord(level), unlocked.length && `unlocks ${unlocked.length}`]),
  };
}

/** The lens that is due next on a project. New commits bring it forward and move it up, and start nothing by themselves. */
export function lensEntry(project, state, now, triggered, own = null) {
  const { slug, level } = project;
  const every = lookEveryHours(project) * HOUR_MS / (state.newCommits ? 2 : 1);
  const elapsed = elapsedSince(state.lastLensAt, now);
  if (elapsed < every && !triggered) return null;

  const focus = own ?? lenses[(state.lensIndex ?? 0) % lenses.length];
  const overdue = 1 + Math.min(1, (elapsed - every) / every);
  const moved = state.newCommits ? NEW_COMMITS_FACTOR : 1;
  return {
    ...ofProject(project),
    key: `look:${slug}`,
    kind: 'look',
    lane: 'look',
    focus,
    // Its pace is what limits a look, and a lower grade would leave it behind that pace.
    grade: priorityOf(project),
    title: `${focus} look`,
    effort: 'small',
    score: levelWorth[level] * lensWorth[focus] / effortCost.medium * overdue * moved,
    why: plainList([levelWord(level), state.newCommits ? 'new commits' : 'due']),
  };
}

/** A goal's one look after its study, at the project's own pace: what changed in the folder and what comes next. It is a lens that no code look shares. */
export const goalLookEntry = (project, state, now, triggered) => lensEntry(project, state, now, triggered, 'goal');

/**
 * The weekly look for implicit state machines: every place the project keeps a state in flags, strings or columns
 * that can disagree. Due at once on a project never looked at this way, and then once a week. With the TLA+ tools in
 * place (`tools`), a project never looked at while they were is due at once too, since its models count for readiness
 * only after such a look. It runs on the max tier (the director binds it), so it is worth as much as a security look
 * and comes before the next lens. Unless explicitly triggered, automatic sweeps wait while the project already carries
 * a large backlog or unresolved `machine:` items from an earlier sweep.
 */
export function machinesEntry(project, state, now, triggered, { tools = false, openItems = 0, hasOpenMachines = false } = {}) {
  const { slug, level } = project;
  const neverWithTools = tools && !state.lastMachinesTlcAt;
  if (!triggered) {
    if (!neverWithTools && elapsedSince(state.lastMachinesAt, now) < MACHINES_EVERY_MS) return null;
    if (openItems >= MACHINES_BACKLOG_LIMIT) return null;
    if (hasOpenMachines && Boolean(state.lastMachinesAt)) return null;
  }
  let why = 'a week old';
  if (!state.lastMachinesAt) why = 'never done';
  else if (neverWithTools) why = 'never looked for with TLC';
  return {
    ...ofProject(project),
    key: `machines:${slug}`,
    kind: 'machines',
    lane: 'look',
    focus: 'state-machines',
    grade: priorityOf(project),
    title: 'state machines look',
    effort: 'medium',
    score: levelWorth[level] * lensWorth.bugs / effortCost.medium,
    why: plainList([levelWord(level), why]),
  };
}

export function ideasEntry(project, state, { root, now, budget, wanted = null }) {
  const { slug, level } = project;
  const every = lookEveryHours(project) * LOOKS_PER_IDEAS * HOUR_MS;
  if (elapsedSince(state.lastIdeasAt, now) < every || !(wanted ?? ideasWanted(root, slug, budget))) return null;
  return {
    ...ofProject(project),
    key: `ideas:${slug}`,
    kind: 'ideas',
    lane: 'look',
    focus: 'ideas',
    grade: gradeBelow(priorityOf(project), IDEAS_STEPS),
    title: 'new ideas',
    effort: 'small',
    score: levelWorth[level] * impactWorth.low / effortCost.medium,
    why: 'due',
  };
}

/**
 * One look however many changes a project has out, and none under signal 2, because there would be nothing for it to read.
 * It starts nothing with the mode off, and what is due then goes ahead when the mode comes back. A trigger makes it due while anything is open.
 */
export function watchRule(project, state, root, triggered = false, signals = readSignals(root, project.slug)) {
  const { slug, level } = project;
  if (!canWatch(signals)) return () => null;
  const { at, suspected } = watchSchedule(readLaunches(root, slug), state.lastWatchAt, triggered);
  return now => now < at ? null : {
    ...ofProject(project),
    key: `watch:${slug}`,
    kind: 'watch',
    lane: 'look',
    focus: 'watch',
    grade: suspected ? 'P0' : priorityOf(project),
    title: 'watch look',
    effort: 'small',
    urgent: suspected,
    score: levelWorth[level] * impactWorth.high / effortCost.medium,
    why: suspected ? 'trouble suspected' : 'due',
  };
}

/** Once on a studied project and again each month, because what a project shows changes as it does. A trigger makes it due. */
export function signalsEntry(project, state, { root, now, signals = readSignals(root, project.slug) }, triggered) {
  const { slug, level } = project;
  if (!triggered && !signalsDue(signals, state.lastSignalsAt, now)) return null;
  return {
    ...ofProject(project),
    key: `signals:${slug}`,
    kind: 'signals',
    lane: 'look',
    focus: 'signals',
    grade: priorityOf(project),
    title: 'signals look',
    effort: 'small',
    score: levelWorth[level] * impactWorth.medium / effortCost.medium,
    why: signals ? 'a month old' : 'what it can show is not known yet',
  };
}

/**
 * The look that writes a code project's run guide and follows it in a tree (`run-guide.mjs`). It is never due by itself: only the user's press puts
 * it in the queue, so the row is there only while that pick is.
 */
function guideEntry(project) {
  const { slug, level } = project;
  return {
    ...ofProject(project),
    key: `guide:${slug}`,
    kind: 'guide',
    lane: 'look',
    focus: 'guide',
    grade: priorityOf(project),
    title: 'run guide',
    effort: 'medium',
    score: levelWorth[level] * impactWorth.medium / effortCost.medium,
    why: 'asked for',
  };
}

const normalizeRepoPath = path => path.trim().replace(/^\.\//, '');

/**
 * Detect when a project's default branch has a broken baseline: two or more open, non-skipped items currently
 * blocked on the same non-empty `baseHead`. Returns the set of reported blocked paths (possibly empty if no
 * path was named), or null when the baseline is not held.
 */
function blockedBaselineOf(runnable, { slug, queueSkippedSet, surveyTip }) {
  const byBaseHead = new Map();
  for (const item of runnable) {
    if (item.state !== 'open' || queueSkippedSet.has(`item:${slug}:${item.id}`)) continue;
    const blocker = item.workCheckpoint?.blockedOn;
    const baseHead = typeof blocker?.baseHead === 'string' ? blocker.baseHead.trim() : '';
    if (!baseHead) continue;
    const path = typeof blocker.path === 'string' ? normalizeRepoPath(blocker.path) : '';
    // A real base-file blocker carries `path` and is cleared by `releaseBaseBlockers` once `path` changes on the default branch.
    if (!path && surveyTip && baseHead !== surveyTip) continue;
    let group = byBaseHead.get(baseHead);
    if (!group) {
      group = { count: 0, paths: [] };
      byBaseHead.set(baseHead, group);
    }
    group.count += 1;
    if (path) group.paths.push(path);
  }
  let blockedPaths = null;
  for (const { count, paths: groupPaths } of byBaseHead.values()) {
    if (count < BASELINE_BLOCKED_AT) continue;
    blockedPaths ??= new Set();
    for (const path of groupPaths) blockedPaths.add(path);
  }
  return blockedPaths;
}

/** True when `path` appears in `text` as a standalone path token rather than inside another identifier or path. */
function mentionsPath(text, path) {
  if (typeof text !== 'string' || !text || !path) return false;
  let at = text.indexOf(path);
  while (at !== -1) {
    const before = at === 0 ? '' : text[at - 1];
    const after = text[at + path.length] ?? '';
    const leftOk = !before || !/[A-Za-z0-9_./-]/.test(before);
    const rightOk = !after || !/[A-Za-z0-9_./-]/.test(after);
    if (leftOk && rightOk) return true;
    at = text.indexOf(path, at + 1);
  }
  return false;
}

/** Whether an item repairs the broken default-branch baseline itself (so it is not held behind it). */
function repairsBlockedBaseline(item, blockedPaths) {
  if (!item) return false;
  if (item.key?.startsWith(SUITE_RAISE_KEY)) return true;
  if (!blockedPaths?.size || !BASELINE_FIX_KINDS.includes(item.kind)) return false;
  if (Array.isArray(item.files) && item.files.some(file => typeof file === 'string' && blockedPaths.has(normalizeRepoPath(file)))) {
    return true;
  }
  for (const path of blockedPaths) {
    if (mentionsPath(item.title, path) || mentionsPath(item.brief, path) || mentionsPath(item.key, path)) return true;
  }
  return false;
}

/** A project has one look due at most: its study until that is done, then its weekly state-machines look, then a lens, then ideas. A trigger makes a look due, and nothing else about it changes. */
function lookEntry(context, project, state, studied, items, { openItems = 0, hasOpenMachines = false } = {}) {
  const triggered = kind => context.queueNextSet.has(`${kind}:${project.slug}`);
  if (triggered('study')) return studyEntry(project, items);
  // A goal has no code to look at: its study, then one look of its own.
  if (isGoal(project) && studied) return goalLookEntry(project, state, context.now, triggered('look'));
  const machines = context.mode.machinesLook === false
    ? null
    : machinesEntry(project, state, context.now, triggered('machines'), { tools: context.tools, openItems, hasOpenMachines });
  if (studied) return machines ?? lensEntry(project, state, context.now, triggered('look')) ?? ideasEntry(project, state, context);
  if (elapsedSince(state.lastLookAt, context.now) < STUDY_RETRY_MS) return null;
  // Once a study has been tried the items run without it, so trying again unlocks nothing.
  return studyEntry(project, state.lastLookAt ? [] : items);
}

/** Whether a project's state-machines look is due now, untriggered, as the plan would have it. Only a studied project gets one. */
export function machinesLookDue(root, project, now = Date.now()) {
  if (readMode(root).machinesLook === false || !existsSync(paths(root, project.slug).project)) return false;
  return Boolean(machinesEntry(project, readState(root, project.slug), now, false, { tools: toolsHere(root) }));
}

function projectEntries(context, project, signals) {
  const { root, runningKeys, unmergedProjects, queueNextSet, queueSkippedSet, blockedBaselines } = context;
  const { slug, paused } = project;
  const state = readState(root, slug);
  const studied = existsSync(paths(root, slug).project);
  // A paused goal's tasks wait in the queue, and a removed goal's never start again (080-project-goals).
  const goals = heldGoals(root, slug);
  const openUnits = unmergedProjects[slug]?.open ?? [];
  const runnable = readItems(root, slug)
    .filter(item => runnableStates.includes(item.state) && doableKinds.includes(item.kind))
    .filter(item => !(item.explicitMergeHead && queuedByHobkin(item)
      && openUnits.some(unit => unit.branch === item.branch && unit.sha === item.explicitMergeHead)))
    .filter(item => goals.get(item.goal) !== 'removed');
  const openItems = runnable.length;
  const hasOpenMachines = runnable.some(item => item.key?.startsWith('machine:'));
  const blockedPaths = blockedBaselineOf(runnable, {
    slug,
    queueSkippedSet,
    surveyTip: unmergedProjects[slug]?.readAt?.tip ?? null,
  });
  if (blockedPaths) blockedBaselines.set(slug, blockedPaths);
  const items = runnable
    .filter(item => !runningKeys.has(`${slug}\0${item.id}`))
    .map(item => itemEntry(project, item));
  const triggered = kind => queueNextSet.has(`${kind}:${slug}`);
  const look = lookEntry(context, project, state, studied, items, { openItems, hasOpenMachines });
  const code = !isGoal(project);
  const watch = code ? watchRule(project, state, context.root, triggered('watch'), signals)(context.now) : null;
  const signalsRow = studied && code ? signalsEntry(project, state, { ...context, signals }, triggered('signals')) : null;
  const guide = code && triggered('guide') ? guideEntry(project) : null;
  const entries = [...items, ...[look, watch, signalsRow, guide].filter(Boolean)];
  // A study that keeps failing must never hold a project's items, so they wait for its first try and no longer.
  const unstudied = !studied && !state.lastLookAt;
  return entries.map(entry => ({
    ...entry,
    paused: paused || goals.get(entry.item?.goal) === 'paused',
    unstudied: unstudied && entry.kind === 'item',
  }));
}

export function discoveryEntry({ root, mode, now, running, discovery = null, hasWork = null }) {
  if (!mode.folder || running.some(run => run.lane === 'discover')) return [];
  const disc = discovery ?? readDiscovery(root);
  const { status, folder } = disc;
  // A trigger is the user's own word, so it can still look again at a folder that is done.
  if (folder === mode.folder && status === 'finished' && !mode.queueNext.includes('discover')) return [];
  const looked = folder === mode.folder && lookOutcomes.includes(status);
  const first = !looked && !(hasWork ?? hasWorkToShow(root));
  if (!first && elapsedSince(mode.lastDiscoveryAt, now) < DISCOVERY_EVERY_MS) return [];
  const grade = first ? 'P0' : 'P3';
  return [{
    key: 'discover',
    kind: 'discover',
    lane: 'discover',
    project: 'Projects',
    grade,
    priority: grade,
    title: 'find projects',
    effort: 'small',
    score: first ? FIRST_DISCOVERY_WORTH : REPEAT_DISCOVERY_WORTH,
    why: first ? 'nothing to work on yet' : 'daily look',
    carriesOn: folder === mode.folder && outcomesThatCarryOn.includes(status),
  }];
}

// On equal service, a failed attempt lowers the project's tie-break priority one step.
const bandOf = entry => gradeBelow(entry.priority ?? entry.grade, entry.item?.attempts ?? 0);

// At P3 an item that keeps failing has no lower to go, so it comes round behind the others there.
// The sort is stable, so work of equal worth keeps the order it was filed in.
const byGrade = (left, right) => gradeRank(left.grade) - gradeRank(right.grade)
  || (left.item?.attempts ?? 0) - (right.item?.attempts ?? 0)
  || gradeRank(left.priority) - gradeRank(right.priority)
  || right.score - left.score
  || entryOrder.indexOf(left.kind) - entryOrder.indexOf(right.kind)
  || (left.item?.at ?? '').localeCompare(right.item?.at ?? '');

/** `max` work has limits of its own, because each run is the dearest there is. */
function maxWait({ running, budget }) {
  const runningNow = running.filter(run => run.level === 'max').length;
  if (runningNow >= MAX_RUNS_AT_ONCE) return 'one max run at a time';
  return budget.maxRuns + runningNow >= MAX_RUNS_A_DAY ? `${MAX_RUNS_A_DAY} max runs a day` : null;
}

/** With auto-pick off a row starts only on a pick, or when it finishes work already done. */
const mayStart = ({ autoPick }, row) => autoPick || row.picked || row.item?.workCheckpoint?.resume === true || finishesWork(row);

/** Only an eligible row can hold another behind it. A blocked checkpoint or baseline hold cannot do so. */
export const canStart = (mode, row) => !row.skipped && !row.held && !row.baselineBlocked && !row.paused && !row.item?.workCheckpoint?.blockedOn && mayStart(mode, row);

// A study holds its project's items only while it can start. One its priority cannot start yet would hold back work that is never paced, such as an urgent fix.
function needsItsStudy(context, entry, entries) {
  if (!entry.unstudied || entry.picked) return false;
  const studyThatCanStart = other => other.slug === entry.slug && other.kind === 'study'
    && canStart(context.mode, other) && !startBudgetWait(context, other);
  return entries.some(studyThatCanStart);
}

// A started item goes before the rest of its project, so work already begun ends first. One that cannot start holds nothing back, and its own tree keeps its work meanwhile.
const behindItsStartedItem = (mode, entry, entries) => entry.kind === 'item' && entry.item.state !== 'doing'
  && entries.some(other => other.slug === entry.slug && other.item?.state === 'doing' && canStart(mode, other));

// With starts this quick, a row that fails every time would spend tokens on nothing all day. It waits longer after each try while everything else goes past it, and it always comes round.
export function retryAt({ item, picked }) {
  if (!item?.attempts || picked) return null;
  return Date.parse(item.updatedAt ?? item.at) + Math.min(item.attempts, MOST_TRIES_COUNTED) * WAIT_PER_TRY_MS;
}

function retryWait(entry, now) {
  const at = retryAt(entry);
  return at > now ? `tries again at ${lookTime(at, now)}` : null;
}

/** The branch a row's item works on and the description file it writes (`ships` names the item whose pull request that is). */
export const workOf = ({ item }) => item && { branch: item.branch ?? `${BRANCH_PREFIX}${workName(item)}`, ships: item.ships ?? item.id };

// A fix on a branch shares the branch and the description of the item it fixes, so two runs there would write over each other.
const sharesWork = (entry, run) => {
  const own = workOf(entry);
  return Boolean(own) && ((run.branch && run.branch === own.branch) || (run.ships && run.ships === own.ships));
};

/**
 * What the runs already going on a project hold back. An item or a step takes no other run's place: a code item works in a tree of its own, so only a
 * run on its branch or its description holds it, and the user's agents are the ceiling. A goal's steps share its folder and commit by the files each names
 * (`commitStep`). A look keeps the one look tree, so one look at a time, and small work waits for it so a run's folder stays simple.
 */
export function waitsOnItsProject(entry, here) {
  if (entry.lane === 'do') return here.some(run => sharesWork(entry, run)) ? 'another item is on this branch' : null;
  if (here.some(run => run.lane === entry.lane)) return 'a look is running here';
  return here.length > 0 && entry.effort === 'small' && !entry.urgent && !entry.picked ? 'another run here' : null;
}

/** Whether the user's cap on changes a day is reached: every new change begun today counts, the user's picks among them. */
const capReached = ({ changesADay }, { changes }) => changesADay !== null && changes >= changesADay;

/**
 * What the user's hours and cap hold: new work, as ship first counts it, that would start without the user's own word. A watch look, work on a
 * finished change (its review, a fix, a refresh before a merge, the user's note), an item already started, and urgent and attention work are not
 * new work, and a pick Hobkin made itself is no word of the user's.
 */
export const newWorkByItself = row => !row.userPick && startsNewWork({ ...row, picked: false });

/** Whether a row would begin a new change: an item's first run, unless the item fixes finished work. What the cap counts. */
export const beginsAChange = (row, ran) => row.lane === 'do'
  && Boolean(row.item)
  && row.item.kind !== 'pr-fix'
  && !movesFinishedWork(row.item)
  && !ran.has(`${row.slug}:${row.item.id}`);

/** What the user's workload holds back: new work outside their hours, and new changes once the day's cap is reached. Neither stops a run going now. */
function workloadWait(entry, { workload, hours, budget, now }) {
  if (!newWorkByItself(entry)) return null;
  if (!hours.open) return `outside work hours until ${lookTime(hours.opensAt, now)}`;
  if (capReached(workload, budget) && beginsAChange(entry, budget.ran)) return `${budget.changes} of ${workload.changesADay} changes today, the day's cap`;
  return null;
}

/** Why this entry cannot start now, leaving out what stops the whole plan and the budget. */
function ownWait(entry, waitIndex, context) {
  const { now } = context;
  const here = waitIndex.runningBySlug.get(entry.slug) ?? EMPTY_LIST;
  if (entry.skipped) return 'skipped';
  if (entry.item?.workCheckpoint?.blockedOn) return entry.item.workCheckpoint.blockedOn.condition;
  if (entry.paused) return 'paused';
  if (entry.held) return 'shipping first';
  if (entry.baselineBlocked) return BASELINE_WAIT;
  const limited = workloadWait(entry, context);
  if (limited) return limited;
  const paced = startBudgetWait(context, entry);
  if (paced) return paced;
  const retry = retryWait(entry, now);
  if (retry) return retry;
  if (entry.unstudied && !entry.picked && waitIndex.startableStudySlugs.has(entry.slug)) return 'needs its study';
  const busy = waitsOnItsProject(entry, here);
  if (busy) return busy;
  if (entry.kind === 'item' && entry.item.state !== 'doing' && waitIndex.startableDoingSlugs.has(entry.slug)) return 'after its started item';
  return entry.level === 'max' ? maxWait(context) : null;
}

const EMPTY_LIST = Object.freeze([]);

/** When each project last ran. Every run leaves its mark in the token log, a run going now counts as now, and a project never in the log never ran. */
function lastRuns({ root, now, running }) {
  const cached = lastRunBySlug(root);
  if (!running.length) return slug => cached.get(slug) ?? -Infinity;
  const runningSlugs = new Set(running.map(({ slug }) => slug));
  return slug => (runningSlugs.has(slug) ? now : cached.get(slug) ?? -Infinity);
}

/** Projects with no run for a day and none going now. */
const leftAlone = ({ now }, lastRun) => ({ slug }) => now - lastRun(slug) >= LEFT_ALONE_MS;

const ascending = (left, right) => (left > right) - (left < right);

// Routine work inherits P0 from its project. Only an actual emergency, a P0 chosen by
// the user, or the first discovery/study that unlocks urgent work can bypass rotation.
function urgentRow(row) {
  return row.grade === 'P0' && (row.urgent || row.item?.kind === 'attention' || row.item?.grade === 'P0'
    || row.kind === 'discover');
}

/** Rows arrive in grade and worth order. A long wait only breaks ties: it never buys extra turns. */
function inQueueOrder(mode, entries, lastRun, isLeftAlone) {
  const picks = new Map(mode.queueNext.map((key, index) => [key, index]));
  const byPick = (a, b) => picks.get(a.key) - picks.get(b.key);
  const picked = entries.filter(row => row.picked).sort(byPick);
  const urgent = entries.filter(row => !row.picked && urgentRow(row));
  // An interrupted run is already charged. When its provider pause lifts, let it
  // resume without spending another turn. Regular checkpoints still rotate.
  const finishing = entries.filter(row => !row.picked && !urgentRow(row)
    && (finishesWork(row) || (mode.usagePause && row.item?.state === 'doing')));
  const first = [...picked.filter(row => row.userPick), ...urgent, ...picked.filter(row => !row.userPick), ...finishing];
  const ahead = new Set(first);
  const seen = new Set(first.map(row => row.slug));
  const lifted = new Set();
  const ordinary = entries.filter(row => !ahead.has(row)).map(row => {
    if (!row.slug || seen.has(row.slug)) return row;
    seen.add(row.slug);
    if (row.grade === 'P0' || row.waiting || !isLeftAlone(row)) return row;
    const up = { ...row, why: plainList(['left alone', row.why]) };
    lifted.add(up);
    return up;
  });
  const tie = (a, b) => gradeRank(bandOf(a)) - gradeRank(bandOf(b))
    || Number(lifted.has(b)) - Number(lifted.has(a))
    || gradeRank(a.grade) - gradeRank(b.grade)
    || (a.item?.attempts ?? 0) - (b.item?.attempts ?? 0)
    || (lifted.has(a) ? 0 : ascending(lastRun(a.slug), lastRun(b.slug)));
  return [...first, ...weightedTurns(ordinary, mode.queueTurns, tie)];
}

/** What a row waits on, with what stops the whole plan left to the pause. A row started now waits for no worker. */
export function rowWait({ waiting, pickedNow, needsPick }, free) {
  if (waiting) return waiting;
  if (needsPick) return 'auto-pick is off';
  return free > 0 || pickedNow ? null : 'a free worker';
}

// Urgent work may pass the hour's share. A look is routine, however high it ranks. An explicitly triggered state-machines
// look may pass the hour's share because the user asked for it by name; an automatic weekly sweep respects the hour.
export const skipsTheHour = entry => (entry.kind === 'machines'
  ? Boolean(entry.picked)
  : (entry.grade === 'P0' && entry.kind !== 'look'));

function budgetWait(entry, budget) {
  if (!fitsDay(budget, entry.estimate.fresh)) return 'over today\'s budget';
  return skipsTheHour(entry) || fitsHour(budget, entry.estimate.fresh) ? null : 'over this hour\'s share';
}

/**
 * A limit the plan cannot work around stops everything, and nothing but its own end or the user clears it. Work ahead of the subscription's pace
 * is asked about, never a stop by itself, because a pause Hobkin forced was a block. A pause the user chose for it is theirs, and so is a stop.
 */
function hardStop({ mode, now }) {
  if (mode.pausedAt) return { kind: 'hand', line: 'Paused by hand. What is running finishes, and nothing new starts until hobkin work resume.' };
  const paused = mode.usagePause;
  if (paused && Date.parse(paused.until) > now) {
    const line = `Paused by a usage limit: ${paused.reason} It tries again at ${lookTime(paused.until, now)}.`;
    return { kind: 'usage', line, until: paused.until };
  }
  const chosen = mode.subscriptionPause;
  if (chosen && Date.parse(chosen.until) > now) {
    const line = `Paused until ${lookTime(chosen.until, now)} to protect the subscription, as you chose. hobkin work resume starts it sooner.`;
    return { kind: 'chosen', line, until: chosen.until };
  }
  return null;
}

function budgetPause(entries, budget, now) {
  const ready = entries.filter(entry => !entry.ownWait);
  const dayLeft = budget.limit - budget.used;
  if (dayLeft <= 0 || (ready.length && ready.every(entry => entry.estimate.fresh > dayLeft))) {
    return { kind: 'day', line: dayLine(budget), until: new Date(dayEndsAt(now)).toISOString() };
  }

  // Only tokens really spent make a pause. What is held for running agents is not gone, and a row waiting on it says so itself.
  const hourLeft = budget.hourShare - budget.hourUsed;
  const fitsWhatIsLeft = entry => entry.estimate.fresh <= hourLeft || budget.hourUsed === 0;
  const hourGone = hourLeft <= 0 || (ready.length > 0 && !ready.some(fitsWhatIsLeft));
  if (!hourGone || ready.some(skipsTheHour)) return null;
  const smallest = ready.length ? Math.min(...ready.map(entry => entry.estimate.fresh)) : 0;
  return { kind: 'hour', line: hourLine(budget, smallest, now), until: new Date(hourFreesAt(budget, smallest, now)).toISOString() };
}

/** Each start waits the mode's gap after the last one, however long the queue, and with nothing running no more than a breath. Both are 30 seconds by default. */
export const startGap = ({ startGapMs }, running) => (running.length ? startGapMs : Math.min(startGapMs, SHORTEST_START_GAP_MS));

/**
 * One ranked list of everything that could run next. Pure code over what is on disk, so it spends no tokens and anyone can ask.
 * `running` and `checks` come from the owner. Without them the list is what would run on an idle machine.
 */
export function planWork(root, options = {}) {
  // The director plans on every tick, and each project's rows read the same survey and items: one look reads each once.
  return oneRead(() => planOf(root, options));
}

function planOf(root, { mode = readMode(root), now = Date.now(), running = [], checks = 0, lastStartAt = null }) {
  const budget = budgetFor(root, mode, now, running);
  const reading = readSubscription(root);
  // The user's workload, and whether its hours let work start now.
  const workload = workloadOf(mode);
  const hours = workHoursAt(workload.hours, now);
  const queueNextSet = new Set(mode.queueNext);
  const queueSkippedSet = new Set(mode.queueSkipped);
  const queueByHobkinSet = new Set(mode.queueByHobkin ?? []);
  const queueNowSet = new Set(mode.queueNow);
  const runningKeys = new Set(running.map(run => `${run.slug}\0${run.item}`));
  const runningBySlug = Map.groupBy(running, run => run.slug);
  const unmergedProjects = readUnmerged(root).projects;
  const tools = toolsHere(root);
  const blockedBaselines = new Map();
  const context = {
    root, mode, now, running, budget, reading, workload, hours,
    spent: outOfStarts(mode.countedStarts, now),
    queueNextSet, queueSkippedSet, runningKeys, unmergedProjects, tools, blockedBaselines,
  };
  const history = costHistory(root);
  // Every row of one kind and level gets the same estimate from the same history, so each is worked out once.
  const estimates = new Map();
  const estimateOf = (kind, level) => {
    const key = `${kind}\0${level}`;
    if (!estimates.has(key)) estimates.set(key, estimateRun(history, { kind, level }));
    return estimates.get(key);
  };
  const chosen = chosenProjects(root);
  const projectData = chosen.map(project => {
    const signals = readSignals(root, project.slug);
    return { project: withPending(root, project, { signals, mode }), signals };
  });
  const shipping = shipFirst(readyItems(root, Infinity), mode, now);
  const sorted = [...discoveryEntry(context), ...projectData.flatMap(({ project, signals }) => projectEntries(context, project, signals))]
    .map(entry => {
      const picked = queueNextSet.has(entry.key);
      const row = {
        ...entry,
        skipped: queueSkippedSet.has(entry.key),
        picked,
        // A pick the user made, as against one Hobkin made itself (`queueByHobkin`). Only the user's passes their hours and their cap.
        userPick: picked && !queueByHobkinSet.has(entry.key),
        // A mark to start now goes with its pick, so it never starts anything by itself.
        pickedNow: picked && queueNowSet.has(entry.key),
        estimate: estimateOf(entry.lane === 'do' ? 'do' : entry.kind, entry.level),
      };
      // What gets a project to land by itself is no addition to its pile.
      const blockedPaths = row.kind === 'item' ? blockedBaselines.get(row.slug) : null;
      const baselineBlocked = Boolean(blockedPaths)
        && !row.item?.workCheckpoint?.blockedOn
        && startsNewWork(row)
        && row.item?.grade !== 'P0'
        && !repairsBlockedBaseline(row.item, blockedPaths);
      return {
        ...row,
        held: holdsProject(shipping, row.slug) && startsNewWork(row) && !getsItToLand(yoloWorksOn(mode, row.slug), row.item),
        baselineBlocked,
      };
    })
    .toSorted(byGrade);
  const lastRun = lastRuns(context);
  const order = rows => inQueueOrder(mode, rows, lastRun, leftAlone(context, lastRun));
  const startableStudySlugs = new Set();
  const startableDoingSlugs = new Set();
  for (const other of sorted) {
    if (!canStart(mode, other)) continue;
    if (other.kind === 'study' && !startBudgetWait(context, other)) startableStudySlugs.add(other.slug);
    if (other.item?.state === 'doing') startableDoingSlugs.add(other.slug);
  }
  const waitIndex = { runningBySlug, startableStudySlugs, startableDoingSlugs };
  // Compute waits before assigning turns. A blocked pick or a whole held project cannot
  // crowd the runnable prefix or consume service in another project's rotation.
  const rows = sorted.map(entry => {
    const own = ownWait(entry, waitIndex, context);
    return { ...entry, ownWait: own, waiting: own ?? budgetWait(entry, budget), needsPick: !mayStart(mode, entry) };
  });
  const subscription = { known: Boolean(reading), windows: usageWindows(reading, now), ahead: aheadOfPace(reading, now) };
  const agents = subscription.known ? mode.agents : 1;
  const free = agents - running.length - checks;
  const active = rows.filter(row => !row.skipped && !row.paused);
  const entries = [
    ...order(active.filter(row => !rowWait(row, free))),
    ...order(active.filter(row => !row.waiting && rowWait(row, free))),
    ...order(active.filter(row => row.waiting)),
    ...rows.filter(row => !row.skipped && row.paused),
    ...rows.filter(row => row.skipped),
  ];

  const startsAt = lastStartAt === null ? null : lastStartAt + startGap(mode, running);
  const stop = hardStop(context);
  const pause = stop ?? budgetPause(entries.filter(entry => !entry.skipped), budget, now);
  // Room the user just added is filled right away: the wait between starts does not hold what the new workers take.
  const spaced = startsAt !== null && startsAt > now && roomToFill(mode, now) === 0;
  const waitingOn = checks && free <= 0 ? 'Scheduled checks are running, so nothing new starts until they finish.' : null;
  const canGo = entry => !entry.waiting && mayStart(mode, entry);
  // With no worker free, a row the user said to start now still goes, as one extra worker.
  const startsNow = entries.find(entry => entry.pickedNow && canGo(entry));
  const first = free > 0 ? entries.find(canGo) : startsNow;
  // A pick goes first, and it waits out the gap like any start, because two at once is the race the gap is there to stop. The user's word to start
  // a row now is not a race, and its mark goes as it starts, so a run that dies at once cannot spin.
  const next = stop ? null : (spaced ? startsNow : first) ?? null;
  return {
    mode, entries, next, pause, budget, subscription, agents, free, waitingOn, shipFirst: shipping, workload, hours,
    nextStartAt: spaced ? new Date(startsAt).toISOString() : null,
  };
}

const holds = (kind, line, until = null) => ({ kind, until: until === null ? null : new Date(until).toISOString(), line });
// A hold with no end of its own lasts longest, and one that ends as a run finishes is the shortest.
const NO_END = Infinity;
const SOON = -Infinity;

/**
 * The one thing that holds work mode now, for the window to name with the control that changes it: a `kind`, when work starts again (`until`, an
 * ISO time, or null when only the user or a finished run ends it) and one plain sentence. When several hold it, it is the one that ends last, and
 * its time is when work really starts again: past it, the user's hours may hold it longer. Null while something starts, or only the gap between
 * starts or a row's own turn holds it, as the forecast's next start then says.
 */
export function holdingOf(plan, now = Date.now()) {
  const { mode, pause, next, free, agents, waitingOn, entries, shipFirst: shipping, budget, workload, hours } = plan;
  if (!mode.enabled) return holds('off', 'Work mode is off, so nothing starts by itself.');
  if (pause?.kind === 'hand') return holds('paused', 'Paused by hand, so nothing new starts until work mode resumes.');
  if (next) return null;

  const queued = entries.filter(entry => !entry.skipped && !entry.paused);
  // Each with when it ends by itself, and its sentence given the time work starts again.
  const candidates = [];
  const heldBy = (kind, endsAt, words) => candidates.push({ kind, endsAt, words });
  if (!queued.length) {
    const paused = entries.some(entry => entry.paused && !entry.skipped);
    if (paused) heldBy('paused', NO_END, () => 'Every project with work queued is paused.');
    else heldBy('nothing-queued', NO_END, () => 'Nothing is queued, so nothing starts.');
  }
  if (!mode.autoPick) heldBy('auto-pick-off', NO_END, () => 'Auto-pick is off, so only what you start runs.');
  if (shipping.holding && queued.length && queued.every(entry => entry.held)) {
    heldBy('ship-first', NO_END, () => shipping.line);
  }
  if (pause?.kind === 'chosen') heldBy('paused', Date.parse(pause.until), until => `Paused until ${until} to protect the subscription, as you chose.`);
  if (pause?.kind === 'usage') heldBy('usage-limit', Date.parse(pause.until), until => `A usage limit holds new work until ${until}.`);
  if (!hours.open) {
    heldBy('hours', hours.opensAt, until => `Work hours are ${workload.hours.from} to ${workload.hours.to}, so nothing new starts until ${until}.`);
  }
  if (pause?.kind === 'day') {
    heldBy('tokens', Date.parse(pause.until), until => `${tokenLabel(budget.used)} of today's ${tokenLabel(budget.limit)} tokens are used, so nothing new starts until ${until}.`);
  }
  if (capReached(workload, budget) && queued.some(entry => newWorkByItself(entry) && beginsAChange(entry, budget.ran))) {
    heldBy('cap', dayEndsAt(now), until => `${budget.changes} of today's ${workload.changesADay} changes have started, so the next starts at ${until}.`);
  }
  if (pause?.kind === 'hour') {
    heldBy('hourly-share', Date.parse(pause.until), until => `This hour's share of ${tokenLabel(budget.hourShare)} tokens is used, so nothing new starts until about ${until}.`);
  }
  if (free <= 0) {
    const busy = agents === 1 ? 'The one agent at work is busy, so the next start waits for it to finish.' : `All ${agents} agents are busy, so the next start waits for one to finish.`;
    heldBy('agents-busy', SOON, () => waitingOn ?? busy);
  }

  if (!candidates.length) return null;
  // With only busy agents holding it and the next start already timed, that start says when work goes on.
  if (plan.nextStartAt && candidates.every(({ endsAt }) => endsAt === SOON)) return null;

  // The first of those that end last.
  const last = candidates.reduce((longest, each) => (each.endsAt > longest.endsAt ? each : longest));
  if (!Number.isFinite(last.endsAt)) return holds(last.kind, last.words());
  const after = workHoursAt(workload.hours, last.endsAt);
  const startsAgain = after.open ? last.endsAt : after.opensAt;
  const when = lookTime(startsAgain, now);
  const until = startsAgain > last.endsAt ? `${when}, when work hours begin` : when;
  return holds(last.kind, last.words(until), startsAgain);
}
