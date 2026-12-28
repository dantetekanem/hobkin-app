import { modelFacts, readRuns, specsAt } from './proofs.mjs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { codeBranchClass, noteOutcome } from '../autonomy.mjs';
import { learningEnabled } from '../config.mjs';
import { fileActionItem, latestAnswer, openDecisions, retireDecision } from '../decisions.mjs';
import { followsUp } from './after-merge.mjs';
import { workActionContext } from './action-context.mjs';
import { shortPath } from './chat.mjs';
import { surveyAndClose } from './closing.mjs';
import { deployPathOf } from './deploys.mjs';
import { forecastWork } from './forecast.mjs';
import { offeredIn } from './land-offer.mjs';
import { userTrouble } from './launches.mjs';
import { findItem, findProject, nameOf, projectNamed, runsNamed, stoppedSentence } from './names.mjs';
import { itemGrade, NOTHING_WANTED, planWork, queuedByHobkin, rowWait, withPending } from './plan.mjs';
import { NEEDS_AN_OWNER, weighedRows } from './reads.mjs';
import { riskComparison } from './risk-check.mjs';
import { layerUnder } from './stacks.mjs';
import {
  answerAllowance, assertLevel, chooseProject, doableKinds, dropProject, fileItem, holdForLudicrous, isGoal, itemLanding, itemTree, lookEveryHours, movesFinishedWork, ownerView, paths, pickNext, pickNow, prFile, putBackInQueue, readItems, readMode, readProject, realFolder,
  requestCancel, retryItem, runnableStates, setProjectLevel, setProjectPaused, setProjectPrMode, setProjectPriority, setTrust, skipInQueue, skipProject, slugOf, startWork, tokenLabel, updateItem, updateManyItems, writeDirections, writeMode,
} from './store.mjs';
import { BRANCH_PREFIX, branchComparison, currentBranch, defaultBranch, gitOrNothing, gitWithin, isMerged, landBranch, realPlace, retireTree, reviewBranchGap, startRepository, worktreeOn } from './tree.mjs';
import { AFTER_MERGE, changeFacts, closeMergedPull, ghWithin, landedRecord, landingTip, pullNow, readUnmerged, SHIP_KIND } from './unmerged.mjs';
import { explicitPullHolds } from './yolo-pulls.mjs';

const run = promisify(execFile);

const QUEUE_KEY = /^(item|look|study|ideas|signals|watch|machines|guide):([^:]+)(?::(.+))?$/;
// `guide` writes a code project's run guide and is only ever queued by the user's press (`run-guide.mjs`).
const LOOKS = ['look', 'study', 'ideas', 'signals', 'watch', 'machines', 'guide'];
// A finished branch can go round again. Its item goes back to `open`, and the next run picks up from that branch.
const statesThatRun = [...runnableStates, 'branch'];
// A look's pace in the words people use: every hour, every 12 hours, every day, every 3 days, every week.
const everyWords = hours => {
  if (hours % 168 === 0) return hours === 168 ? 'every week' : `every ${hours / 168} weeks`;
  if (hours % 24 === 0) return hours === 24 ? 'every day' : `every ${hours / 24} days`;
  return hours === 1 ? 'every hour' : `every ${hours} hours`;
};
// `done` here is an older record of finished work, and Done lists it as not landed.
const statesThatMerge = ['branch', 'done'];
// Work still in the queue, or waiting on a decision, whose branch can hold a part Hobkin checked itself. That part lands, and the item carries on.
const statesThatCarryOn = [...runnableStates, 'waiting'];
const OFFER_HOLD_MS = 24 * 3600000;
const PATTERN = /^([^/]+)\/([^/]+)\/.+$/;
const landings = {
  off: 'finished work stays on a local branch with its description, for the user to review',
  draft: 'finished work opens a draft PR',
  published: 'finished work opens a PR',
};

/** One line: what happened and what comes next. A failure throws, and `printWorkCommand` says it the same way. */
export const reply = (message, details = {}) => ({ ok: true, message, ...details });

/** What an action on a card tells: `line` is the whole sentence for Chat, and the rest is what the main agent hears with the user's next message. */
export const toldOf = (project, { id, title, pr }, did, line) => ({
  did,
  project: nameOf(project),
  item: id,
  title,
  ...(pr ? { pr } : {}),
  line,
});

/** A merge's line. When more follows the merge, its issue's closing or what its run left, Chat waits for that (`after-merge.mjs`) to say it once. */
const toldOfMerge = (project, item, did, line) => ({
  ...toldOf(project, item, did, line),
  ...(followsUp(item) ? { follows: { slug: project.slug, item: item.id } } : {}),
});

/** The reply names the work by its title and project. Chat says the same with a PR's link too, so the user can tell which one it was. */
function cardReply(project, item, did, sentence) {
  const named = `"${item.title}" on ${nameOf(project)}`;
  const linked = item.pr ? `${named} (${item.pr})` : named;
  return reply(sentence(named), { runId: item.producingRunId || undefined, told: toldOf(project, item, did, sentence(linked)) });
}

// Long enough for a session to do the job, and short enough that a hand-off nothing came of brings its card back.
const WITH_MAIN_AGENT_MS = 3 * 3600000;
/** Where a run leaves finished work: on its local branch, or on its PR. */
export const isFinished = ({ state }) => ['branch', 'pr'].includes(state);

/** Work mode starts work on a finished branch itself unless it is off or held, and then nothing would start it at all. */
export function whyWorkModeWaits(mode, now) {
  if (!mode.enabled) return 'work mode is off';
  const until = pause => Boolean(pause) && Date.parse(pause.until) > now;
  if (mode.pausedAt || until(mode.usagePause) || until(mode.subscriptionPause)) return 'work mode is paused';
  return null;
}

/**
 * What work mode cannot start goes to the main agent, which hands it to one session. Nothing is queued, so the job runs once, and the card waits with
 * that session, saying what it is `doing`, until its time runs out. `asked` is the session's job, and `to` says it in the reply.
 */
export function handOff(root, { project, item, why, now, also = {} }, { asked, doing, did, to }) {
  const withMainAgent = { at: new Date(now).toISOString(), until: new Date(now + WITH_MAIN_AGENT_MS).toISOString(), doing };
  updateItem(root, project.slug, item.id, { ...also, withMainAgent, producingRunId: null }, now);

  const named = `"${item.title}" on ${nameOf(project)}`;
  const message = `${why.charAt(0).toUpperCase()}${why.slice(1)}, so the request is queued for the main agent to ${to(named)} in a session.`;
  const job = {
    project: nameOf(project),
    item: item.id,
    title: item.title,
    branch: item.branch,
    ...(item.pr ? { pr: item.pr } : {}),
    asked,
    why,
  };
  return reply(message, { runId: item.producingRunId || undefined, handOff: job, told: toldOf(project, item, did, message) });
}

// A job queued while work mode waits starts only once that ends, and the reply says so.
const queuedWhile = held => (held ? ` Nothing starts while ${held}.` : '');

const ASKED_REVIEW = 'asked for a review';
const SENT_BACK = 'sent it back with a note';
const REVIEW_JOB = {
  asked: 'Review this branch with the review tooling you have and fix what it finds that is real, then run its proof again and record it.',
  doing: 'reviewing it',
  did: ASKED_REVIEW,
  to: named => `review ${named}, run its proof again and record it`,
};

/** What a session does with the user's note, in their own words. With no note it closes whatever stops the branch merging, as a run would. */
function noteJob(words) {
  if (!words) {
    return {
      asked: 'Close whatever stops this branch merging, run its proof again and record it.',
      doing: 'getting it ready to merge',
      did: SENT_BACK,
      to: named => `close whatever stops ${named} merging, run its proof again and record it`,
    };
  }
  return {
    asked: `The user's note: "${words}" Make the change the user asked for on this branch, run its proof again and record it.`,
    doing: 'working on your note',
    did: SENT_BACK,
    to: named => `make the requested change on ${named}, run its proof again and record it`,
  };
}

// `low` is how people say the lowest level.
const levelNamed = word => (word === 'low' ? 'casual' : word);

function assertNotRunning(root, { slug }, { id, title }) {
  const running = ownerView(root).running.some(run => run.slug === slug && run.item === id);
  if (running) throw Error(`"${title}" is already running. hobkin work cancel ${id} stops it.`);
}

/** `autoPick` is `start --auto`, the start work mode used to have, where the top of the queue starts by itself. The user's own choice of auto-pick does the same. */
export function startMode(root, requested, { autoPick = false } = {}) {
  const started = startWork(root, requested, { autoPick });
  const { enabled, folder } = started;
  const view = ownerView(root);
  const next = view.owner ? 'The owner picks it up on its next tick.' : NEEDS_AN_OWNER;
  const { line } = forecastWork(root, planWork(root, view), view);
  const itself = started.autoPick ? ', and the top of the queue starts by itself' : '';
  return reply(`Work mode is on, starting from ${shortPath(folder)}${itself}. ${next} ${line}`, { enabled, folder });
}

export function stopMode(root) {
  const { enabled } = writeMode(root, { enabled: false });
  return reply('Work mode is off. Running agents finish, a look for projects stops, and nothing new starts until it is on again.', { enabled });
}

// While a Ludicrous run holds a project (076), Work stays off it until the run's pull request is merged or closed.
const ludicrousHolds = project => `Ludicrous mode is building ${nameOf(project)}, so Work stays paused there until its pull request is merged or closed.`;

export function pauseWork(root, reference) {
  if (reference) {
    const project = findProject(root, reference);
    if (project.ludicrous) {
      holdForLudicrous(root, project.slug, project.ludicrous.run, { pausedBefore: true });
      return reply(`${ludicrousHolds(project)} It stays paused after that too.`);
    }
    setProjectPaused(root, project.slug, true);
    return reply(`Paused ${nameOf(project)}. Work mode stays on, agents there finish, and nothing new starts on it until hobkin work resume ${project.slug}.`);
  }
  if (!readMode(root).enabled) return reply('Work mode is off, so nothing new starts anyway and there is nothing to pause.');
  writeMode(root, { pausedAt: new Date().toISOString() });
  return reply('Paused everywhere. Work mode stays on, running agents finish, and nothing new starts until hobkin work resume.');
}

