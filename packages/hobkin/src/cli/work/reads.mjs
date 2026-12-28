import { existsSync, readFileSync } from 'node:fs';
import { learningEnabled } from '../config.mjs';
import { readVersioned } from '../file-version.mjs';
import { lookTime } from './chat.mjs';
import { scoresOf } from './classified.mjs';
import { forecastWork } from './forecast.mjs';
import { knownSoFar, launchSince, openLaunches } from './launches.mjs';
import { findItem, findProject, nameOf } from './names.mjs';
import { oneRead, readOnce } from './one-read.mjs';
import { offerFor, trackRecords } from './patterns.mjs';
import { canStart, itemGrade, NOTHING_WANTED, planWork, queuedByHobkin, rowWait, withPending } from './plan.mjs';
import { GRADED_BY, gradesMatch } from './review-grades.mjs';
import { changeModels, scoresHoldAt } from './proofs.mjs';
import {
  byPriority, byRank, chosenProjects, currentRequest, issueMode, itemStates, landing, movesFinishedWork, nextLookAt, ownerView, prFile, priorityOf, readItems, readLaunches, readMode, readProjects, readTrust,
  runnableStates, tokenLabel,
} from './store.mjs';
import { stackPlaces } from './stacks.mjs';
import { BRANCH_PREFIX } from './tree.mjs';
import { finishedOnBranch, readUnmerged, SHIP_KIND } from './unmerged.mjs';

const projectStates = ['chosen', 'proposed', 'skipped', 'dropped'];
// Work that is over asks nothing more of the user, whatever its run left, and that includes work they said no to.
const overStates = ['merged', 'dropped', 'declined'];
const SECOND_MS = 1000;
const SHORT_SHA = 7;
// What the tab and an agent asking need, and a long list would otherwise fill the status.
const MAX_READY_SENT = 50;

export const NEEDS_AN_OWNER = 'Nothing runs until the dashboard is open.';

// Legacy runs put negative delivery receipts in `left`. Recognize only complete disclaimer clauses, never arbitrary remaining work.
const deliveryDisclaimer = left => String(left).split(/[.;]\s*/).filter(Boolean).every(clause =>
  /^(?:nothing (?:pushed|opened|merged|deployed|released)(?:,? (?:or )?(?:pushed|opened|merged|deployed|released))*|landing is off(?: and the branch has no remote and no PR)?|no code review was run because reviewAsked was absent)$/i.test(clause.trim()));

const leftForTheUser = item => Boolean(item.left) && !overStates.includes(item.state)
  && !(item.state === 'done' && (item.leftKind === 'delivery' || deliveryDisclaimer(item.left)));

/** A note a run left that tells the user something: not empty, and not only a receipt of what the run did not deliver. */
export const saysWhatIsLeft = ({ left, leftKind }) => Boolean(String(left ?? '').trim())
  && leftKind !== 'delivery'
  && !deliveryDisclaimer(left);

// A clause names a shipping step and the user's yes it waits on, or is an older run's line that shipping remains for later.
const SHIPPING = /\b(?:merg|land|push|deploy|ship|releas|publish|restart|roll(?:ing)? ?out|go(?:es)? live)/i;
const THE_YES = /\b(?:approv|yes\b|go-ahead|sign-?off|authori[sz]|permission|consent|confirm|say-?so|ok(?:ay)?\b)/i;
const SHIPPING_REMAINS = /^(?:publication|deployment|publication and deployment) of .+ remain(?:s)? outside this local-only run\b/i;
const RECEIPT = /^(?:(?:so )?nothing (?:was )?(?:pushed|opened|merged|deployed|released)|landing is off)\b/i;
// A period inside a version such as 4.0.10 ends no sentence.
const sentencesOf = text => String(text ?? '').split(/[.;!?](?=\s|$)/).map(part => part.trim()).filter(Boolean);
const asksTheYes = sentence => (SHIPPING.test(sentence) && THE_YES.test(sentence)) || SHIPPING_REMAINS.test(sentence);

/**
 * A note that says only that finished work waits for the user's yes to ship it. `ready` is the list that yes is given on, and the user's own ask may already
 * have given it, so such a note keeps no item off that list. A note with anything else in it, or one a run marked as personal or as work, still does.
 */
export const waitsOnlyForTheYes = ({ left, leftKind }) => {
  if (leftKind === 'approval') return true;
  if (leftKind) return false;
  const sentences = sentencesOf(left);
  return sentences.some(asksTheYes) && sentences.every(sentence => asksTheYes(sentence) || RECEIPT.test(sentence));
};

