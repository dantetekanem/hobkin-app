import { join } from 'node:path';
import { atomicJson } from '../config.mjs';
import { copyJson } from '../file-version.mjs';
import { readBar, withBar } from './bar.mjs';
import { triggerRow } from './controls.mjs';
import { RAISE_KEY, READY_KEY, SAFETY_KEY } from './improvement-keys.mjs';
import { readMachines } from './machines.mjs';
import { nameOf } from './names.mjs';
import { offlineProof } from './offline-readiness.mjs';
import { oneRead, readOnce } from './one-read.mjs';
import { machinesLookDue } from './plan.mjs';
import { mainFacts, readRuns, specName } from './proofs.mjs';
import { chosenProjects, fileItem, isGoal, ownerView, paths, pickNow, putBackInQueue, readItems, readJson, readKeptJson, readMode, runnableStates, skipInQueue, updateItem, workName, writeMode } from './store.mjs';
import { BRANCH_PREFIX } from './tree.mjs';
import { readUnmerged } from './unmerged.mjs';
import { everyProjectPatch, HIGHEST_RATE, isRate, LOWEST_RATE, overridesOf, projectRulesOf, rulesOf, USUAL_RATE } from './yolo-rules.mjs';
import { fileParts, needOf, PARTS, partOf, partsOf, partWords, RECORDED, WAITS_FOR_A_YES, wordsOf } from './yolo-parts.mjs';

/**
 * YOLO mode: the user's switch for letting small, well-reviewed changes merge and deploy by themselves, and the lowest general rate they accept.
 * It is off until they turn it on in the window, and turning it on merges nothing. Its first job on each project is to get that project ready:
 * readiness work, filed as a feature, sets up what is missing on branches of its own and asks the user for what only they can give, and the user
 * can run it on one project before turning YOLO mode on. A project may have changes merge by themselves once its tests pass on the default
 * branch, its way back is known and no model there breaks. Hobkin checks the tests, the way back and the models there itself (`bar.mjs`), so no
 * project waits on a run's word for what Hobkin can see. This file holds the switch and that bar. The parts are `yolo-parts.mjs`'s, and what
 * merges is the pass's (`yolo-pass.mjs`).
 */

export { HIGHEST_RATE, LOWEST_RATE };
const modelOnMain = {
  broken: ({ spec, why }) => `${specName(spec)} breaks on the default branch${why ? `: ${why}` : ''}`,
  unproven: ({ spec, why }) => `${specName(spec)} did not hold on the default branch${why ? `: ${why}` : ''}`,
  unchecked: ({ spec }) => `${specName(spec)} has not been checked on the default branch yet`,
};
// The readiness work has landed: the user merged it, or its run had nothing to put on its own branch.
const LANDED = ['merged', 'done'];
// For how long readiness work that ended, or got nowhere, rests before it may start once more by itself.
const READINESS_RESTS_MS = 7 * 24 * 3600000;

// The user may run it before turning YOLO mode on, so it never says the switch is on.
const READY_BRIEF = 'With YOLO mode on, Hobkin merges small changes by itself, and deploys them where a deploy path is recorded, on a project whose '
  + 'tests pass on the default branch, whose way back is known and whose models there hold. Hobkin runs the project\'s own tests and checks its models '
  + 'itself where it can, and hobkin work yolo with the project says what it found, so leave what is marked as checked by Hobkin alone. Make the rest '
  + 'ready rather than report on it: tests that can cover a change, what a regression would show up in (error tracking that reaches an alert, slow '
  + 'query and N+1 detection, request and job timings with a baseline, logs that can be searched, alerts that reach the user, or the reason the '
  + 'project has no use for one and where a failure shows instead), a way back with a flag mechanism where one makes sense, and a deploy path Hobkin '
  + 'can run and undo. Take one part at a time: set it up on a branch of its own or ask the user for the step only they can take, and record it, as '
  + 'the YOLO readiness section of your directions says, before you start the next.';