export function resumeWork(root, reference) {
  const pauseLeft = () => planWork(root, ownerView(root)).pause?.line;
  if (reference) {
    const project = findProject(root, reference);
    if (project.ludicrous) throw Error(ludicrousHolds(project));
    setProjectPaused(root, project.slug, false);
    return reply(`Resumed ${nameOf(project)}. ${pauseLeft() ?? 'Its work is back in the queue.'}`);
  }

  const { pausedAt, subscriptionPause } = readMode(root);
  if (pausedAt || subscriptionPause) {
    writeMode(root, { pausedAt: null, subscriptionPause: null });
    return reply(`Resumed. ${pauseLeft() ?? 'The queue carries on at the next tick.'}`);
  }

  const otherPause = pauseLeft();
  return reply(otherPause ? `Nothing changed, because resume does not end this pause. ${otherPause}` : 'Nothing was paused, so nothing changed.');
}

export function takeProject(root, reference, level) {
  if (!reference) throw Error('Say which project.');
  const known = projectNamed(root, reference);
  const project = chooseProject(root, known?.slug ?? reference, levelNamed(level));
  return reply(`Took ${nameOf(project)} as ${project.level}. Its work joins the queue on the next tick.`, { slug: project.slug });
}

/** By hand, a path is checked as it never is for an agent's proposal, and a folder with a known project's name cannot take over that project. */
export async function addProject(root, reference, level) {
  if (!reference) throw Error('Say which folder.');
  if (projectNamed(root, reference)) return takeProject(root, reference, level);
  const folder = realFolder(reference);
  const known = readProject(root, slugOf(basename(folder)));
  if (known) throw Error(`${known.slug} is already a project, at ${shortPath(known.path ?? known.remote)}.`);
  if (level) assertLevel(levelNamed(level));
  const gitStarted = await startRepository(folder, basename(folder));
  const taken = takeProject(root, folder, level);
  return gitStarted ? { ...taken, message: `${taken.message} ${STARTED_GIT}`, gitStarted } : taken;
}

const STARTED_GIT = 'Hobkin started a git repository there.';

/**
 * The user's own add of a folder, as code or as a goal, from the window or the command line. Every project has a repository of its own, so a
 * folder with none gets one, with no remote, even inside another repository. The kind is what keeps pull requests and branches out of a goal. The
 * user's words become the project's directions, so the study and every run are given them. It throws in plain words, and writes nothing, on any refusal.
 */
export async function newProject(root, { path, kind = 'code', wants = '', level } = {}) {
  if (!['code', 'goal'].includes(kind)) throw Error(`A project is code or a goal, not ${kind}.`);
  if (!path) throw Error('Say which folder.');
  const goal = kind === 'goal';
  if (goal && !String(wants ?? '').trim()) throw Error('A goal needs your words, since they are what work mode works toward.');
  const folder = realFolder(path);
  const known = projectNamed(root, folder) ?? readProject(root, slugOf(basename(folder)));
  // A proposal for this very folder is taken as it always was, and by hand as code only. Anything else with this folder or this name is refused.
  const proposalForIt = known?.path === folder && known.state === 'proposed' && !goal;
  if (known && !proposalForIt) throw Error(`${known.slug} is already a project, at ${shortPath(known.path ?? known.remote)}.`);
  if (level) assertLevel(levelNamed(level));

  const gitStarted = await startRepository(folder, basename(folder));
  const chosen = chooseProject(root, folder, levelNamed(level), undefined, goal ? { kind } : {});
  writeDirections(root, chosen.slug, wants);
  const words = String(wants ?? '').trim() ? ' Your words are its directions.' : '';
  const next = goal
    ? `Work mode studies the folder and your words first, then files the first steps.${words}`
    : `Its work joins the queue on the next tick.${words}`;
  const made = gitStarted ? ` ${STARTED_GIT}` : '';
  return reply(`Took ${nameOf(chosen)} as ${goal ? 'a goal' : 'code'} at ${chosen.level}.${made} ${next}`, {
    slug: chosen.slug, name: nameOf(chosen), kind, ...(gitStarted ? { gitStarted } : {}),
  });
}

/** The key stops a repeat, as it does for agents. A title closed for good comes back, because adding it by hand says what changed. */
export function addItem(root, reference, title, brief) {
  const project = findProject(root, reference);
  if (!title) throw Error('Say the item\'s title.');
  const { slug } = project;
  const key = `hand:${title.toLowerCase()}`;
  const before = readItems(root, slug).find(item => item.key === key);
  const filed = fileItem(root, slug, {
    key,
    kind: 'improvement',
    title,
    brief: brief ?? title,
    ...(before ? { reopen: 'Added again by hand.' } : {}),
  });

  const details = { slug, id: filed.id };
  if (before?.state === filed.state) return reply(`Already filed on ${nameOf(project)} as ${filed.id}, ${filed.state}. Nothing changed.`, details);

  // What the user adds by hand is their own word, so it goes first, in the order they add it.
  if (project.state === 'chosen') pickNext(root, `item:${slug}:${filed.id}`);
  const next = project.state === 'chosen'
    ? 'It goes first in the queue, after anything picked before it.'
    : `Nothing runs until ${nameOf(project)} is taken.`;
  return reply(`Added "${title}" to ${nameOf(project)} as ${filed.id}. ${next}`, details);
}

// The plan's own keys still work, because the tab prints them and older conversations hold them.
function rowNames(reference, target) {
  const [, kind, slug, id] = QUEUE_KEY.exec(reference ?? '') ?? [];
  if (!kind) return { name: reference, wanted: target };
  return { name: slug, wanted: kind === 'item' ? id : kind };
}

const isDiscovery = (root, name) => name === 'discover' && !projectNamed(root, name);

/** A row of the queue. `unnamed` picks one for a project when the caller named none, and a look on a project with no study yet is that study. */
function queueRow(root, reference, target, unnamed = () => null) {
  const { name, wanted } = rowNames(reference, target);
  if (isDiscovery(root, name)) return { key: 'discover', label: 'the look for projects' };
  const project = findProject(root, name);
  const { slug } = project;
  const row = wanted ?? unnamed(project);
  if (!row) throw Error('Say which row: look, study or an item.');
  if (LOOKS.includes(row)) {
    const look = row === 'look' && !existsSync(paths(root, slug).project) ? 'study' : row;
    const label = look === 'guide' ? `the run guide for ${nameOf(project)}` : `the ${look} on ${nameOf(project)}`;
    return { project, key: `${look}:${slug}`, label };
  }
  const item = findItem(root, project, row);
  return { project, item, key: `item:${slug}:${item.id}`, label: `"${item.title}" on ${nameOf(project)}` };
}

function assertCanRun(root, { project, item }) {
  if (project && project.state !== 'chosen') throw Error(`${nameOf(project)} is ${project.state}, so nothing runs on it until it is taken.`);
  if (!item) return;

  assertNotRunning(root, project, item);
  const { title, state } = item;
  if (!statesThatRun.includes(state)) throw Error(`"${title}" is ${state}, so there is nothing to run.`);
}

function whenItStarts({ mode, pause, waitingOn, entries, free }, key, owner) {
  if (!mode.enabled) return 'Work mode is off, so it waits until Work mode is on.';
  if (!owner) return NEEDS_AN_OWNER;
  if (pause) return pause.line;
  if (waitingOn) return waitingOn;

  const entry = entries.find(row => row.key === key);
  if (!entry) return 'It starts once it is due.';

  const wait = rowWait(entry, free);
  return wait ? `For now it is waiting: ${wait}.` : 'It starts on the next tick.';
}

/** A row started now goes at once, as one extra worker when none is free, and waits out no gap between starts. What still holds it is a stop, the budget or its own wait. */
function whenItStartsNow({ mode, pause, entries, next, free }, key, owner) {
  if (!mode.enabled) return 'Work mode is off, so it waits until Work mode is on.';
  if (!owner) return NEEDS_AN_OWNER;

  const asExtraWorker = free > 0 ? '' : ' as one extra worker';
  if (next?.key === key) return `It starts now${asExtraWorker}.`;
  if (pause) return pause.line;
  const wait = entries.find(row => row.key === key)?.waiting;
  if (wait) return `For now it is waiting: ${wait}.`;
  return 'It starts once it is due.';
}

/**
 * This is the plan's run-now path. It only goes first: the worker ceiling, the gap between starts, the budget and every stop still decide when it
 * starts. `now` is the user's word to start it at once, and then neither the worker ceiling nor the gap between starts counts.
 */
export function triggerRow(root, reference, target, { now = false } = {}) {
  const view = ownerView(root);
  const nextOnProject = ({ slug }) => {
    const { entries } = planWork(root, view);
    const top = entries.find(entry => entry.slug === slug && !entry.skipped);
    return top?.item?.id ?? top?.kind ?? 'look';
  };

  const row = queueRow(root, reference, target, nextOnProject);
  assertCanRun(root, row);
  if (row.item?.state === 'branch') updateItem(root, row.project.slug, row.item.id, { state: 'open' });

  if (now) {
    pickNow(root, row.key);
    const when = whenItStartsNow(planWork(root, view), row.key, view.owner);
    return reply(`Queued ${row.label} to start at once. ${when}`, { key: row.key });
  }

  pickNext(root, row.key);
  const next = whenItStarts(planWork(root, view), row.key, view.owner);
  return reply(`Queued ${row.label} to run next. ${next}`, { key: row.key });
}

// A run names its project by slug and its item by id, and the user knows them by name and title.
function runningItem(root, { slug, item: id }) {
  const project = slug ? readProject(root, slug) : null;
  const item = project && id ? readItems(root, slug).find(entry => entry.id === id) : null;
  return { project, item: item ?? null };
}

/**
 * The same as `k` on a job, from another process: the owner reads the request on its next tick and kills the run. `decline` is `Stop it: not approved`,
 * and a project can run several items at once, so a no names its item. Cancelling without it stops them all.
 */
export function cancelRuns(root, reference, { decline = false } = {}) {
  if (!reference) throw Error('Say what to cancel: a project, a run id or an item id.');
  const { owner, running } = ownerView(root);
  const runs = runsNamed(root, running, reference);
  if (!owner) throw Error('Nothing is running, because no dashboard is open.');
  if (!runs.length) throw Error(`Nothing is running on ${reference}. hobkin work running lists what is.`);
  const withItems = decline ? runs.filter(run => run.item) : [];
  if (withItems.length > 1) throw Error(`More than one item is running on ${reference}. Name the item to say no to: ${withItems.map(run => run.item).join(', ')}.`);
  const notApproved = withItems[0] ?? null;
  if (decline && !notApproved) throw Error(`Nothing running on ${reference} has an item to say no to, so nothing was cancelled. hobkin work cancel ${reference} stops it for now.`);

  const ids = runs.map(({ id }) => id);
  for (const id of ids) requestCancel(root, id, Date.now(), { decline: id === notApproved?.id });

  const titles = runs.map(({ title }) => title).join(', ');
  if (!notApproved) {
    return reply(`Cancel requested for ${titles}. The owner stops it on its next tick, and a cancelled item goes to the end of the queue until hobkin work back puts it back.`, { runs: ids });
  }

  const { project, item } = runningItem(root, notApproved);
  return reply(`Cancel requested for ${titles}. The owner stops it on its next tick, then records "${item.title}" on ${nameOf(project)} as not approved, so it will not run again. Its branch stays.`, { runs: ids });
}