/** Classification is presentation, not permission to ship or evidence that work finished. Unknown text stays visible. */
export const attentionKind = ({ leftKind, left }) => {
  if (['personal', 'approval', 'work'].includes(leftKind)) return leftKind;
  return /^(?:publication|deployment|publication and deployment) of .+ remain(?:s)? outside this local-only run\b/i.test(left ?? '') ? 'approval' : 'work';
};

export const itemCounts = items => ({
  open: items.filter(item => runnableStates.includes(item.state)).length,
  prs: items.filter(item => item.state === 'pr').length,
  branches: items.filter(item => item.state === 'branch').length,
  left: items.filter(leftForTheUser).length,
  merged: items.filter(item => item.state === 'merged').length,
});

const pausedProjects = projects => projects.filter(({ paused, state }) => paused && state === 'chosen');

export function assertState(state, states) {
  if (state !== undefined && !states.includes(state)) throw Error(`state must be one of: ${states.join(', ')}`);
}

function nextAction({ mode, next, pause, waitingOn, entries, free, nextStartAt, shipFirst }, owner) {
  if (!mode.enabled) return `Work mode is off. hobkin work start${mode.folder ? '' : ' <folder>'} turns it on.`;
  if (!owner) return NEEDS_AN_OWNER;
  if (pause) return pause.line;
  if (waitingOn) return waitingOn;
  const withShipping = line => [line, shipFirst.line].filter(Boolean).join(' ');
  if (next) return withShipping(`${next.project}: ${next.title} starts next.`);
  const top = entries.find(entry => !entry.skipped && (!shipFirst.holding || (!entry.paused && !entry.held)));
  if (!top) return shipFirst.line ?? 'Nothing is queued. The next look comes round by itself.';
  if (!mode.autoPick && !top.waiting && !canStart(mode, top)) return withShipping('Auto-pick is off, so only what is triggered runs.');
  const wait = rowWait(top, free);
  if (wait) return withShipping(`${top.project}: ${top.title} is waiting: ${wait}.`);
  return withShipping(`${top.project}: ${top.title} starts at ${lookTime(nextStartAt, Date.now())}, after the gap between starts.`);
}

export function statusView(root) {
  return oneRead(() => {
    const view = ownerView(root);
    const plan = planWork(root, view);
    const { mode, budget, entries } = plan;
    const pause = mode.enabled ? plan.pause : null;
    return {
      on: mode.enabled,
      owner: view.owner,
      folder: mode.folder,
      autoPick: mode.autoPick,
      paused: Boolean(pause),
      pausedBy: pause?.kind ?? null,
      pauseWhy: pause?.line ?? null,
      pausedProjects: pausedProjects(readProjects(root)).map(({ slug }) => slug),
      running: view.running.length,
      queued: entries.filter(entry => !entry.skipped).length,
      tokens: { today: budget.used, cached: budget.cached, thisHour: budget.hourUsed },
      limits: {
        agents: plan.agents,
        agentsAllowed: mode.agents,
        dailyTokens: budget.limit,
        hourShare: Math.round(budget.hourShare),
      },
      next: nextAction(plan, view.owner),
      forecast: forecastWork(root, plan, view),
    };
  });
}

const projectRow = (root, project) => {
  const { slug, level, state, path = null, paused = false } = project;
  return {
    name: nameOf(project),
    slug,
    level,
    priority: priorityOf(project),
    prMode: landing(project),
    issues: issueMode(project),
    state,
    path,
    paused,
    ...itemCounts(readItems(root, slug)),
    nextLookAt: state === 'chosen' ? nextLookAt(root, project) : null,
  };
};

const itemRow = (root, project, item) => {
  const { id, title, kind, state, max, pr = null, branch = null, summary = null, proof = null, left = null, attempts = 0, lastError = null, reason = null } = item;
  const description = prFile(root, project.slug, id);
  return {
    project: nameOf(project),
    slug: project.slug,
    id,
    title,
    kind,
    state,
    grade: itemGrade(project, item),
    level: max ? 'max' : project.level,
    pr,
    branch,
    summary,
    proof,
    left,
    attempts,
    lastError,
    reason,
    ...(existsSync(description) ? { prFile: description } : {}),
  };
};

const inPriorityOrder = (left, right) => byPriority(left, right) || left.name.localeCompare(right.name);

export function projectsView(root, state) {
  assertState(state, projectStates);
  return readProjects(root).filter(project => !state || project.state === state).map(project => projectRow(root, project)).toSorted(inPriorityOrder);
}