const goalMerges = 'A goal has nothing to merge, so YOLO mode does nothing there.';

/** The switch as it stands. A home that never set it has it off. */
export function readYolo(root, mode = readMode(root)) {
  const { on, rate } = mode.yolo ?? {};
  return { on: on === true, rate: isRate(rate) ? rate : USUAL_RATE };
}

const readinessFile = (root, slug) => join(paths(root, slug).directory, 'yolo.json');
const readinessItem = (root, slug) => readItems(root, slug).find(({ key }) => key === READY_KEY) ?? null;

/**
 * Whether an item is work Hobkin filed to make its project better (106-self-improvement): the readiness item itself, the finished work its
 * readiness record filed for a branch a readiness run set parts up on, an area of its safety net, or a raise of what its reviews keep finding
 * low. Only that record names the first kind, and only the readiness run writes it. The others go by their key, which only Hobkin files: the
 * `item` command refuses it from a run. YOLO mode weighs this work by its rating like any change, and a project that is not ready yet does not
 * hold it (`yolo-pass.mjs`): it is what makes the project ready, and held behind the bar it builds it could never land by itself.
 */
export function isImprovementWork(root, slug, item) {
  if (!item) return false;
  if ([RAISE_KEY, SAFETY_KEY].some(own => item.key?.startsWith(own))) return true;
  if (readinessItem(root, slug)?.id === item.id) return true;
  const record = readKeptJson(readinessFile(root, slug), null);
  return Object.values(record?.parts ?? {}).some(part => part?.item === item.id);
}

// Each project's own switch, as the window set it, or null in a home where no switch was set yet.
const projectSwitches = ({ yoloProjects }) => (yoloProjects && typeof yoloProjects === 'object' && !Array.isArray(yoloProjects) ? yoloProjects : null);

/**
 * Whether YOLO mode works on this project, by the project's own switch, which only the window sets. The main switch still decides first, and
 * this says nothing about it. A home where no project's switch was set yet keeps what it had: with YOLO mode off, every project, and with it
 * on, each project it took on, which is each one its readiness work was filed on. Once any switch is set, or the owner's pass has run
 * (`settleSwitches`), they are all written down, so a project chosen after that starts off, and only the user turns it on.
 */
export function yoloOnProject(root, slug, mode = readMode(root)) {
  const set = projectSwitches(mode);
  if (set) return set[slug] === true;
  return mode.yolo?.on === true ? Boolean(readinessItem(root, slug)) : true;
}

// Every chosen project's switch as it stands now, so writing one, or flipping the main switch, changes no other project.
const settledSwitches = (root, mode) => projectSwitches(mode)
  ?? Object.fromEntries(chosenProjects(root).map(({ slug }) => [slug, yoloOnProject(root, slug, mode)]));

/**
 * Writes every chosen project's switch down as it stands, once, in a home with none written yet. The owner's pass does it, so from the first
 * pass of a Hobkin that has the switches, which is when the window can show them, a project taken on Work later starts off.
 */
export function settleSwitches(root) {
  const mode = readMode(root);
  if (projectSwitches(mode)) return;
  writeMode(root, { yoloProjects: settledSwitches(root, mode) });
}

function fileReadiness(root, project, now) {
  const readiness = {
    key: READY_KEY,
    kind: 'feature',
    title: `Get ${nameOf(project)} ready for YOLO mode`,
    brief: READY_BRIEF,
    impact: 'high',
    effort: 'medium',
  };
  return fileItem(root, project.slug, readiness, now);
}

// Whether Hobkin holds an item no run has finished, since its runs made no progress. One that asked the user a question, or waits on a file, is held for that.
function madeNoProgress({ state, workCheckpoint }) {
  const { held = false, blockedOn = null, record } = workCheckpoint ?? {};
  return ['open', 'stuck'].includes(state) && held && !blockedOn && record !== 'waiting';
}

// Work starts afresh with its tries back and nothing of what held it.
const AFRESH = { state: 'open', attempts: 0, lastError: null, workCheckpoint: null, brief: READY_BRIEF };