/** What `k` did once the user picked how a run stops. It is told like an action on a card, so the main agent hears it with their next message. */
export function toldStop(root, run, { decline = false } = {}) {
  if (!run) throw Error('It had already finished, so nothing was stopped.');
  const { project, item } = runningItem(root, run);
  if (item && decline) return cardReply(project, item, 'stopped it: not approved', named => stoppedSentence(named, true));
  if (item) return cardReply(project, item, 'stopped it for now', named => stoppedSentence(named, false));

  const line = `Stopped "${run.title}" for now.`;
  const told = {
    did: 'stopped it for now',
    ...(project ? { project: nameOf(project) } : {}),
    title: run.title,
    line,
  };
  return reply(line, { told });
}

export function skipRow(root, reference, target) {
  const { key, label } = queueRow(root, reference, target);
  skipInQueue(root, key);
  return reply(`Skipped ${label}. It stays at the end of the queue until hobkin work back puts it back.`, { key });
}

export function skipWork(root, reference, target) {
  const { name, wanted } = rowNames(reference, target);
  if (wanted || isDiscovery(root, name)) return skipRow(root, reference, target);
  const project = findProject(root, name);
  skipProject(root, project.slug);
  return reply(`Skipped ${nameOf(project)}. Nothing starts on it, and its items and branches stay.`);
}

export function putBackRow(root, reference, target) {
  const { key, label } = queueRow(root, reference, target);
  putBackInQueue(root, key);
  return reply(`Put ${label} back. It takes its place in the queue again.`, { key });
}

export function retryNow(root, reference, id) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  assertNotRunning(root, project, item);
  if (!statesThatRun.includes(item.state)) throw Error(`"${item.title}" is ${item.state}, so there is nothing to retry.`);
  retryItem(root, project.slug, item.id);
  if (movesFinishedWork(item)) return reply(`"${item.title}" goes to the front of the queue with its tries at zero.`);
  return reply(`"${item.title}" goes back in the queue with its tries at zero. Enter on its row, or hobkin work trigger, starts it now.`);
}

export function setLevel(root, reference, word) {
  const project = findProject(root, reference);
  const { level } = setProjectLevel(root, project.slug, levelNamed(word));
  return reply(`${nameOf(project)} is now ${level}. The next run there uses it, and running agents finish as they are.`);
}

export function setPriority(root, reference, word) {
  const project = findProject(root, reference);
  const changed = setProjectPriority(root, project.slug, word);
  return reply(`${nameOf(project)} is now ${changed.priority}, with a look ${everyWords(lookEveryHours(changed))}. Its work takes its new place in the queue on the next tick.`);
}

export function setPrMode(root, reference, word) {
  const project = findProject(root, reference);
  const { prMode } = setProjectPrMode(root, project.slug, word);
  return reply(`On ${nameOf(project)}, ${landings[prMode]}, from the next run.`);
}

/** `auto` hands the item back to the queue, which works its grade out again. */
export function setGrade(root, reference, id, word) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  if (!word) throw Error('Say a grade: P0 to P3, or auto.');

  const auto = word === 'auto';
  const graded = updateItem(root, project.slug, item.id, { grade: auto ? null : word });
  const grade = itemGrade(withPending(root, project), graded);
  return reply(`"${item.title}" on ${nameOf(project)} is now ${grade}${auto ? ', the grade the queue gives it' : ''}. It takes its new place on the next tick.`);
}

/**
 * The only way a review starts. `reviewAsked` is the user's word, so the item's next run is that review and no agent can set it. With work mode off or
 * paused a card's review of finished work goes to the main agent instead. No main agent hears a command, so `toMainAgent` is false there and it queues.
 */
export function requestReview(root, reference, id, { toMainAgent = true, now = Date.now() } = {}) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  assertNotRunning(root, project, item);
  if (![...statesThatRun, 'pr'].includes(item.state)) throw Error(`"${item.title}" is ${item.state}, so there is nothing to review.`);
  if (!item.branch) throw Error(`"${item.title}" has no branch yet, so there is nothing to review.`);

  const held = whyWorkModeWaits(readMode(root), now);
  if (held && toMainAgent && isFinished(item)) {
    return handOff(root, { project, item, why: held, now }, REVIEW_JOB);
  }

  updateItem(root, project.slug, item.id, { reviewAsked: true });
  retryItem(root, project.slug, item.id);
  return cardReply(project, item, ASKED_REVIEW, named => `${named} goes to the front of the queue for a review.${queuedWhile(held)} It leaves the list while it is reviewed, and comes back to approve with its grade.`);
}

const firstLine = text => String(text).split('\n', 1)[0];
const whyNoMerge = (error, base, title) => {
  if (error.message === 'conflict') return `"${title}" conflicts with ${base}, so nothing changed. Send an agent back to rebase it.`;
  if (/overwritten|uncommitted|local changes/i.test(`${error.stderr} ${error.message}`)) return 'Local uncommitted changes overlap this merge. Open Change Review and choose Approve and merge to preview keeping those edits on a new branch.';
  if (/cannot lock ref|but expected|not possible to fast-forward|moved since it was read/i.test(`${error.stderr ?? ''} ${error.message ?? ''}`)) {
    return `${base} moved while "${title}" was merging, so nothing changed.`;
  }
  return `"${title}" did not merge: ${firstLine(error.stderr || error.message)}`;
};

/**
 * Finished branches the default branch now holds, because a branch brings along whatever it was built on. Each is a landed change of its own.
 * With `part`, what landed is a checked part of work still in the queue: its item keeps its place, with the commit that landed, its tries back
 * at zero and no branch, so its next run starts from the default branch.
 */