export function runningView(root, now = Date.now()) {
  const names = new Map(readProjects(root).map(project => [project.slug, nameOf(project)]));
  return ownerView(root, now).running.map(run => {
    const { id, slug = null, item = null, title, lane, level = null, harness, startedAt } = run;
    const seconds = Math.max(0, Math.round((now - Date.parse(startedAt)) / SECOND_MS));
    return { id, project: names.get(slug) ?? null, slug, item, title, lane, level, harness, seconds };
  });
}

export function queueView(root) {
  const { entries, free } = planWork(root, ownerView(root));
  return entries.map(entry => {
    const { key, project, slug = null, item, title, level = null, grade, why, picked } = entry;
    return { key, project, slug, item: item?.id ?? null, title, level, grade, why, waiting: rowWait(entry, free), picked };
  });
}

export function itemsView(root, reference, state) {
  assertState(state, itemStates);
  const projects = (reference ? [findProject(root, reference)] : readProjects(root)).map(project => withPending(root, project));
  return projects.flatMap(project => readItems(root, project.slug).filter(item => !state || item.state === state).map(item => itemRow(root, project, item)));
}

// A branch with no grade yet says nothing either way, so it sits between what a review passed and what it questioned.
const safetyOrder = { safe: 0, medium: 2, risky: 3 };
const NOT_GRADED = 1;
const safetyRank = ({ safety }) => (safety && !safety.stale ? safetyOrder[safety.grade] : NOT_GRADED);
// No grade sits between a good one and a poor one, for the same reason.
const qualityOrder = { A: 0, B: 1, C: 3, D: 4, E: 5, F: 6 };
const NO_QUALITY = 2;
const qualityRank = ({ quality }) => (quality && !quality.stale ? qualityOrder[quality.rating] ?? NO_QUALITY : NO_QUALITY);
const linesChanged = ({ size }) => (size?.additions ?? 0) + (size?.deletions ?? 0);

/** What is easiest to say yes to comes first: nothing in its way, the safest, the best made, the smallest, then the oldest. */
const nextToMerge = (first, second) => Number(Boolean(first.conflict)) - Number(Boolean(second.conflict))
  || safetyRank(first) - safetyRank(second)
  || qualityRank(first) - qualityRank(second)
  || linesChanged(first) - linesChanged(second)
  || (first.at ?? '').localeCompare(second.at ?? '');

/** Finished work the user chose on a card while work mode could not start it is a session's, through the main agent, until its time runs out. */
const withMainAgent = item => Date.parse(item.withMainAgent?.until ?? '') > Date.now();
const closingNow = item => withMainAgent(item) || (runnableStates.includes(item.state) && movesFinishedWork(item));

function gapOf(item, unit, items, stack, closingBranches = null) {
  if (item.kind === 'yours') return 'yours';
  if (unit.landedOn) return 'elsewhere';
  // A stack lands bottom first, so a layer with one under it that has not landed waits for it.
  if (stack?.below) return 'stacked';
  // The branch first: the clock is read only for the items on it.
  if (closingBranches ? closingBranches.has(item.branch) : items.some(other => other.branch === item.branch && closingNow(other))) return 'closing';
  if (item.state === 'done') return 'unlanded';
  return unit.conflict ? 'rebase' : 'land';
}

/** Everything a branch would bring with it, because merging it merges them too. A grade on the branch says nothing about these. */
const stackedBeneath = ({ branch }, units) => units.filter(unit => unit.heldBy?.includes(branch));

function indexProjectRows(items, openUnits) {
  const unitByBranch = new Map();
  const beneathByBranch = new Map();
  const doneWaitUnitsByBranch = new Map();
  for (const unit of openUnits) {
    if (!unitByBranch.has(unit.branch)) unitByBranch.set(unit.branch, unit);
    if (unit.heldBy?.length) {
      for (const holder of new Set(unit.heldBy)) {
        let list = beneathByBranch.get(holder);
        if (!list) {
          list = [];
          beneathByBranch.set(holder, list);
        }
        list.push(unit);
      }
    }
    if (unit.kind === 'branch' && unit.sha && unit.diffBase && unit.homeActionable === true) {
      let list = doneWaitUnitsByBranch.get(unit.branch);
      if (!list) {
        list = [];
        doneWaitUnitsByBranch.set(unit.branch, list);
      }
      list.push(unit);
    }
  }
  const closingBranches = new Set();
  const finishedBranches = new Set();
  for (const other of items) {
    if (!other.branch) continue;
    if (closingNow(other)) closingBranches.add(other.branch);
    if (finishedOnBranch.includes(other.state)) finishedBranches.add(other.branch);
  }
  return {
    unitByBranch,
    beneathByBranch,
    doneWaitUnitsByBranch,
    closingBranches,
    finishedBranches,
    stacks: stackPlaces(items, openUnits),
  };
}