/**
 * Readiness work whose directions changed since it was filed gets the new ones. Work held for making no progress on the old ones also starts
 * afresh, with its place in the queue, and so once for each change of the directions and never twice for the same words.
 */
function refreshReadiness(root, slug, item, now) {
  if (item.brief === READY_BRIEF || !['open', 'stuck'].includes(item.state)) return;
  const held = madeNoProgress(item);
  updateItem(root, slug, item.id, held ? AFRESH : { brief: READY_BRIEF }, now);
  if (held) putBackInQueue(root, `item:${slug}:${item.id}`);
}

/** Each chosen project YOLO mode is on for gets its readiness work once, as a feature in the queue. It answers what it filed. */
export function prepareProjects(root, now = Date.now()) {
  const mode = readMode(root);
  return chosenProjects(root).flatMap(project => {
    if (isGoal(project) || !yoloOnProject(root, project.slug, mode)) return [];
    const known = readinessItem(root, project.slug);
    if (known) {
      refreshReadiness(root, project.slug, known, now);
      return [];
    }
    const { id, title } = fileReadiness(root, project, now);
    return [{ slug: project.slug, id, title }];
  });
}

/** The projects YOLO mode works on now: chosen, with the main switch and their own on, not paused, and with something to merge. */
export function yoloProjects(root, mode = readMode(root)) {
  if (!readYolo(root, mode).on) return [];
  return chosenProjects(root).filter(project => !isGoal(project) && project.paused !== true && yoloOnProject(root, project.slug, mode));
}

// Each fresh check gets a branch of its own from the default branch, since the branch of a check that landed stays behind.
function freshBranch(item, now) {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14);
  return `${BRANCH_PREFIX}${workName(item)}-${stamp}`;
}

// A check of work that landed or closed starts afresh, on a branch of its own.
const freshCheck = (item, now) => ({ ...AFRESH, branch: freshBranch(item, now), pr: null });

/**
 * A project's readiness work when it ended a week ago or more, or got nowhere since, so it may start once more by itself, or null. The user's no to it
 * stands, and so does their setting it aside.
 */
export function readinessAtRest(root, slug, now = Date.now()) {
  const item = readinessItem(root, slug);
  const ended = item && (LANDED.includes(item.state) || madeNoProgress(item));
  return ended && now - Date.parse(item.updatedAt ?? item.at) >= READINESS_RESTS_MS ? item : null;
}

/** Starts that work once more, in its place in the queue. */
export function startReadinessAgain(root, slug, item, now = Date.now()) {
  updateItem(root, slug, item.id, LANDED.includes(item.state) ? freshCheck(item, now) : AFRESH, now);
  putBackInQueue(root, `item:${slug}:${item.id}`);
}

/**
 * Runs one chosen project's readiness now, whether YOLO mode is on or off, so a project can be got ready before the switch is turned on. It files
 * the readiness work when there is none, and opens work that landed or closed again for a fresh check. It starts the way Start now starts a queue
 * row, so work mode's own limits and stops still hold it. Work that waits for the user's yes is theirs to answer first. Nothing merges or deploys.
 * A state machines look that is due goes first, since readiness counts the project's models only after a look with the TLA+ tools.
 */
export function runReadiness(root, slug, now = Date.now()) {
  const project = chosenProjects(root).find(chosen => chosen.slug === slug);
  if (!project) throw Error(`${slug} is not a project work mode works on.`);
  if (isGoal(project)) throw Error(goalMerges);
  if (!yoloOnProject(root, slug)) throw Error(`YOLO mode is off on ${nameOf(project)}, so its readiness is not run. Turn it on there first.`);
  const known = readinessItem(root, slug);
  if (WAITS_FOR_A_YES.includes(known?.state)) throw Error(`The readiness work on ${nameOf(project)} waits for your yes on its branch. Merge it or say no to it first.`);

  const item = known ?? fileReadiness(root, project, now);
  if (!runnableStates.includes(item.state)) updateItem(root, slug, item.id, freshCheck(item, now), now);

  const started = triggerRow(root, `item:${slug}:${item.id}`, undefined, { now: true });
  if (!machinesLookDue(root, project, now)) return started;
  pickNow(root, `machines:${slug}`);
  return { ...started, message: `${started.message} Its state machines look goes first.` };
}