async function closeWhatLanded({ root, repo, slug, merged, target, landing, now, part = false }) {
  const finished = readItems(root, slug).filter(item => item.id === merged.id || (item.state === 'branch' && item.branch));
  if (!finished.length) return 0;
  let mergedBranches = null;
  if (finished.length > 1) {
    const listed = await gitOrNothing(repo, 'branch', '--merged', target, '--format=%(refname:short)');
    if (listed) mergedBranches = new Set(listed.split('\n').filter(Boolean));
  }
  const plainBranch = name => typeof name === 'string' && !name.startsWith('refs/') && !/[\^~:@{\s]/.test(name);
  const held = await Promise.all(finished.map(item => (mergedBranches && plainBranch(item.branch)
    ? mergedBranches.has(item.branch)
    : isMerged(repo, item.branch, target))));
  const closing = finished.filter((_item, index) => held[index]);
  if (!closing.length) return 0;
  const units = readUnmerged(root).projects[slug]?.open ?? [];
  const unitByBranch = new Map();
  for (const unit of units) {
    if (!unitByBranch.has(unit.branch)) unitByBranch.set(unit.branch, unit);
  }
  const at = new Date(now).toISOString();
  const updates = closing.map(item => {
    if (part && item.id === merged.id) {
      const landedParts = [...(item.landedParts ?? []), { at, sha: target, route: landing.route }];
      return { id: item.id, change: { branch: null, attempts: 0, lastError: null, landedParts } };
    }
    const unit = unitByBranch.get(item.branch);
    const { size = null, area = null } = item.id === merged.id ? landing : unit ?? {};
    const landed = landedRecord(item, { ...landing, sha: target, at, safety: unit?.safety, size, area, spot: item.id === merged.id && landing.spot });
    return { id: item.id, change: { state: 'merged', mergedAt: at, ...AFTER_MERGE, ...(item.kind === SHIP_KIND ? {} : { landed }) } };
  });
  updateManyItems(root, slug, updates, now);
  return closing.length;
}

/** A stack lands bottom first, so a layer with one under it that has not landed is neither merged, published nor refreshed before it. */
export function assertLandsFirst(root, project, item) {
  const units = readUnmerged(root).projects[project.slug]?.open ?? [];
  const under = layerUnder(item, readItems(root, project.slug), units);
  if (under) throw Error(`"${under.title}" lands first: it is the layer under this one.`);
}

const assertSameHead = (title, offered, head) => {
  if (offered && offered !== head) throw Error(`"${title}" moved since it was offered, so nothing merged. It needs reading again.`);
};

/**
 * The only merge in work mode. It is the user's word, or, by their standing word, YOLO mode's pass and the verified proof lane's. It stays on this
 * machine: pushing is a separate step. `head` is the commit the yes was given for, and `route`, `read` and `readMs` say how it came, for what
 * `landed` records. `checked` is `{ tip, target }`: the commit Hobkin checked itself, made of this branch on that tip, which lands as it is or
 * not at all. Only the proof lane's lands for an item still in the queue, as a part of its work the item carries on from. `mayStart` lets a merge
 * nobody is looking at ask once more, right before the branch moves, whether it still may: with a no, nothing merges and the answer is null.
 */
export async function mergeItem(root, reference, id, { route = 'chat', read = 'none', readMs = 0, head = null, checked = null, keepEdits = null, expectedTip = null, mayStart = null, now = Date.now() } = {}) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  const { title, branch, state } = item;
  assertNotRunning(root, project, item);
  const byLane = Boolean(checked) && route === 'proof';
  const part = byLane && statesThatCarryOn.includes(state);
  if ((!statesThatMerge.includes(state) && !part) || !branch) throw Error(`"${title}" is ${state}, so there is no local branch to merge.`);
  assertLandsFirst(root, project, item);

  const repo = project.path ?? paths(root, project.slug).clone;
  const base = await defaultBranch(repo);
  const localBase = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${base}`);
  const tip = await landingTip(repo, base);
  if (!tip) throw Error(`"${title}" did not merge: ${nameOf(project)} has no ${base || 'default branch'} to merge into.`);
  if (expectedTip && expectedTip !== tip) throw Error(`${base} moved since the preview. Check the merge again.`);
  const candidate = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
  assertSameHead(title, head, candidate);
  if (!byLane) {
    const gap = await reviewBranchGap(repo, branch, candidate);
    if (gap) throw Error(gap);
  }
  if (await isMerged(repo, branch, tip)) throw Error(`"${title}" holds nothing ${base} lacks, so nothing changed.`);
  if (checked && checked.tip !== tip) throw Error(`${base} moved while "${title}" was checked, so nothing merged.`);

  const facts = await changeFacts(repo, base, branch);
  const { offer } = learningEnabled(root)
    ? (weighedRows(root, now).find(({ row }) => row.slug === project.slug && row.item === item.id) ?? {})
    : {};
  const target = await landBranch({ repo, base, branch, tip, expectedHead: head ?? candidate, expectedBase: localBase, message: `Merge: ${title}`, checked: checked?.target ?? null, keepEdits, mayStart })
    .catch(error => { throw Error(whyNoMerge(error, base, title)); });
  if (!target) return null;
  const landing = { ...facts, base: tip, route, read, readMs, spot: Boolean(offer?.spot) };
  const closed = await closeWhatLanded({ root, repo, slug: project.slug, merged: item, target, landing, now, part });
  const reviewed = readMs > 0 ? { reviewMinutes: readMs / 60000 } : {};
  noteOutcome(root, codeBranchClass(project.slug), { clean: true, ...reviewed }, now);
  const others = closed - 1;
  const alongside = others > 0 ? ` It brought ${others} earlier ${others === 1 ? 'branch' : 'branches'} with it.` : '';
  const kept = keepEdits ? ` Your checkout stays on ${keepEdits.branch} with your local edits intact.` : '';
  const message = part
    ? `Landed the checked part of "${title}" in ${base} on ${nameOf(project)}. The item stays open for what is left. Nothing was pushed.`
    : `Merged "${title}" into ${base} on ${nameOf(project)}.${alongside} Nothing was pushed.${kept}`;
  return reply(message, { runId: item.producingRunId || undefined, target, route, part, told: toldOfMerge(project, item, part ? 'landed its checked part locally' : 'merged it locally', message) });
}

const MERGE_PR_TIMEOUT_MS = 2 * 60000;
const browserOpener = process.platform === 'darwin' ? 'open' : 'xdg-open';

function prOf(root, reference, id) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  if (item.state !== 'pr' || !item.pr) throw Error(`"${item.title}" is ${item.state}, so it has no open PR.`);
  return { project, item };
}

/** Why a merge call that ended well left no merge behind: gh queues a PR or turns auto-merge on, and says nothing of it, on a branch that asks. */
function notMergedYet(pull) {
  if (!pull) return 'its host could not be read back';
  if (pull.state === 'OPEN') return 'it is still open, put in a merge queue or set to merge once its checks pass';
  if (pull.state === 'MERGED') return 'its host gives no merge commit';
  return `it is ${String(pull.state).toLowerCase()}`;
}

/**
 * The PR an item names, once its host says it is the one open on the item's own branch in the project's own repository. An item's address can
 * be written by a run's outcome, so it is never asked to merge on its word alone.
 */
async function ownPullOf(repo, item, gh) {
  const origin = await gitOrNothing(repo, 'remote', 'get-url', 'origin');
  const listing = ['pr', 'list', ...(origin ? ['--repo', origin] : []), '--head', item.branch, '--state', 'open', '--json', 'url'];
  let open = null;
  try {
    open = JSON.parse(await gh(listing, repo));
  } catch {
    // Said below, as the PR that could not be checked.
  }
  if (!Array.isArray(open)) throw Error(`"${item.title}" did not merge: the PR open on its branch could not be read, so nothing was asked.`);
  if (open.some(({ url }) => url === item.pr)) return item.pr;
  const there = open[0]?.url ? ` (that is ${open[0].url})` : '';
  throw Error(`"${item.title}" did not merge: ${item.pr} is not the pull request open on its branch ${item.branch} in this repository${there}, so nothing was asked.`);
}

/**
 * A PR lands on its host, and only on the user's word, so this is the one place Hobkin asks its host to merge one. `head` is the commit the user
 * saw, so a PR that moved since is refused there. `url` is the address a caller already checked, YOLO mode's, and only it is merged, said and
 * recorded; without one, the item's own address is checked against the PR open on its branch first. The item closes only once its host says
 * the PR merged, with the merge commit. A call that ended well with the PR still open, queued or set to merge later, is refused with why, and
 * carries `notMerged` and what the host said (`pull`), and the survey closes the item once its host says it merged.
 */
export async function mergePullRequest(root, reference, id, { head = null, url = null, verifyHead = false, gh = ghWithin(MERGE_PR_TIMEOUT_MS), now = Date.now() } = {}) {
  const { project, item } = prOf(root, reference, id);
  assertLandsFirst(root, project, item);
  const repo = project.path ?? paths(root, project.slug).clone;
  const address = url ?? await ownPullOf(repo, item, gh);
  const pinned = head ? ['--match-head-commit', head] : [];
  await gh(['pr', 'merge', address, '--merge', ...pinned], repo).catch(error => {
    // A gh that was cut short or failed ambiguously may have merged it on its host before ending, which the caller can read back.
    throw Object.assign(Error(`"${item.title}" did not merge: ${firstLine(error.stderr || error.message)}`), {
      cutShort: Boolean(error.killed || error.signal),
      code: error.code,
      stderr: error.stderr,
      cause: error,
    });
  });
  const pull = await pullNow(address, repo, gh);
  if (pull?.state !== 'MERGED' || !pull.mergeCommit?.oid) {
    const why = `"${item.title}" was sent to its host to merge, and its host has not said it merged: ${notMergedYet(pull)}. Hobkin marks it merged once its host says so.`;
    throw Object.assign(Error(why), { notMerged: true, pull });
  }
  if (verifyHead && (pull.headRefOid !== head || pull.url !== address)) throw Error(`The code host reported a different head or PR for "${item.title}". Its merge was not confirmed.`);
  const merged = { ...item, pr: address };
  closeMergedPull(root, project.slug, merged, pull, now);

  const named = `the PR for "${item.title}" on ${nameOf(project)}`;
  return reply(`Merged ${named}.`, { runId: item.producingRunId || undefined, told: toldOfMerge(project, merged, 'merged the PR', `Merged ${named}: ${address}.`) });
}

function recordExplicitHead(root, project, item, head, now, verified = false) {
  updateItem(root, project.slug, item.id, { explicitMergeHead: head }, now);
  if (!verified) return;
  const current = findItem(root, project, item.id);
  if (queuedByHobkin(current)) updateItem(root, project.slug, item.id, { ...NOTHING_WANTED, state: current.pr ? 'pr' : 'branch' }, now);
}

/** A hold of `explicitPullHolds` that is only Hobkin failing to read its host, with what it could not read. */
const UNREAD = /^(.+) could not be read$/;

/** An explicit order lands the named change without a native review gate, but never bypasses its host's protection. */
export async function mergeExplicit(root, reference, id, { head = null, requirePr = false, expectedPr = null, gh = ghWithin(MERGE_PR_TIMEOUT_MS), now = Date.now() } = {}) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  assertNotRunning(root, project, item);
  assertLandsFirst(root, project, item);
  const repo = project.path ?? paths(root, project.slug).clone;
  const queued = queuedByHobkin(item);
  if (requirePr && (!item.pr || (item.state !== 'pr' && !queued) || (expectedPr && expectedPr !== item.pr))) {
    throw Error(`The pull request for "${item.title}" changed. Nothing merged.`);
  }
  if (head && !/^[a-f0-9]{40}$/i.test(head)) throw Error('A merge commit pin must be a full SHA.');
  if (head && (queued || item.state === 'pr' || statesThatMerge.includes(item.state))) recordExplicitHead(root, project, item, head, now);
  if (item.state !== 'pr' && !(queued && item.pr)) {
    if ((!statesThatMerge.includes(item.state) && !queued) || !item.branch) return mergeItem(root, reference, id, { head, now });
    const tip = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${item.branch}`);
    if (!tip) throw Error(`"${item.title}" has no branch to merge.`);
    assertSameHead(item.title, head, tip);
    recordExplicitHead(root, project, item, tip, now, true);
    return mergeItem(root, reference, id, { head: tip, now });
  }
  const address = await ownPullOf(repo, item, gh);
  const base = await defaultBranch(repo);
  const viewFields = 'url,state,isDraft,isCrossRepository,headRefName,headRefOid,baseRefName,mergeable,mergeStateStatus,statusCheckRollup';
  const read = async () => JSON.parse(await gh(['pr', 'view', address, '--json', viewFields], repo));
  const verifyIdentity = view => {
    if (view.url !== address || view.state !== 'OPEN' || view.isCrossRepository !== false || view.headRefName !== item.branch || !base || view.baseRefName !== base || !/^[a-f0-9]{40}$/i.test(view.headRefOid ?? '')) {
      throw Error(`"${item.title}" did not merge: its open PR, branch, base or head could not be verified.`);
    }
    assertSameHead(item.title, head, view.headRefOid);
    head = view.headRefOid;
    recordExplicitHead(root, project, item, head, now, true);
  };
  let view = await read();
  verifyIdentity(view);
  if (view.isDraft === true) {
    await gh(['pr', 'ready', address], repo);
    view = await read();
    verifyIdentity(view);
  }
  const why = await explicitPullHolds({ gh, repo, view, address, head });
  // What Hobkin could not read of its host does not hold the user's order: the host's own clean state, read next, decides
  // it, and the host enforces its rules at the merge itself.
  const unread = why ? UNREAD.exec(why)?.[1] : null;
  if (why && !unread) throw Error(`"${item.title}" did not merge: ${why}.`);
  if (view.mergeable !== 'MERGEABLE' || view.isDraft !== false || view.mergeStateStatus !== 'CLEAN') throw Error(`"${item.title}" did not merge: its host has not confirmed it is ready and clean to merge (${view.mergeStateStatus}).`);
  const merged = await mergePullRequest(root, reference, id, { head, url: address, verifyHead: true, gh, now });
  return unread ? { ...merged, message: `${merged.message} Hobkin could not read ${unread}, so its host's own state decided the merge.` } : merged;
}

/** Opens an item's PR in the browser, to read or comment on it there. */
export async function openPullRequest(root, reference, id, { open = url => run(browserOpener, [url]) } = {}) {
  const { item } = prOf(root, reference, id);
  await open(item.pr);
  return reply(`Opened ${item.pr} in the browser.`);
}

const OPENED_PR = 'opened its PR';
const publishesAutomatically = (root, project, item) => ['published', 'draft'].includes(itemLanding(root, project, item));