// A card says what the work did in a few lines, so this is enough of a description to read at a glance. A proof is what the user decides on, so a
// card shows a few lines of it and the rest on asking, and only a proof longer than this is cut.
const LONGEST_ABOUT = 420;
const LONGEST_PROOF = 2000;
// What it said first is all a card shows, so the rest of a long description is not read.
const MOST_DESCRIPTION_READ = 8192;

/** One line of at most `most` characters. A longer one ends at its last whole word, with an ellipsis. */
function oneLine(text, most) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  if (flat.length <= most) return flat;
  const room = flat.slice(0, most - 1);
  const whole = flat[most - 1] === ' ' ? room : room.replace(/\s*\S*$/, '');
  return `${(whole || room).replace(/[\s,;:]+$/, '')}…`;
}

// Every look at what is ready reads each finished branch's description, so each is read once per version of its file, or of its absence.
const describedAs = new Map();

/** The first paragraph of a description past its title, the issue line and headings, plus whether the file exists. */
function describedEntry(file) {
  try {
    const paragraphs = readFileSync(file, 'utf8')
      .slice(0, MOST_DESCRIPTION_READ)
      .split(/\n\s*\n/)
      .map(part => part.trim())
      .filter(Boolean);
    return { exists: true, body: paragraphs.slice(1).find(part => !/^(#|issue id:)/i.test(part)) ?? null };
  } catch (error) {
    // An item that wrote no description still has its summary.
    return { exists: error?.code !== 'ENOENT' && existsSync(file), body: null };
  }
}

function descriptionOf(file) {
  return readVersioned(describedAs, file, () => describedEntry(file), 1024);
}

function readyRow(root, project, item, items, openUnits = [], { offersOnly = false, index = null } = {}) {
  const { id, title, branch = null, summary = null, left = null, proof = null, updatedAt = null, quality = null, notices = null, launch = null } = item;
  const unit = (index ? index.unitByBranch.get(branch) : openUnits.find(({ branch: name }) => name === branch)) ?? {};
  const { behind = null, conflict = null, size = null, safety = null, onlyDocs = false, landedOn = null, sha = null } = unit;
  const stack = (index ? index.stacks : stackPlaces(items, openUnits)).get(branch) ?? null;
  // Offers use the same ordering and stack rules as Work, but never display a review, description or model results.
  const ranked = {
    slug: project.slug, project: nameOf(project), item: id, title,
    at: updatedAt, conflict, size, safety,
    quality: quality && { rating: quality.rating, reason: quality.reason, stale: !scoresHoldAt(quality.head, unit) },
    gap: gapOf(item, unit, items, stack, index?.closingBranches ?? null),
  };
  if (offersOnly) return ranked;

  const models = changeModels(root, project.slug, unit);
  const localChange = unit.kind === 'branch' && unit.sha && !unit.landedOn
    && !unit.pullsUnknown && !unit.readFailed && unit.homeActionable !== false;
  const desc = descriptionOf(prFile(root, project.slug, id));
  const about = desc.body ? oneLine(desc.body, LONGEST_ABOUT) : (summary ? oneLine(summary, LONGEST_ABOUT) : null);
  const beneath = index ? (unit.branch ? index.beneathByBranch.get(unit.branch) ?? [] : []) : stackedBeneath(unit, openUnits);
  return {
    ...ranked,
    // How much the work matters, as the queue ranks it, without what earlier tries took off.
    grade: itemGrade(project, { ...item, attempts: 0 }),
    kind: item.kind ?? null,
    branch,
    head: sha,
    summary,
    about,
    proof: proof ? oneLine(proof, LONGEST_PROOF) : null,
    left: leftForTheUser(item) ? left : null,
    attentionKind: attentionKind(item),
    waitsForTheYes: leftForTheUser(item) && waitsOnlyForTheYes(item),
    behind,
    // Native review grades belong to one pending range. Older run scores remain separately attributed.
    review: item.review && (item.review.by !== GRADED_BY || gradesMatch(item.review, unit, stack)) ? { ...scoresOf(item.review, models), base: item.review.base ?? null, stale: !scoresHoldAt(item.review.head, unit) } : null,
    // Keep old native evidence separate: it never feeds rate, merge choices or readiness.
    historicalReview: item.review && (item.review.by === GRADED_BY && !gradesMatch(item.review, unit, stack) || !scoresHoldAt(item.review.head, unit)) ? { ...scoresOf(item.review), base: item.review.base ?? null, stale: true } : null,
    // The TLA+ models covering it and what Hobkin's own runs at its head say of each, when any covers it.
    ...(models.length ? { models } : {}),
    notices,
    launch,
    onlyDocs,
    landedOn,
    homeActionable: !item.closedPr && !item.closedByUser && (item.kind === 'yours' || Boolean(localChange)),
    stack,
    holds: beneath.length,
    described: desc.exists,
    proved: Boolean(proof),
  };
}

/**
 * Older agents called finished branches `done`. Only a surveyed pending diff counts, not the branch name or an already verified completion.
 * A fix's work is its maker's, and a branch another item stands for is already on the list.
 */
export function saysDoneButWaits(item, items, units, index = null) {
  const { state, kind, branch, closedByUser } = item;
  if (state !== 'done' || !branch || closedByUser || [SHIP_KIND, 'yours'].includes(kind)) return false;
  if (index) {
    if (index.finishedBranches.has(branch)) return false;
    const candidates = index.doneWaitUnitsByBranch.get(branch);
    return Boolean(candidates?.some(unit => unit.sha !== item.completedHead));
  }
  const surveyed = units.some(unit => unit.kind === 'branch' && unit.branch === branch
    && unit.sha && unit.sha !== item.completedHead
    && unit.diffBase && unit.homeActionable === true);
  return surveyed && !items.some(other => other.branch === branch && finishedOnBranch.includes(other.state));
}

const isOpenStep = ({ kind, state }) => kind === 'yours' && runnableStates.includes(state);

const isWaiting = (item, items, units, index = null) => item.state === 'branch' || isOpenStep(item) || saysDoneButWaits(item, items, units, index);

/** What has landed on every project and what came of it, by pattern. With learning off nothing is judged, so nothing should ask for this. */
export function readTrackRecords(root, now = Date.now()) {
  const projects = chosenProjects(root).map(({ slug }) => ({ slug, items: readItems(root, slug), launches: readLaunches(root, slug) }));
  return trackRecords(projects, readTrust(root), now);
}

const likeOf = ({ precedent }, slug) => precedent && {
  merged: precedent.merged,
  watching: precedent.watching,
  ...(precedent.slug === slug ? {} : { from: precedent.slug }),
};

function weighedRow({ root, project, item, items, units, index, records, offersOnly }) {
  const { slug } = project;
  const row = readyRow(root, project, item, items, units, { offersOnly, index });
  const unit = index.unitByBranch.get(item.branch);
  const beneath = unit ? (index.beneathByBranch.get(unit.branch) ?? []) : [];
  const offer = records && offerFor({ slug, item, unit, gap: row.gap, records, beneath });
  return { row: { ...row, like: offer ? likeOf(offer, slug) : null }, item, unit, offer };
}

/**
 * Each waiting row beside what it can be offered, top first. `offer` is null with learning off, and rows stay light because a unit's paths go no
 * further than this. One look at work mode, such as the plan and the status around it, works them out once.
 */
export function weighedRows(root, now = Date.now()) {
  return oneRead(() => readOnce(`weighed:${root}`, () => weighRows(root, now)));
}

/** An offer is not a Work card. Never put these partial rows in the full rows' cache. */
export const offerCandidates = (root, now) => oneRead(() => weighRows(root, now, { offersOnly: true }));

function weighRows(root, now, { offersOnly = false } = {}) {
  const { projects: surveyed } = readUnmerged(root);
  const records = learningEnabled(root) ? readTrackRecords(root, now) : null;
  return chosenProjects(root)
    .flatMap(project => {
      const items = readItems(root, project.slug);
      const units = surveyed[project.slug]?.open ?? [];
      const index = indexProjectRows(items, units);
      return items
        .filter(item => isWaiting(item, items, units, index))
        .map(item => weighedRow({ root, project, item, items, units, index, records, offersOnly }));
    })
    .toSorted((first, second) => nextToMerge(first.row, second.row));
}

/** Work finished on a branch with no PR. `gap` says what stands between each one and landing, and the top is what to merge next. */
export const readyItems = (root, most = MAX_READY_SENT) => weighedRows(root).slice(0, most).map(({ row }) => row);

/** A grade is information, never a gate: only a review that rated this very commit below safe holds work back. No grade, or one for an older commit, does not. */
export const heldByItsGrade = ({ safety }) => Boolean(safety) && !safety.stale && safety.grade !== 'safe';

const gapWords = {
  yours: 'only a person can do it',
  elsewhere: 'it is already on another branch',
  stacked: 'it lands after the layer under it',
  closing: 'an agent is still working on it',
  rebase: 'it conflicts with the default branch',
  unlanded: 'its item says done, so it goes through the walk',
};

export function ratingWords({ safety }) {
  if (!safety) return 'it has no grade';
  return safety.stale ? 'its grade is for an older commit' : `it is rated ${safety.grade} ${safety.rating}`;
}

/** The first thing a merge of this row would bring along that a review held back. */
export const weakEarlierWork = (row, units) => stackedBeneath(row, units).find(heldByItsGrade);

/** Work lands on its proof, at the commit the survey read. A row the survey never read has no commit to pin a yes to. */
function whyLeftOut(row, units, explicit = false) {
  if (row.gap === 'elsewhere' && row.landedOn) return `it is already on ${row.landedOn}`;
  if (row.gap !== 'land') return gapWords[row.gap];
  if (row.left && !row.waitsForTheYes) return `it still has work left: ${row.left}`;
  if (!explicit && heldByItsGrade(row)) return ratingWords(row);
  if (!row.head) return 'the last survey did not read its branch, and hobkin work sync reads it';
  if (row.proved === false) return 'it has no proof';
  const weak = explicit ? null : weakEarlierWork(row, units);
  return weak ? `it brings ${weak.branch}, and ${ratingWords(weak)}` : null;
}

function gradeOf(safety) {
  if (!safety) return null;
  const grade = `${safety.grade} ${safety.rating}`;
  return safety.stale ? `${grade} on an older commit` : grade;
}

const landingRow = ({ project, slug, item, title, head, safety, size, pr }, why) => ({
  project,
  slug,
  item,
  title,
  head,
  grade: gradeOf(safety),
  lines: (size?.additions ?? 0) + (size?.deletions ?? 0),
  files: size?.files ?? 0,
  ...(pr ? { pr } : {}),
  ...(why ? { why } : {}),
});

/** Why a PR has no grade to show, when the survey could not read one. */
function unreadPr({ branch }, open) {
  if (!branch) return 'it names no branch, so the survey cannot find its PR';
  if (!open && !branch.startsWith(BRANCH_PREFIX)) return `its PR is on ${branch}, which is not a Hobkin branch, so the survey does not read it`;
  if (!open) return 'the last survey saw no open PR for it';
  return open.sha ? null : 'the last survey did not read its head, and hobkin work sync reads it';
}

/** An item recorded as a PR, read against the PR the survey found open on its branch. Without its head there is nothing to grade, whatever its branch holds. */
function prRow(root, project, item, items, units, index = null, openPrByBranch = null) {
  const byBranch = openPrByBranch ? openPrByBranch.get(item.branch) : null;
  const open = byBranch
    ? byBranch.find(unit => item.branch?.startsWith(BRANCH_PREFIX) || unit.url === item.pr)
    : units.find(unit => unit.kind === 'pr' && unit.branch === item.branch
      && (item.branch?.startsWith(BRANCH_PREFIX) || unit.url === item.pr));
  const unread = unreadPr(item, open);
  if (!open) return { ...readyRow(root, project, item, items), pr: item.pr ?? null, unread, homeActionable: false };
  return {
    ...readyRow(root, project, item, items, units, { index }), pr: open.url, unread,
    homeActionable: !item.closedByUser && !unread && open.url === item.pr && open.homeActionable === true,
  };
}

/** One branch is one piece of work, however many items stand for it. The first row for a branch stays, so the caller puts the one that should speak first. */
function oncePerBranch(rows) {
  const seen = new Set();
  return rows.filter(({ slug, branch }) => {
    if (!branch) return true;
    if (seen.has(`${slug}:${branch}`)) return false;
    seen.add(`${slug}:${branch}`);
    return true;
  });
}

function indexOpenPrs(units) {
  const byBranch = new Map();
  for (const unit of units) {
    if (unit.kind !== 'pr') continue;
    let list = byBranch.get(unit.branch);
    if (!list) {
      list = [];
      byBranch.set(unit.branch, list);
    }
    list.push(unit);
  }
  return byBranch;
}

/** Every item recorded as a PR, beside its item and matching surveyed PR unit, shared by `pullRequestRows` and `pullCandidates`. */
export function pullRequestEntries(root) {
  return oneRead(() => readOnce(`pullEntries:${root}`, () => readPullEntries(root)));
}

function readPullEntries(root) {
  const { projects: surveyed } = readUnmerged(root);
  return chosenProjects(root).flatMap(project => {
    const items = readItems(root, project.slug);
    const prItems = items.filter(({ state }) => state === 'pr');
    if (!prItems.length) return [];
    const units = surveyed[project.slug]?.open ?? [];
    const index = indexProjectRows(items, units);
    const openPrByBranch = indexOpenPrs(units);
    return prItems.map(item => ({
      row: prRow(root, project, item, items, units, index, openPrByBranch),
      item,
      unit: openPrByBranch.get(item.branch)?.[0] ?? {},
    }));
  });
}

/** Every item recorded as a PR, read against what the last survey found open. Each row carries its `pr`, or `unread` when there is nothing to grade. */
export function pullRequestRows(root) {
  return oneRead(() => readOnce(`pulls:${root}`, () => pullRequestEntries(root).map(({ row }) => row)));
}

/** Single-project finished rows (local waiting + PR rows) for exact item inspection without cross-project scans or learning track records. */
export function projectChangeRows(root, project, items = readItems(root, project.slug), units = readUnmerged(root).projects[project.slug]?.open ?? []) {
  const index = indexProjectRows(items, units);
  const openPrByBranch = indexOpenPrs(units);
  const waiting = items
    .filter(item => isWaiting(item, items, units, index))
    .map(item => readyRow(root, project, item, items, units, { index }));
  const prs = items
    .filter(({ state }) => state === 'pr')
    .map(item => prRow(root, project, item, items, units, index, openPrByBranch));
  return [...waiting, ...prs];
}

/** Everything waiting to land, uncut. A PR merges on its host, so it stays out of the walk, but bulk landing has to see it. An open PR speaks for its branch. */
function landingRows(root, explicit = false) {
  const prs = pullRequestRows(root);
  const waiting = weighedRows(root).map(({ row }) => row);
  let queue = [];
  if (explicit) {
    const { projects: surveyed } = readUnmerged(root);
    const running = ownerView(root).running;
    const runningKeys = new Set(running.map(run => `${run.slug}\0${run.item}`));
    queue = chosenProjects(root).flatMap(project => {
      const items = readItems(root, project.slug);
      const units = surveyed[project.slug]?.open ?? [];
      return items
        .filter(item => queuedByHobkin(item) && !runningKeys.has(`${project.slug}\0${item.id}`))
        .map(item => {
          const ready = { ...item, ...NOTHING_WANTED, state: item.pr ? 'pr' : 'branch' };
          const rest = items.map(other => other.id === item.id ? ready : other);
          return ready.pr ? prRow(root, project, ready, rest, units) : readyRow(root, project, ready, rest, units);
        });
    });
  }
  const ordered = [...queue, ...prs.filter(({ unread }) => !unread), ...waiting, ...prs.filter(({ unread }) => unread)];
  return oncePerBranch(ordered).toSorted(nextToMerge);
}

/**
 * The only evidence for landing work in bulk: work goes on its proof, pinned to the commit the survey read, and a grade is what the review of that
 * exact commit found, never what an item says about itself. What cannot go says why, so a plan can show what it left out. A PR row carries its `pr`,
 * because it lands on its host and not here. `surveyedAt` says how old this is, and `hobkin work sync` brings it up to date.
 */
export function landingList(root, { explicit = false } = {}) {
  return oneRead(() => readLandingList(root, explicit));
}

function readLandingList(root, explicit) {
  const { at, projects } = readUnmerged(root);
  const rows = landingRows(root, explicit).map(row => [row, row.unread ?? whyLeftOut(row, projects[row.slug]?.open ?? [], explicit)]);
  return {
    surveyedAt: at,
    landable: rows.filter(([, why]) => !why).map(([row]) => landingRow(row)),
    leftOut: rows.filter(([, why]) => why).map(([row, why]) => landingRow(row, why)),
  };
}

export const REFRESH_HANDED_OFF = 'refreshing it for review';
// Hand-offs without a label predate other kinds of session. Never display an old promise to merge.
export const refreshHandOff = hand => hand && (!hand.doing || hand.doing === 'refreshing it, then merging it' || hand.doing === REFRESH_HANDED_OFF);

const closingWords = item => {
  if (withMainAgent(item)) return refreshHandOff(item.withMainAgent) ? REFRESH_HANDED_OFF : item.withMainAgent.doing;
  if (item.refreshForReview || item.mergeWhenFresh) return REFRESH_HANDED_OFF;
  if (item.kind === SHIP_KIND) return 'getting it ready to merge';
  if (item.reviewAsked) return 'reviewing it';
  if (item.workNote) return 'working on your note';
  // Hobkin sent these back by itself while YOLO mode is on (`yolo-pass.mjs`).
  return item.modelAsked ? 'writing the model of what it changes' : 'putting right what holds it back';
};

/** Finished work an agent has gone back to, so the user can see it is not forgotten. */
export function closingItems(root) {
  return chosenProjects(root).flatMap(project => readItems(root, project.slug)
    .filter(closingNow)
    .map(item => ({ slug: project.slug, project: nameOf(project), item: item.id, title: item.title, branch: item.branch ?? null, doing: closingWords(item) })));
}

/** What landed and is still being watched: how far it got, since when, and what is known so far. */
export function watchingView(root) {
  return chosenProjects(root).flatMap(project => {
    const open = openLaunches(readLaunches(root, project.slug));
    if (!open.length) return [];
    const itemsById = new Map(readItems(root, project.slug).map(item => [item.id, item]));
    return open.map(launch => ({
      slug: project.slug,
      project: nameOf(project),
      item: launch.item,
      title: itemsById.get(launch.item)?.title ?? null,
      sha: launch.sha?.slice(0, SHORT_SHA) ?? null,
      stage: launch.stage,
      since: launchSince(launch),
      known: knownSoFar(launch),
    }));
  });
}

/** One item as a review reads it. `description` is what its run wrote for its branch, if it wrote anything. */
export function prView(root, reference, id) {
  const project = findProject(root, reference);
  const { id: item, title, state, branch = null, summary = null, proof = null, left = null, launch = null } = findItem(root, project, id);
  const file = prFile(root, project.slug, item);
  return {
    project: nameOf(project),
    item,
    title,
    state,
    branch,
    summary,
    proof,
    left,
    launch,
    description: existsSync(file) ? readFileSync(file, 'utf8') : null,
  };
}

/** Every word has to be there, in any order and any case. Plain matching in code, so it costs nothing and needs no model. */
export function searchView(root, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) throw Error('Say what to search for.');
  const fits = (...fields) => {
    const searched = fields.filter(Boolean).join(' ').toLowerCase();
    return words.every(word => searched.includes(word));
  };
  return oneRead(() => {
    const projects = readProjects(root).map(project => withPending(root, project));
    return [
      ...projects.filter(({ name, slug, path }) => fits(name, slug, path)).map(project => ({ type: 'project', ...projectRow(root, project) })),
      ...projects.flatMap(project => readItems(root, project.slug)
        .filter(({ id, title, summary, left, lastError }) => fits(id, title, summary, left, lastError))
        .map(item => ({ type: 'item', ...itemRow(root, project, item) }))),
    ];
  });
}

/** What the mode itself is holding for the user. A mode that is off holds nothing. */
function modeWaits(mode, row) {
  if (!mode.enabled) return [];

  const asked = currentRequest(mode);
  return [
    ...(asked ? [row('allowance', `Raise today's tokens to ${tokenLabel(asked.proposed)}?`, 'hobkin work allow [number | no]', { reason: asked.reason })] : []),
    ...(mode.pausedAt ? [row('pause', 'Work mode is paused by hand.', 'hobkin work resume')] : []),
  ];
}

/** Each row says how it is answered, so nothing here needs the code or the tab to act on. What is left for the user counts only on a project still being worked on, as its rows do. */
export function attentionView(root) {
  const projects = readProjects(root);
  const names = new Map(projects.map(project => [project.slug, nameOf(project)]));
  const row = (kind, title, answer, { slug = null, item = null, reason = null } = {}) => ({
    kind,
    project: names.get(slug) ?? null,
    slug,
    item,
    title,
    reason,
    answer,
  });

  const paused = pausedProjects(projects).map(({ slug }) => row('pause', `${names.get(slug)} is paused by hand.`, `hobkin work resume ${slug}`, { slug }));
  const proposals = projects
    .filter(({ state }) => state === 'proposed')
    .toSorted(byRank)
    .map(({ slug, summary = null, at, path }) => ({
      ...row('proposal', names.get(slug), `hobkin work choose ${slug} [level], or skip ${slug}`, { slug, reason: summary }),
      path,
      offeredAt: at,
    }));
  const items = projects
    .filter(({ state }) => state === 'chosen')
    .flatMap(({ slug }) => readItems(root, slug)
      .filter(leftForTheUser)
      .map(item => ({
        ...row('item', item.title, `hobkin work done ${slug} ${item.id}, once it is sorted`, { slug, item: item.id, reason: item.left }),
        attentionKind: attentionKind(item),
      })));

  return [...modeWaits(readMode(root), row), ...paused, ...proposals, ...items];
}