const plainYolo = ({ yolo }) => (yolo && typeof yolo === 'object' && !Array.isArray(yolo) ? yolo : {});

/**
 * The user's word on YOLO mode, from the window alone: no `hobkin work` command calls this. Turning it on files each project's readiness work and
 * merges nothing. A value left out keeps what it was. `rules` is a change to the settings of all projects (`setYoloRules`), checked with the rest.
 */
export function setYolo(root, { on, rate, rules } = {}, now = Date.now()) {
  const mode = readMode(root);
  const before = readYolo(root);
  const next = { on: on ?? before.on, rate: rate ?? before.rate };
  if (typeof next.on !== 'boolean') throw Error('YOLO mode is on or off.');
  if (!isRate(next.rate)) throw Error(`The lowest general rate YOLO mode accepts is a number from ${LOWEST_RATE} to ${HIGHEST_RATE}, with one decimal at most.`);
  // Every rule is checked before anything is written. The call's own `rate` wins over a lowest rate named in `rules`.
  const asked = rules ? everyProjectPatch(mode, rules) : {};
  const named = asked.rate !== undefined && rate === undefined ? { rate: asked.rate } : {};
  const written = asked.rules ? { rules: asked.rules } : {};
  const kept = { ...plainYolo(mode), ...next, ...written, ...named };
  // A home with no project switches yet reads them through the main switch, so flipping it writes each project's down first.
  const flipped = next.on !== before.on;
  writeMode(root, { yolo: kept, ...(asked.reviewPulls === undefined ? {} : { reviewPulls: asked.reviewPulls }), ...(flipped ? { yoloProjects: settledSwitches(root, mode) } : {}) });
  return { on: kept.on, rate: kept.rate, filed: kept.on ? prepareProjects(root, now) : [] };
}

/**
 * What the switch of one project sets aside in the queue, turned off, and puts back, turned on: its readiness work and what was filed to raise it,
 * while no run is on it. Each as its queue key.
 */
export function queuedToImprove(root, slug, { on }, mode = readMode(root)) {
  const rows = readItems(root, slug)
    .filter(({ key, state }) => (key === READY_KEY || key?.startsWith(RAISE_KEY)) && ['open', 'stuck'].includes(state))
    .map(({ id }) => `item:${slug}:${id}`);
  return on ? rows.filter(row => mode.queueSkipped.includes(row)) : rows;
}

/**
 * The user's word on YOLO mode for one project, from the window alone, as with the main switch. Every other project keeps its switch. Off, the
 * work that would make it ready or raise it and has not started is set aside in the queue, so YOLO mode improves nothing there, and on puts that
 * back, and files its readiness work while YOLO mode is on. Nothing running is stopped, and nothing merges.
 */
export function setYoloProject(root, slug, on, now = Date.now()) {
  if (typeof on !== 'boolean') throw Error('YOLO mode on a project is on or off.');
  const project = chosenProjects(root).find(chosen => chosen.slug === slug);
  if (!project) throw Error(`${slug} is not a project work mode works on.`);
  if (isGoal(project)) throw Error(goalMerges);
  writeMode(root, { yoloProjects: { ...settledSwitches(root, readMode(root)), [slug]: on } });

  for (const row of queuedToImprove(root, slug, { on })) (on ? putBackInQueue : skipInQueue)(root, row);
  const filed = on && readYolo(root).on ? prepareProjects(root, now).filter(each => each.slug === slug) : [];
  return { slug, on, filed };
}

// The parts still to be checked again since a regression: each one no run recorded after it, but for what Hobkin checks itself.
const uncheckedSince = (held, recorded, parts) => RECORDED.filter(name => parts[name].by !== 'hobkin' && !(recorded[name]?.at > held.at));