/**
 * A PR's body: its branch's description, or else its brief. Work that came from a GitHub issue says it fixes that issue, so GitHub closes the
 * issue when the PR merges, and its description says so too. On a project that deploys, the issue stays open until the deploy that carries it
 * held (`deploys.mjs`), so the PR only refers to it, and a description that says it fixes the issue is made to refer to it instead.
 */
function bodyOf(description, { brief, title, issue }, { deploys }) {
  const named = issue ? `${issue.repo}#${issue.number}` : null;
  const line = named ? `${deploys ? 'Refs' : 'Fixes'} ${named}` : null;
  if (!existsSync(description)) return ['--body', [brief ?? title, line].filter(Boolean).join('\n\n')];
  const text = readFileSync(description, 'utf8');
  // The line a run writes, as `work-do.md` asks, is the one changed.
  const said = deploys && named ? text.split('\n').map(each => (each.trim().toLowerCase() === `fixes ${named}`.toLowerCase() ? line : each)).join('\n') : text;
  const kept = line && !said.toLowerCase().includes(line.toLowerCase()) ? `${said.trimEnd()}\n\n${line}\n` : said;
  if (kept !== text) writeFileSync(description, kept);
  return ['--body-file', description];
}

/** The open PR its host has for a branch, if any, so approving a branch twice never opens a second one. */
async function openPullFor(repo, origin, branch, gh) {
  const list = JSON.parse(await gh(['pr', 'list', '--repo', origin, '--head', branch, '--state', 'open', '--json', 'url,headRefOid'], repo));
  return Array.isArray(list) ? list[0] ?? null : null;
}

/**
 * The user approved a finished branch, and this opens its PR: the branch goes to the project's origin at exactly the commit they approved, and its
 * host gets a PR for it, or the open one it already has is kept. The item then waits on its PR, as one a run opened does, so its card offers to merge
 * that PR. Automatic callers need a configured PR mode; an explicit request may publish from off. `head` pins the approved commit.
 */
export async function publishItem(root, reference, id, { head = null, draft = false, automatic = false, gh = ghWithin(MERGE_PR_TIMEOUT_MS), now = Date.now() } = {}) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  if (automatic && !publishesAutomatically(root, project, item)) return null;
  const { title, branch, state } = item;
  assertNotRunning(root, project, item);
  if (state === 'pr' && item.pr) return cardReply(project, item, OPENED_PR, named => `${named} has its PR open already.`);
  if (!statesThatMerge.includes(state) || !branch) throw Error(`"${title}" is ${state}, so there is no finished branch to open a PR for.`);
  const { url, open } = await pushAndOpen(root, project, item, head, draft || project.prMode === 'draft', gh);
  const waiting = updateItem(root, project.slug, item.id, { state: 'pr', pr: url }, now);
  return cardReply(project, waiting, OPENED_PR, named => (open ? `${named} already had a PR open for its branch, and now waits on it.` : `Opened a PR for ${named}.`));
}

/** A worker can offer only its own tested commit. It stays in progress while the worker checks CI. */
export async function openRunPull(root, reference, id, head) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  const running = ownerView(root).running.some(run => run.slug === project.slug && run.item === item.id && run.branch === item.branch);
  if (!running || item.state !== 'doing' || !item.branch || !head) throw Error('Only a running item can open a PR for its tested commit.');
  if (!publishesAutomatically(root, project, item)) return { pr: null };
  const { url } = await pushAndOpen(root, project, item, head, project.prMode === 'draft', ghWithin(MERGE_PR_TIMEOUT_MS));
  return { pr: url };
}

async function pushAndOpen(root, project, item, head, draft, gh) {
  const { title, branch } = item;
  assertLandsFirst(root, project, item);

  const repo = project.path ?? paths(root, project.slug).clone;
  const base = await defaultBranch(repo);
  if (branch === base) throw Error('The default branch is never pushed to open a PR.');
  const { head: tip, status } = await branchComparison(repo, branch);
  if (!tip) throw Error(`"${title}" has no branch ${branch} here, so no PR was opened.`);
  if (head && head !== tip) throw Error(`"${title}" moved since it was approved, so no PR was opened. It needs reading again.`);
  const gap = await reviewBranchGap(repo, branch, tip);
  if (gap) throw Error(gap);
  if (status !== 'pending') throw Error('No pending committed change could be verified. Check the branch and its base before opening a PR.');
  const origin = await gitOrNothing(repo, 'remote', 'get-url', 'origin');
  if (!origin) throw Error(`${nameOf(project)} has no origin to push to, so no PR was opened.`);

  await run('git', ['-C', repo, 'push', 'origin', `${tip}:refs/heads/${branch}`], { timeout: MERGE_PR_TIMEOUT_MS }).catch(error => {
    throw Error(`"${title}" was not pushed: ${firstLine(error.stderr || error.message)}`);
  });
  const open = await openPullFor(repo, origin, branch, gh);
  let url = open?.url;
  if (!url) {
    const body = bodyOf(prFile(root, project.slug, item.id), item, { deploys: Boolean(deployPathOf(root, project.slug)) });
    const created = await gh(['pr', 'create', '--repo', origin, '--head', branch, '--base', base, '--title', title, ...body, ...(draft ? ['--draft'] : [])], repo).catch(error => {
      throw Error(`"${title}" was pushed, and its PR did not open: ${firstLine(error.stderr || error.message)}`);
    });
    url = created.trim().split('\n').at(-1);
  }
  return { url, open };
}

const canonicalIdentified = text => {
  const cleaned = String(text ?? '').replaceAll('**', '').trim();
  const match = cleaned.match(/^(A\d+)[.:)]?\s+(.+)$/);
  return match ? `${match[1]}. ${match[2].trim()}` : null;
};

// Explicit checklists are a durable contract. Preserve IDs and distinct entries rather than collapsing equal text.
export function acceptanceCriteria(brief = '') {
  const criteria = [];
  let section = false;
  for (const line of brief.split('\n')) {
    if (/^\s*(?:#+\s*)?acceptance(?: criteria| checks| checklist)?:?\s*$/i.test(line.replaceAll('**', ''))) {
      section = true;
      continue;
    }
    const checkbox = line.match(/^\s*[-*]\s+\[[ xX]\]\s+(.+)$/);
    const identified = line.replaceAll('**', '').match(/^\s*(?:[-*]\s+)?(A\d+)[.:)]?\s+(.+)$/);
    const bullet = section && line.match(/^\s*(?:[-*]|\d+[.)])\s+(.+)$/);
    if (checkbox) {
      const raw = checkbox[1].trim();
      const entry = canonicalIdentified(raw) ?? raw;
      if (entry) criteria.push(entry);
    } else if (identified) {
      criteria.push(`${identified[1]}. ${identified[2].trim()}`);
    } else if (bullet) {
      const raw = bullet[1].trim();
      const entry = canonicalIdentified(raw) ?? raw;
      if (entry) criteria.push(entry);
    } else if (line.trim()) {
      section = false;
    }
  }
  return criteria;
}

async function strictProofGap(root, slug, item, repo, head) {
  const runs = readRuns(root).filter(run => run.project === slug && run.item === item && run.head === head);
  const names = new Set(runs.map(run => run.spec));
  const specs = (await specsAt(repo, head)).filter(({ spec }) => names.has(spec));
  const facts = modelFacts(runs, { slug, head, specs });
  return facts.length && facts.length === names.size && facts.every(fact => fact.formal) ? null : 'No passing strict proof for every recorded model on this item at the candidate commit.';
}

const VACUOUS_WORDS = new Set([
  'ok', 'okay', 'k', 'yes', 'yep', 'yeah', 'yup', 'y', 'true',
  'done', 'complete', 'completed', 'finished', 'ready',
  'pass', 'passed', 'passing', 'green', 'success', 'succeeded', 'successful',
  'lgtm', 'works', 'working', 'worked', 'fixed', 'fix',
  'good', 'great', 'fine', 'nice', 'clean', 'valid',
  'checked', 'check', 'verified', 'verify', 'confirmed', 'confirm', 'tested', 'test', 'tests',
  'looks', 'look', 'all', 'it', 'is', 'its', 'this', 'that', 'to', 'me', 'now', 'here', 'still', 'just', 'very', 'so', 'and', 'already', 'sure', 'indeed',
]);