const eachPart = (parts, change) => Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, change(part)]));

/**
 * What a readiness run found and did, one or several parts at a time, and a part it does not send stays as it was, so a run that ends early
 * keeps what it finished. Hobkin keeps it only from the run of that project's readiness item, and the date is Hobkin's, on each part. Every part
 * sent is checked before anything is filed, then each branch becomes finished work of its own and each step for the user one action item. A hold
 * after a regression stays until every part was recorded again since.
 */
export function recordReadiness(root, slug, report, now = Date.now()) {
  const own = readinessItem(root, slug);
  if (own?.state !== 'doing') throw Error('Only the run of this project\'s readiness item records it.');
  const sent = RECORDED.filter(name => report?.[name] !== undefined);
  const unknown = Object.keys(report ?? {}).filter(name => !RECORDED.includes(name));
  if (unknown.length || !sent.length) throw Error(`Send one or more of these parts: ${RECORDED.join(', ')}.${unknown.length ? ` Not a part: ${unknown.join(', ')}.` : ''}`);
  const found = Object.fromEntries(sent.map(name => [name, partOf(name, report[name])]));
  const project = chosenProjects(root).find(chosen => chosen.slug === slug);
  const filed = fileParts(root, project, found, own, now);
  const at = new Date(now).toISOString();
  const before = readJson(readinessFile(root, slug), null);
  const parts = { ...eachPart(before?.parts ?? {}, part => ({ at: before.at, ...part })), ...eachPart(filed, part => ({ ...part, at })) };
  const stillHeld = before?.held && uncheckedSince(before.held, parts, readinessOf(root, slug).parts).length > 0;
  atomicJson(readinessFile(root, slug), { parts, at, ...(stillHeld ? { held: before.held } : {}) });
  return readinessOf(root, slug);
}

/**
 * A regression that showed after a change YOLO mode deployed stops changes merging by themselves on that project. The next readiness check
 * records every part again, which is what lifts it, so the user retries the readiness work once the regression is fixed.
 */
export function holdProject(root, slug, { item, title }, now = Date.now()) {
  const record = readJson(readinessFile(root, slug), null) ?? { parts: {}, at: null };
  atomicJson(readinessFile(root, slug), { ...record, held: { item, title, at: new Date(now).toISOString() } });
}

// Each TLA+ spec on the project's default branch as the last survey found it, with the files it models.
const mainSpecs = (root, slug) => readUnmerged(root).projects[slug]?.models?.specs ?? [];

/** What Hobkin's latest run of each TLA+ spec on the project's default branch says of it, as the last survey found them there. */
export const mainModels = (root, slug) => readOnce(`mainModels:${root}:${slug}`, () => {
  const specs = mainSpecs(root, slug);
  return specs.length ? mainFacts(readRuns(root), { slug, specs }) : [];
});

// The part of the bar each switch lets go of. The others are improvements and never hold anything back.
const BAR_RULES = { tests: 'testsPass', rollback: 'wayBackKnown', models: 'noModelBreaks' };

const machineCount = count => (count === 1 ? '1 machine has' : `${count} machines have`);

/**
 * Only a spec that breaks on the default branch holds YOLO mode back, and that is said first, whether or not anyone looked for the project's
 * state machines. The part is in progress until such a look ran with Java and TLC found and recorded what it found (`machines.mjs`), since a
 * look without them could check no model. Then it is done when each spec on the default branch holds there, and when the look found no machine
 * and no spec is there. A spec Hobkin has not checked there yet is in progress, since its own weekly check runs it, and one that did not hold
 * is to do. A machine with no model yet holds nothing back: a change to it is sent back for its model first (`yolo-pass.mjs`).
 */
function modelsPart(root, slug) {
  const facts = mainModels(root, slug);
  const said = state => facts.filter(fact => fact.state === state).map(fact => modelOnMain[state](fact));
  const [broken, unproven, unchecked] = ['broken', 'unproven', 'unchecked'].map(said);
  if (broken.length) return { state: 'todo', line: `${broken.join('; ')}.`, blocks: true };

  const looked = readMachines(root, slug);
  if (looked?.tlc !== true) return { state: 'doing', line: 'Its state machines have not been looked for with TLC yet.', blocks: false };
  if (!facts.length && !looked.machines.length) return { state: 'done', line: 'Its state machines look found none.', blocks: false };
  if (unproven.length) return { state: 'todo', line: `${unproven.join('; ')}.`, blocks: false };
  if (unchecked.length) return { state: 'doing', line: `${unchecked.join('; ')}.`, blocks: false };

  const modeled = new Set(mainSpecs(root, slug).flatMap(({ models = [] }) => models));
  const unmodeled = looked.machines.filter(({ files }) => !files.every(file => modeled.has(file))).length;
  const held = facts.length === 1 ? '1 model holds' : `${facts.length} models hold`;
  const holding = facts.length ? `${held} on the default branch: ${facts.map(({ spec }) => specName(spec)).join(', ')}.` : '';
  const waiting = unmodeled ? `${machineCount(unmodeled)} no model on the default branch yet, so a change to it gets its model first.` : '';
  return { state: 'done', line: [holding, waiting].filter(Boolean).join(' '), blocks: false };
}

// What lifts the hold after a regression: a new check of the project, and once one began, the parts it still has to look at.
function regressionNeed({ held, parts: recorded }, parts) {
  const still = uncheckedSince(held, recorded, parts);
  const begun = Object.values(recorded).some(({ at }) => at > held.at);
  const lifts = begun ? `These parts are still to be checked again since: ${wordsOf(still)}.` : 'Retry its readiness work once that is fixed.';
  return `A regression showed after "${held.title}" deployed. ${lifts}`;
}

/**
 * What holds YOLO mode back on a project: no check yet, a regression after a deploy, or a part of the bar not in place, each in a line. `known`
 * is what was ever found of it: a readiness run's record, or Hobkin's own check of the bar.
 */
function needsOf(known, parts, rules) {
  if (!known) return { needs: ['Its readiness has not been checked yet.'], holds: [] };
  if (known.held && rules.holdAfterRegression) return { needs: [regressionNeed(known, parts)], holds: ['holdAfterRegression'] };
  // A broken model does not hold the project while the user lets a change that makes it hold go (`holdOf` reads `brokenModels` for that).
  const lifted = name => name === 'models' && rules.brokenModelFixMayMerge;
  const holding = PARTS.filter(name => parts[name].blocks && rules[BAR_RULES[name]] !== false && !lifted(name));
  return { needs: holding.map(name => `${partWords[name]}: ${needOf(parts[name])}`), holds: holding.map(name => BAR_RULES[name]).filter(Boolean) };
}

/**
 * Whether a project may have changes merge by themselves, what holds it back when it may not, and every part as it stands. The bar is tests that
 * pass on the default branch, a known way back, and no model there that breaks. What Hobkin checked itself of it stands over what a run recorded,
 * both ways (`bar.mjs`), so a project whose tests pass is ready with no readiness run at all. Monitoring, the deploy path and models still to be looked at or
 * checked are improvements: shown and worked on, never holding it back. A change that lives on a branch still waiting for the user's yes is not
 * on the default branch yet, so it counts once that branch lands.
 */
export function readinessOf(root, slug) {
  return copyJson(oneRead(() => readReadinessCached(root, slug)));
}

// The later of two times, either of which may not have come.
const latest = (first, second) => [first, second].filter(Boolean).toSorted().at(-1) ?? null;

function readReadinessCached(root, slug) {
  return readOnce(`readiness:${root}:${slug}`, () => readReadiness(root, slug));
}