// Observable single-token evidence: an artifact/run ID (`check-one`), file path (`test/a.test.mjs`), line ref (`app.mjs:12`), or commit SHA with a digit.
const OBSERVABLE_TOKEN = /^(?:[a-z0-9]+[-_/:#.][a-z0-9._:/#-]+|(?=[0-9a-f]*\d)[0-9a-f]{7,64})$/i;

export function isSubstantiveEvidence(evidence) {
  if (typeof evidence !== 'string') return false;
  const trimmed = evidence.trim();
  if (trimmed.length < 4) return false;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  const words = tokens.map(token => token.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')).filter(Boolean);
  if (!words.length) return false;
  if (tokens.length === 1) {
    const clean = tokens[0].replace(/^[("'[\s]+|[)"'\].,!?;:\s]+$/g, '');
    if (!OBSERVABLE_TOKEN.test(clean)) return false;
    const parts = clean.toLowerCase().split(/[-_/:#.]+/).filter(Boolean);
    return parts.some(part => !VACUOUS_WORDS.has(part));
  }
  const hasObservableDetail = tokens.some(token => /\d/.test(token) || /[/_:]/.test(token) || /\.[a-z0-9]{1,8}\b/i.test(token));
  const substantiveWords = words.filter(word => !VACUOUS_WORDS.has(word));
  return hasObservableDetail || substantiveWords.length >= 1;
}

function reportMatchesCriterion(report, criterion) {
  if (!report || typeof report.criterion !== 'string') return false;
  if (report.criterion === criterion) return true;
  const criterionId = canonicalIdentified(criterion);
  if (!criterionId) return false;
  const reportCanonical = canonicalIdentified(report.criterion);
  if (reportCanonical && reportCanonical === criterionId) return true;
  if (typeof report.id === 'string' && /^A\d+$/.test(report.id.trim())) {
    return `${report.id.trim()}. ${report.criterion.trim()}` === criterionId;
  }
  return false;
}

export function passedCriteria(criteria, acceptance) {
  const reports = Array.isArray(acceptance?.checks) ? acceptance.checks : [];
  const counts = new Map();
  for (const criterion of criteria) counts.set(criterion, (counts.get(criterion) ?? 0) + 1);
  const allowed = new Map();
  for (const [criterion, needed] of counts) {
    const matching = reports.filter(report => reportMatchesCriterion(report, criterion));
    if (matching.length > needed) {
      allowed.set(criterion, 0);
      continue;
    }
    const valid = matching.filter(report => report.status === 'passed' && isSubstantiveEvidence(report.evidence)).length;
    allowed.set(criterion, Math.min(valid, needed));
  }
  const passed = [];
  for (const criterion of criteria) {
    const left = allowed.get(criterion) ?? 0;
    if (left > 0) {
      passed.push(criterion);
      allowed.set(criterion, left - 1);
    }
  }
  return passed;
}

function acceptanceGap(criteria, acceptance, head, needsHead) {
  if (needsHead && (!head || acceptance?.head !== head)) return 'Acceptance evidence is missing or does not match the current branch head.';
  const remaining = [...passedCriteria(criteria, acceptance)];
  const missing = [];
  for (const criterion of criteria) {
    const at = remaining.indexOf(criterion);
    if (at >= 0) remaining.splice(at, 1);
    else missing.push(criterion);
  }
  return missing.length ? `Acceptance checks still unproved: ${missing.join('; ')}` : null;
}

/**
 * `done` means no change was needed, so a branch holding commits the default branch lacks is finished work, whatever a run called it.
 * A fix's run works on a branch that belongs to the item that made it. With nothing to read here the run's word stands.
 */
export async function trueOutcome(root, slug, change) {
  // A run reports progress; it never rewrites the assignment it is measured against.
  const { brief: ignoredBrief, acceptanceGap: ignoredGap, ...outcome } = change;
  change = outcome;
  if (change.left != null && typeof change.left !== 'string') throw Error('left must be text or null.');
  if (!['done', 'branch', 'pr'].includes(change.state)) return Object.hasOwn(change, 'left') ? { ...change, acceptanceGap: null } : change;
  const item = readItems(root, slug).find(({ id }) => id === change.id);
  const branch = change.branch ?? item?.branch;
  const project = readProject(root, slug);
  const left = change.left ?? (change.left === null || item?.acceptanceGap ? null : item?.left);
  if (typeof left === 'string' && left.trim() && !/^(?:none|nothing(?: remains)?|n\/a)[.!]?$/i.test(left.trim())) return { ...change, state: 'open', left, acceptanceGap: null };
  const checks = acceptanceCriteria(item?.brief);
  let comparison = null;
  if (checks.length) {
    const repo = project?.path ?? paths(root, slug).clone;
    const needsHead = !isGoal(project) && Boolean(branch || change.state !== 'done');
    comparison = branch && needsHead ? await branchComparison(repo, branch) : null;
    const head = comparison?.head ?? null;
    const requiresStrictProof = checks.some(line => line.includes('hobkin proof check') && /strict TLAPS/i.test(line));
    const gap = acceptanceGap(checks, change.acceptance, head, needsHead)
      || (requiresStrictProof && await strictProofGap(root, slug, item.id, repo, head));
    if (gap) return { ...change, state: 'open', left: gap, acceptanceGap: gap };
    change = { ...change, left: null, acceptanceGap: null };
  }
  if (change.state === 'done' && (!branch || !project || item?.kind === SHIP_KIND)) return change;

  // Leave unfinished code in its own checkout for the worker to resume. A clean project folder
  // is neither necessary nor sufficient: the worker may have a separate linked worktree.
  const unfinished = gap => ({ ...change, state: 'open', left: gap, acceptanceGap: gap });
  if (typeof branch !== 'string' || !branch) return unfinished('Name the branch with the committed change before asking for review.');
  const repo = project?.path ?? paths(root, slug).clone;
  comparison ??= await branchComparison(repo, branch);
  if (change.state === 'done' && !comparison.head) return change;
  const gap = await reviewBranchGap(repo, branch, comparison.head);
  if (gap) return unfinished(gap);
  if (change.state !== 'done') {
    if (comparison.status !== 'pending') return unfinished('No pending committed change could be verified. Check the branch against its base, or report done if nothing remains.');
    const pr = change.pr ?? item?.pr;
    if (change.state === 'pr' && (typeof pr !== 'string' || !/^https?:\/\/[^\s]+\/pull\/[1-9]\d{0,8}(?:[/?#]\S*)?$/.test(pr))) {
      return unfinished('Name the open pull request for this branch, or report a local branch instead.');
    }
    if (change.acceptance?.head && change.acceptance.head !== comparison.head) return unfinished('Recheck the change at its new commit before asking for review.');
    return { ...change, branch, ...(change.state === 'pr' ? { pr } : {}), left: null, acceptanceGap: null };
  }
  if (comparison.status === 'unknown') return change;
  if (change.acceptance?.head && change.acceptance.head !== comparison.head) {
    throw Error('Acceptance evidence does not match the current branch head.');
  }
  if (comparison.status === 'integrated') return { ...change, completedHead: comparison.head };
  return comparison.status === 'pending' ? { ...change, state: 'branch', branch, left: null, acceptanceGap: null } : change;
}

/** A no or a branch sent back counts against its pattern, so this keeps the area it had, which nothing else will once the survey moves on. */
function pushbackOn(root, { slug }, { branch, pushbacks = [] }, now) {
  const unit = (readUnmerged(root).projects[slug]?.open ?? []).find(known => known.branch === branch);
  return { pushbacks: [...pushbacks, { at: new Date(now).toISOString(), area: unit?.area ?? null }] };
}

/**
 * Work filed for an item's branch, as a description of what its run left, has nothing left to describe once the item is done, or once
 * its run was stopped as not approved. It leaves the queue, as a drop does, and teaches nothing. A no from a card keeps it, so deleting
 * the branch still names it in what it takes.
 */
function dropWorkFor(root, slug, id, now = Date.now()) {
  for (const other of readItems(root, slug)) {
    if (other.ships === id && runnableStates.includes(other.state)) updateItem(root, slug, other.id, { state: 'dropped' }, now);
  }
}

function recordNo(root, project, item, now) {
  updateItem(root, project.slug, item.id, { state: 'declined', ...pushbackOn(root, project, item, now) }, now);
}

/** One answer of the user's is one override of the project's branch work, however many branches it named. */
const overriddenOn = (root, project, now) => noteOutcome(root, codeBranchClass(project.slug), { clean: false, override: true }, now);

function sayNo(root, reference, id, now) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  assertNotRunning(root, project, item);
  recordNo(root, project, item, now);
  return { project, item };
}

/** A no is the user's answer, and it is what learning reads. The branch stays, so changing their mind costs nothing. */
export function declineItem(root, reference, id, now = Date.now()) {
  const { project, item } = sayNo(root, reference, id, now);
  overriddenOn(root, project, now);
  return cardReply(project, item, 'said no', named => `Said no to ${named}. Its branch stays, and Hobkin learns from this.`);
}

/** The same no, for a run the user stopped as not approved. The owner records it once that run has ended, so nothing the run recorded on its way out stands. */
export function declineStopped(root, slug, id, now = Date.now()) {
  const { project, item } = runningItem(root, { slug, item: id });
  if (!item) return;
  recordNo(root, project, item, now);
  overriddenOn(root, project, now);
  // Work filed for its branch while the run was ending, as a description of what it recorded, goes with the no.
  dropWorkFor(root, slug, id, now);
}

// Items nothing works on any more, so a branch only they name is free to go.
const overStates = ['merged', 'done', 'declined', 'dropped'];
const DELETE_BRANCH_TIMEOUT_MS = 2 * 60000;

/**
 * The branch an item made for itself is `hobkin/` and its work name, which starts with its id. A branch outside `hobkin/` that the item names,
 * such as one a session made for it, is its own too: the preview names it and what goes with it before anything does. A `hobkin/` branch of
 * another item's id never is, so a fix on another item's branch has none of its own.
 */
const isOwnBranch = ({ id }, branch) => (branch.startsWith(BRANCH_PREFIX) ? branch === `${BRANCH_PREFIX}${id}` || branch.startsWith(`${BRANCH_PREFIX}${id}-`) : true);

/** The files and folders git ignores in a tree, by the pattern that matched them, sorted: `.env`, `build/`. */
async function ignoredIn(tree) {
  const listed = await gitOrNothing(tree, 'status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=normal');
  return listed.split('\0').filter(entry => entry.startsWith('!! ')).map(entry => entry.slice(3)).sort();
}

/** The item's own tree, once it let go of its branch at a commit of that branch: it goes with the branch, or it would hold those commits for good. */
async function treeLeftOn(root, slug, item, tips) {
  const tree = itemTree(root, slug, item);
  if (!statSync(join(tree, '.git'), { throwIfNoEntry: false })?.isFile() || await currentBranch(tree)) return null;
  const at = await gitOrNothing(tree, 'rev-parse', '--verify', '--quiet', 'HEAD');
  const onIt = at ? await Promise.all(tips.map(tip => isMerged(tree, at, tip))) : [];
  return onIt.some(Boolean) ? realPlace(tree) : null;
}

/**
 * What deleting an item's own branch takes, read and never changed: the branch on this Mac and on origin, the Hobkin tree that goes with it, how
 * many commits are on it alone, and `sharing`, the other unfinished items that work on it too and are dropped with it. It refuses, before anything
 * goes, while the item or one of those runs, when the branch is not the item's own, and when the user's own folder, or any folder Hobkin did not
 * make, has it checked out. A tree goes only when nothing in it is uncommitted.
 */
async function whatDeletingTakes(root, project, item) {
  const { slug } = project;
  const { title, branch } = item;
  const initialRunning = ownerView(root).running;
  if (initialRunning.some(run => run.slug === slug && run.item === item.id)) throw Error(`"${title}" is running, so its branch cannot be deleted now.`);
  if (!branch) throw Error(`"${title}" has no branch of its own, so there is nothing to delete.`);
  const repo = project.path ?? paths(root, slug).clone;
  if (!isOwnBranch(item, branch) || branch === await defaultBranch(repo)) throw Error(`${branch} is not the branch "${title}" made for itself, so it is not deleted.`);
  const sharing = readItems(root, slug).filter(other => other.id !== item.id && other.branch === branch && !overStates.includes(other.state));
  const runningNow = sharing.length ? new Set(ownerView(root).running.filter(run => run.slug === slug).map(run => run.item)) : null;
  const busy = runningNow ? sharing.find(other => runningNow.has(other.id)) : null;
  if (busy) throw Error(`"${busy.title}" is running on ${branch}, so it is not deleted now.`);

  const here = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`) || null;
  const pushed = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`) || null;
  if (!here && !pushed) throw Error(`${branch} is gone already, on this Mac and on origin, so there is nothing to delete.`);
  const tips = [here, pushed].filter(Boolean);

  const holder = here ? await worktreeOn(repo, branch) : null;
  if (holder && holder === realPlace(repo)) throw Error(`${branch} is checked out in the project's own folder, ${shortPath(repo)}, so it is not deleted. Switch that folder to another branch first.`);
  if (holder && !holder.startsWith(`${realPlace(paths(root, slug).trees)}${sep}`)) throw Error(`${branch} is checked out in ${shortPath(holder)}, a folder Hobkin did not make, so it is not deleted.`);
  const worktree = holder ?? await treeLeftOn(root, slug, item, tips);
  // Every untracked file counts, also where the project's own git config hides them from a plain status.
  if (worktree && await gitOrNothing(worktree, 'status', '--porcelain', '--untracked-files=all')) throw Error(`Its worktree at ${shortPath(worktree)} has changes that were never committed, so nothing is deleted.`);
  // What git ignores in the tree, such as a .env or a build, goes with it, so the preview names it.
  const ignored = worktree ? await ignoredIn(worktree) : [];

  const url = pushed ? await gitOrNothing(repo, 'remote', 'get-url', 'origin') : '';
  // Commits no other branch or tag on this Mac holds. A remote-tracking branch is left out: it can name a branch that origin no longer has.
  // Git says nothing when it cannot count them.
  const lost = await gitOrNothing(repo, 'rev-list', '--count', ...tips, '--not', `--exclude=${branch}`, '--branches', '--tags');
  const also = sharing.length ? { sharing: sharing.map(({ id, title: named }) => ({ id, title: named })) } : {};
  return { branch, here, remote: pushed ? { name: 'origin', url, sha: pushed } : null, worktree, ignored, lost: lost === '' ? null : Number(lost), ...also };
}

/** The other items a deletion drops, by title: `"A"`, `"A" and "B"`. */
const titlesOf = items => items.map(({ title }) => `"${title}"`).join(', ').replace(/, ([^,]*)$/, ' and $1');

/**
 * Deletes an item's own branch, only ever on the user's word, after they were shown what it takes: `look` reads that and deletes nothing, and the
 * deletion goes only when `expect` is exactly what the look answered. Its tree goes first, because git keeps a branch a tree holds, then the branch
 * on this Mac, then on origin, each pinned to the commit that was shown. A step that fails says what was already done and stops there. Nothing else
 * is touched: no other branch, never the default branch, and never the user's own folder.
 */
export async function deleteItemBranch(root, reference, id, { look = false, expect = null } = {}) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  const plan = await whatDeletingTakes(root, project, item);
  const { branch, here, remote, worktree } = plan;
  const where = [here && 'on this Mac', remote && 'on origin'].filter(Boolean).join(' and ');
  const sharing = plan.sharing ?? [];
  const alsoDrops = sharing.length ? ` It also drops ${titlesOf(sharing)}, which ${sharing.length === 1 ? 'works' : 'work'} on it too.` : '';
  if (look) return reply(`It deletes ${branch} ${where}${worktree ? `, with its worktree${plan.ignored.length ? ' and the files git ignores in it' : ''}` : ''}.${alsoDrops}`, { plan });
  if (JSON.stringify(expect) !== JSON.stringify(plan)) throw Error(`What deleting ${branch} takes has changed since it was shown, so nothing was deleted.`);

  const repo = project.path ?? paths(root, project.slug).clone;
  const git = gitWithin(DELETE_BRANCH_TIMEOUT_MS);
  const done = [];
  const stopped = (missed, error) => {
    const said = done.length ? `${done.join(' and ')}, but ${missed}` : `Nothing was deleted: ${missed}`;
    return Error(error ? `${said}: ${firstLine(error.stderr || error.message).trim()}` : `${said}.`);
  };
  if (worktree) {
    if (!await retireTree({ repo, tree: worktree })) throw stopped(`git would not remove its worktree at ${shortPath(worktree)}`);
    done.push('Removed its worktree');
  }
  if (here) {
    await git(repo, 'update-ref', '-d', `refs/heads/${branch}`, here).catch(error => { throw stopped(done.length ? `${branch} was not deleted on this Mac` : `git would not delete ${branch}`, error); });
    await gitOrNothing(repo, 'config', '--remove-section', `branch.${branch}`);
    done.push(`${done.length ? 'deleted' : 'Deleted'} ${branch} on this Mac`);
  }
  if (remote) {
    await git(repo, 'push', '--quiet', `--force-with-lease=refs/heads/${branch}:${remote.sha}`, 'origin', `:refs/heads/${branch}`).catch(async error => {
      // Gone from origin already, as when its pull request was merged with its branch deleted there: what this Mac remembers of it goes too.
      if (/remote ref does not exist/.test(error.stderr ?? '')) return gitOrNothing(repo, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
      throw stopped(done.length ? 'it was not deleted on origin' : `origin would not delete ${branch}`, error);
    });
  }
  // The items that worked on it have nothing left to work on: they leave the queue, as a drop does, and teach nothing.
  for (const { id } of sharing) updateItem(root, project.slug, id, { state: 'dropped' });
  const did = [`Deleted ${branch} ${where}`, ...(worktree ? ['removed its worktree'] : []), ...(sharing.length ? [`dropped ${titlesOf(sharing)}`] : [])];
  return reply(`${did.length > 2 ? `${did.slice(0, -1).join(', ')}, and ${did.at(-1)}` : did.join(', and ')}.`, { deleted: plan });
}

// For a local branch, read its ref directly and last. A multi-read ancestry comparison can
// report an early head even if that ref moves while the other queries are outstanding.
async function exactFinishedComparison(repo, item) {
  if (item.pr) return riskComparison(repo, item);
  const head = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${item.branch}^{commit}`);
  return { head, status: head ? 'pending' : 'unknown' };
}

/** A native row's approval must survive the last asynchronous read, not just the host's snapshot. */
export async function actOnExactFinished(root, action, slug, id, pin, { compare = exactFinishedComparison, now = Date.now() } = {}) {
  const stale = () => { throw Error('This finished change or Work owner has changed. Nothing was done.'); };
  const read = () => {
    if (!pin.current?.() || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(pin.head) || !pin.at || !pin.branch) stale();
    const project = readProject(root, slug);
    const rows = readItems(root, slug).filter(row => row.id === id);
    const item = rows[0];
    if (!project || project.state !== 'chosen' || rows.length !== 1 || !item || !['branch', 'pr', 'done'].includes(item.state) || item.closedByUser || item.withMainAgent || item.mergeWhenFresh || movesFinishedWork(item) || item.updatedAt !== pin.at || item.branch !== pin.branch || (item.pr ?? null) !== pin.pr || whyProjectWaits(root, project, now)) stale();
    if (!pin.nativeIdentity || createHash('sha256').update(JSON.stringify([project, item])).digest('hex') !== pin.nativeIdentity) stale();
    assertNotRunning(root, project, item);
    return { project, item };
  };
  const before = read();
  const comparison = await compare(before.project.path ?? paths(root, slug).clone, before.item);
  const after = read();
  if (comparison.head !== pin.head || comparison.status !== 'pending' || JSON.stringify(before) !== JSON.stringify(after)) stale();
  // No await between final identity check and the existing synchronous writes.
  if (action === 'ask') return askAgent(root, slug, id, pin.note, { now, toMainAgent: false });
  if (action === 'done') return markDone(root, slug, id);
  if (action === 'decline') return declineItem(root, slug, id, now);
  stale();
}

/**
 * Sends an agent back to a finished branch or PR with the user's words, which go first in the queue like a review does. With work mode off or paused
 * a card's note goes to the main agent instead, as a review does. `answering` is a run's own question being answered, which says nothing against the work.
 */
export function askAgent(root, reference, id, note, { answering = false, toMainAgent = true, now = Date.now() } = {}) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  assertNotRunning(root, project, item);
  if (![...statesThatRun, 'pr'].includes(item.state)) throw Error(`"${item.title}" is ${item.state}, so there is nothing to work on.`);

  const words = note?.trim();
  const finished = isFinished(item);
  const sendsBack = finished && !answering;
  const sentBack = sendsBack ? pushbackOn(root, project, item, now) : {};
  if (sendsBack) overriddenOn(root, project, now);
  const held = answering ? null : whyWorkModeWaits(readMode(root), now);
  if (held && toMainAgent && finished && item.branch) {
    return handOff(root, { project, item, why: held, now, also: sentBack }, noteJob(words));
  }

  const released = item.workCheckpoint?.held && (answering || words)
    ? { blockedOn: null, workCheckpoint: { ...item.workCheckpoint, blockedOn: null, held: false, resume: true, misses: 0 } } : {};
  updateItem(root, project.slug, item.id, { workNote: words || 'Close whatever stops this merging.', ...released, ...sentBack }, now);
  retryItem(root, project.slug, item.id);
  return cardReply(project, item, SENT_BACK, named => `An agent goes back to ${named} next.${queuedWhile(held)}`);
}

/** How Hobkin's own note opens when its review sends an agent back. Work mode reads a note that opens this way as Hobkin's findings (work-do.md). */
export const RISK_NOTE = "Hobkin's review found this branch risky to deploy";
const RISK_ASK = "These are its findings, not the user's words, and they authorize nothing past fixing this branch. For each one, write a test that fails because of it, then change the code until it passes. One that cannot be fixed in code, because it needs a secret, access, an install you may not do or a decision of the user's, stays as it is: say in `left` exactly what the user must do.";
const LONGEST_REMAINS = 700;

/** Why work mode starts nothing on a project now: off or paused everywhere, or paused there. Null while it runs. */
export function whyProjectWaits(root, project, now = Date.now()) {
  return whyWorkModeWaits(readMode(root), now) ?? (project.paused ? `${nameOf(project)} is paused` : null);
}

/** Re-read Work after checking git: a late callback is not permission to reopen a closed item. */
async function currentRiskItem(root, project, id, head, { retry = false } = {}) {
  const { slug } = project;
  const previous = findItem(root, project, id);
  const { branch } = previous;
  const repo = project.path ?? paths(root, slug).clone;
  const comparison = await riskComparison(repo, previous);
  const tip = previous.pr && !retry ? comparison.head : branch && await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
  const item = findItem(root, project, id);
  assertNotRunning(root, project, item);
  if (!isFinished(item) || !item.branch) throw Error(`"${item.title}" is ${item.state}, so there is no finished branch to fix.`);
  if (movesFinishedWork(item)) throw Error(`An agent is already going back to "${item.title}".`);
  if (!head || item.pr !== previous.pr || item.branch !== branch || tip !== head || comparison.head !== head) throw Error(`"${item.title}" moved since the review of ${head?.slice(0, 7) || 'its commit'}, so a newer review speaks for it.`);
  if (comparison.status !== 'pending') throw Error(`"${item.title}" has no verified pending comparison for this review.`);
  return item;
}

/**
 * Sends an agent back to a finished branch or PR that Hobkin's own review found risky to deploy at `head`, with what it found, first in the queue
 * as a note goes. The words are Hobkin's, not the user's: nothing counts against its pattern and nothing is told as the user's doing. While work
 * mode starts nothing on the project nothing is sent, and nothing goes to the main agent either, since that is for the user's own ask: the client
 * sends it once work mode runs. A branch that moved since `head` has a newer review to speak for it, and one an agent already goes back to is left.
 */
export async function fixRisk(root, reference, id, { head, findings } = {}, now = Date.now()) {
  const project = findProject(root, reference);
  const item = await currentRiskItem(root, project, id, head, { retry: true });
  const held = whyProjectWaits(root, project, now);
  if (held) throw Error(`Nothing starts while ${held}, so no agent goes back to "${item.title}" yet.`);

  const note = `${RISK_NOTE} at ${head.slice(0, 7)}. ${RISK_ASK}\n\n${String(findings ?? '').trim()}`;
  const reviewedRisk = { head, reason: String(findings ?? '').trim().slice(0, LONGEST_REMAINS) };
  updateItem(root, project.slug, item.id, { workNote: note, reviewedRisk }, now);
  retryItem(root, project.slug, item.id, now);
  return reply(`An agent goes back to "${item.title}" on ${nameOf(project)} next, to make it safe to deploy.`);
}

/**
 * Hobkin sends no more agents to a change its review still finds risky, after its rounds or after one that left it as it was, and leaves it to the
 * user: one Action Item for the change, with what remains. Asked again, it is the one still open. The change stays where it is.
 */
export async function riskStays(root, reference, id, { head, rounds, why, findings } = {}, now = Date.now()) {
  const project = findProject(root, reference);
  const item = await currentRiskItem(root, project, id, head);
  const named = `"${item.title}" on ${nameOf(project)}`;
  const key = `risk:${project.slug}:${item.id}`;
  const previous = openDecisions(root).find(card => card.key === key);
  if (previous && (previous.answerTo?.risk?.head ?? item.reviewedRisk?.head) !== head) {
    retireDecision(root, previous.id, `Superseded by the review of ${head}.`, now);
  }
  if (latestAnswer(root, key)?.answerTo?.risk?.head === head) return reply(`The risk offer for ${named} at this revision was already answered.`);
  const after = why === 'unchanged' ? 'its agent went back to it and left it as it was.' : `after ${rounds} round${rounds === 1 ? '' : 's'} of fixes.`;
  const remains = String(findings ?? '').trim();
  const reason = remains.slice(0, LONGEST_REMAINS);
  if (head && (item.reviewedRisk?.head !== head || item.reviewedRisk.reason !== reason)) {
    updateItem(root, project.slug, id, { reviewedRisk: { head, reason } }, now);
  }
  const remainsShown = remains.length > LONGEST_REMAINS ? `${remains.slice(0, LONGEST_REMAINS - 1).trimEnd()}…` : remains;
  const detail = [
    `Hobkin's review still finds ${named} risky to deploy at ${String(head ?? '').slice(0, 7)}, ${after}`,
    remainsShown && `What remains: ${remainsShown}`,
  ].filter(Boolean).join(' ');

  const { id: action } = fileActionItem(root, {
    title: `Still risky to deploy: ${item.title}`,
    detail,
    why: 'Hobkin sends an agent back to a risky change at most twice, so the rest is yours: fix it, merge it anyway or say no to it from its review.',
    key,
    from: `Hobkin's review, ${nameOf(project)}`,
    answerTo: { kind: 'action', risk: { slug: project.slug, item: item.id, head } },
    workContext: workActionContext(project, item, readUnmerged(root).projects[project.slug]?.open),
  }, now);
  return reply(`${named} is still risky to deploy, so it waits in Action Items.`, { action });
}

const stateOf = (root, slug, id) => readItems(root, slug).find(item => item.id === id)?.state;

async function mergeOffered({ root, slug, rows, route, now }) {
  const merged = [];
  for (const { item, head } of rows) {
    // A branch earlier in the list can bring this one along.
    if (stateOf(root, slug, item) !== 'branch') continue;
    try {
      merged.push((await mergeItem(root, slug, item, { route, head, now })).message);
    } catch (error) {
      throw Error(merged.length ? `Merged ${merged.length} of ${rows.length}, then stopped, and the rest are as they were. ${error.message}` : error.message);
    }
  }
  return reply(merged.length === 1 ? merged[0] : `Merged all ${rows.length}. Nothing was pushed.`);
}

/**
 * Carries out the answer to an offer. `later` and `read` hold it for a day, because the same question twice is the worst call Hobkin can make. `no` declines.
 * A failed merge throws, so the decision stays open and says why. What has already gone from the list has nothing left to answer.
 */
export async function answerOffer(root, offered, value, now = Date.now()) {
  const { slug } = offered;
  const rows = offeredIn(offered).filter(({ item }) => stateOf(root, slug, item) === 'branch');
  if (!rows.length) return reply('That has already gone from the list, so nothing changed.', { unavailable: true });
  if (value === 'merge') return mergeOffered({ root, slug, rows, route: offered.also?.length ? 'batch' : 'offer', now });
  if (value === 'no') {
    const project = findProject(root, slug);
    for (const { item } of rows) sayNo(root, slug, item, now);
    // A no that stops partway throws and leaves the offer open, so answering it again still counts one override.
    overriddenOn(root, project, now);
    return reply('Said no. The branches stay, and Hobkin learns from this.');
  }

  const until = new Date(now + OFFER_HOLD_MS).toISOString();
  updateManyItems(root, slug, rows.map(({ item }) => ({ id: item, change: { offerHeldUntil: until } })), now);
  return reply('Held for a day.');
}

/** The user's switch for a pattern, and the only way back on after severe trouble. Its record stays as it is: trouble has already reset that. */
export function trustPattern(root, pattern, word) {
  if (!['on', 'off'].includes(word)) throw Error('Say trust <pattern> on or trust <pattern> off.');
  const [, reference, kind] = PATTERN.exec(pattern ?? '') ?? [];
  if (!doableKinds.includes(kind)) throw Error('A pattern is project/kind/area, as hobkin work offers prints it.');

  const { slug } = findProject(root, reference);
  const named = pattern.replace(reference, slug);
  setTrust(root, named, word === 'on');
  const said = {
    on: `Offers can come for ${named} again. After trouble that means from its next clean merge.`,
    off: `No offers for ${named} until hobkin work trust ${named} on.`,
  };
  return reply(said[word], { pattern: named });
}

/** Asks `git` and `gh` now instead of at the next survey. Past a fetch they only read the repositories: all this changes is Hobkin's own record of its items. */
/** The one project a sync names: one Hobkin works on, and not a goal, which has no branches. */
function projectToSurvey(root, reference) {
  const project = findProject(root, reference);
  if (isGoal(project)) throw Error(`${project.slug} is a goal, and a goal has no branches to survey.`);
  if (project.state !== 'chosen') throw Error(`${project.slug} is not a project Hobkin works on, so there is nothing to survey. hobkin work projects lists them.`);
  return project;
}

/** The survey and closing pass now, of every project, or with `reference` only of that one. */
export async function syncWork(root, reference) {
  const only = reference ? projectToSurvey(root, reference).slug : null;
  const { settled, filed, retired, closedIssues, pulse } = await surveyAndClose(root, only ? { only } : {});
  const merged = settled.filter(({ state }) => state === 'merged').length;
  const back = settled.length - merged;
  const found = [
    merged && `${merged} merged`,
    back && `${back} back to a local branch, because a PR was closed`,
    filed.length && `${filed.length} ${filed.length === 1 ? 'branch' : 'branches'} to get ready to merge`,
    retired.length && `${retired.length} dropped as ${retired.length === 1 ? 'a backup of another branch' : 'backups of other branches'}`,
    closedIssues.length && `${closedIssues.length} dropped because GitHub closed the source issue`,
    pulse.trouble.length && `${pulse.trouble.length} went wrong after landing`,
  ].filter(Boolean).join(', and ');
  return reply(`Checked ${only ?? 'every project'}. ${found || 'Nothing was merged or closed'}.`, { settled, filed, retired, closedIssues });
}

/** The user's word that a merge went wrong. It takes no proof: it closes the launch as `trouble` and files the fix, and `severe` is for data loss or an outage. */
export function callTrouble(root, reference, id, ...words) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  const severe = words[0] === 'severe';
  const why = words.slice(severe ? 1 : 0).join(' ').trim();
  const fix = userTrouble(root, project.slug, item, { severe, ...(why ? { why } : {}) });
  const next = fix ? `"${fix.title}" is at the front of the queue.` : 'A fix for it is already filed.';
  return reply(`Recorded trouble on "${item.title}". ${next} Nothing was rolled back.`, { fix: fix?.id ?? null });
}

export function dropWork(root, reference, id) {
  const project = findProject(root, reference);
  if (!id) {
    dropProject(root, project.slug);
    return reply(`Dropped ${nameOf(project)}. Agents there finish, nothing new starts, and its items, branches and PRs stay.`);
  }
  const item = findItem(root, project, id);
  assertNotRunning(root, project, item);
  updateItem(root, project.slug, item.id, { state: 'dropped' });
  return reply(`Dropped "${item.title}" from ${nameOf(project)}. It leaves the queue, and its branch and PR stay.`);
}

export function markDone(root, reference, id) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  assertNotRunning(root, project, item);
  updateItem(root, project.slug, item.id, { state: 'done', left: null, closedByUser: true });
  dropWorkFor(root, project.slug, item.id);
  return cardReply(project, item, 'marked it done', named => `${named} is done. It leaves the queue, and any branch or PR stays as it is.`);
}

export function markMax(root, reference, id) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  updateItem(root, project.slug, item.id, { max: true });
  return reply(`"${item.title}" on ${nameOf(project)} is now max: it goes ahead of critical work, one run at a time and six a day.`);
}

export function answerAllow(root, word) {
  if (word === 'no') {
    answerAllowance(root, false);
    return reply('Today\'s limit stays, and nothing asks again today.');
  }
  const { raisedTo } = answerAllowance(root, word ? Number(word) : true);
  return reply(`Today's limit is ${tokenLabel(raisedTo)} until midnight, and the hourly share rises with it.`);
}