function readReadiness(root, slug) {
  const record = readKeptJson(readinessFile(root, slug), null);
  const items = readItems(root, slug);
  const own = items.find(({ key }) => key === READY_KEY) ?? null;
  const bar = readBar(root, slug);
  const parts = withBar(partsOf(root, { record, items, own, models: modelsPart(root, slug) }), bar);
  const rules = rulesOf(root, slug);
  const proof = offlineProof(root, slug);
  if (proof) {
    for (const name of ['tests', 'rollback', 'models']) {
      if (name === 'models') {
        const broken = mainModels(root, slug).filter(model => model.state === 'broken');
        if (broken.length) {
          parts.models = { state: 'todo', line: broken.map(modelOnMain.broken).join('; '), needed: true, blocks: true };
          continue;
        }
      }
      parts[name] = { state: 'done', line: proof[name], needed: true, blocks: false };
    }
  }
  const { needs, holds } = needsOf(record ?? proof ?? bar, parts, rules);
  // The specs that break on the default branch while the project may not merge on top of them, by name, for each change to answer.
  const broken = parts.models.blocks && rules.noModelBreaks ? mainModels(root, slug).filter(({ state }) => state === 'broken').map(({ spec }) => spec) : [];
  return { ready: needs.length === 0, needs, holds, brokenModels: broken, parts, at: proof?.at ?? latest(record?.at, bar?.tests?.at), item: own?.id ?? null };
}

/** Where a project's readiness work stands: none filed, queued, running, waiting for the user's yes, landed, or closed without landing. */
function workOf(item, running) {
  if (!item) return 'none';
  if (running.some(run => run.item === item.id)) return 'running';
  if (runnableStates.includes(item.state)) return 'queued';
  if (WAITS_FOR_A_YES.includes(item.state)) return 'waiting';
  return LANDED.includes(item.state) ? 'landed' : 'closed';
}

/** Single-project slice of `yoloView`, reusing preloaded mode, global rules and running runs when provided. */
export function yoloProjectView(root, project, { mode = readMode(root), runs = null, allRules = null } = {}) {
  const { ready, needs, parts, at, item: itemId } = readReadinessCached(root, project.slug);
  const activeRuns = runs ?? ownerView(root).running.filter(run => run.slug === project.slug);
  const item = itemId ? (readItems(root, project.slug).find(({ id }) => id === itemId) ?? null) : null;
  const work = workOf(item, activeRuns);
  const models = mainModels(root, project.slug);
  const each = PARTS.map(name => ({ name, label: partWords[name], ...parts[name] }));
  const on = yoloOnProject(root, project.slug, mode);
  const baseRules = allRules ?? rulesOf(root, null, mode);
  const ownRules = projectRulesOf(mode, project.slug);
  return {
    slug: project.slug,
    name: nameOf(project),
    on,
    rules: { ...baseRules, ...ownRules },
    overrides: Object.keys(ownRules),
    ready,
    needs,
    parts: each,
    work,
    item: item?.id ?? null,
    checkedAt: at,
    ...(models.length ? { models } : {}),
  };
}

/**
 * YOLO mode as the window and Home read it: the switch, the rate, how many projects are ready, what holds each of the others back, every part of
 * each project as it stands with its PR or action item, where each project's readiness work stands and its item, so the window can offer the yes
 * to its branch, when its readiness was last recorded, what Hobkin's runs say of its models on the default branch, and its own switch as `on`.
 */
export function yoloView(root) {
  return oneRead(() => readYoloView(root));
}

function readYoloView(root) {
  const { running } = ownerView(root);
  const runningBySlug = Map.groupBy(running, run => run.slug);
  const mode = readMode(root);
  const allRules = rulesOf(root, null, mode);
  const projects = chosenProjects(root)
    .filter(project => !isGoal(project))
    .map(project => yoloProjectView(root, project, { mode, runs: runningBySlug.get(project.slug) ?? [], allRules }));
  return { ...readYolo(root, mode), rules: allRules, lowest: LOWEST_RATE, highest: HIGHEST_RATE, ready: projects.filter(({ ready }) => ready).length, projects };
}

export { setYoloRules } from './yolo-rules.mjs';
