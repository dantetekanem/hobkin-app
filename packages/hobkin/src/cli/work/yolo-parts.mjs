import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileActionItem, latestAnswer, openDecisions, readAllDecisions } from '../decisions.mjs';
import { publishItem, whyWorkModeWaits } from './controls.mjs';
import { workActionContext } from './action-context.mjs';
import { isImprovementKey, PULL_KEY, READY_KEY } from './improvement-keys.mjs';
import { readUnmerged } from './unmerged.mjs';
import { nameOf } from './names.mjs';
import { chosenProjects, fileItem, landing, ownerView, prFile, readItems, readMode, runnableStates, updateItem } from './store.mjs';
import { readYolo, yoloOnProject } from './yolo.mjs';

/**
 * The parts of a project's readiness for YOLO mode, and what becomes of each one a readiness run found not in place. Its change goes on a branch
 * of its own, which Hobkin offers as a PR, and a step only the user can take, such as a secret or an account, becomes one action item. A part is
 * never kept as a verdict alone. Each part is done, in a PR, waiting on the user, in progress, or still to do. Tests, the way back and the models
 * are what YOLO mode needs (`yolo.mjs`). The others are improvements, worked on and shown, and they hold nothing back.
 */

export { READY_KEY };
// What a regression has to show up in: exceptions that reach an alert, slow queries and N+1s, request and job timings against a baseline,
// logs that can be searched, and alerts that reach the user. A project with no use for one says why.
export const MONITORING = ['errors', 'slowQueries', 'performance', 'logs', 'alerts'];
// What a readiness run records. `models` is Hobkin's to work out, from the machines the state machines look recorded and its own runs of the specs.
export const RECORDED = ['tests', ...MONITORING, 'rollback', 'deploy'];
export const PARTS = [...RECORDED, 'models'];
// The bar: tests that pass on the default branch, a known way back, and no model there that breaks.
const NEEDED = ['tests', 'rollback', 'models'];
export const partWords = {
  tests: 'Tests',
  errors: 'Error tracking',
  slowQueries: 'Slow queries',
  performance: 'Performance metrics',
  logs: 'Searchable logs',
  alerts: 'Alerts',
  rollback: 'Rollback',
  deploy: 'Deploy',
  models: 'Models',
};
// The readiness work's own branch, waiting for the user's yes, as it is or as a PR.
export const WAITS_FOR_A_YES = ['branch', 'pr'];
const LANDED = ['merged', 'done'];
const CLOSED_UNLANDED = ['declined', 'dropped'];
const LONGEST_LINE = 400;
const LONGEST_STEP = 1000;

const isOneLine = text => typeof text === 'string' && text.trim().length > 0 && text.length <= LONGEST_LINE && !/[\r\n]/.test(text.trim());
const isStep = text => typeof text === 'string' && text.trim().length > 0 && text.length <= LONGEST_STEP;
const isBranch = name => typeof name === 'string' && /^hobkin\/[\w./-]+$/.test(name) && !name.includes('..') && !/[/.]$/.test(name) && !name.endsWith('.lock');
const sentence = text => (/[.!?]$/.test(text) ? text : `${text}.`);
const firstLine = text => String(text ?? '').trim().split('\n', 1)[0].trim();

function madeOn(name, { branch, how, proof }) {
  if (isBranch(branch) && isOneLine(how) && isOneLine(proof)) return { branch, how: how.trim(), proof: proof.trim() };
  throw Error(`${name}: branch is a hobkin/ branch you made its change on, from the default branch, with how it sets this up and proof, each in a line.`);
}

function stepOf(name, user) {
  const { title, step } = user ?? {};
  if (isOneLine(title) && isStep(step)) return { title: title.trim(), step: step.trim() };
  throw Error(`${name}: user is the one step only the user can take: a title in a line, and the step itself, such as where to put which variable or which command to run.`);
}

/**
 * One part as a readiness run sends it: in place on the default branch, not applicable with the reason, or not in place yet, with the branch its
 * change is on, the one step only the user can take, or both. What is only missing is refused, so a run never ends with a verdict alone.
 */
export function partOf(name, part) {
  const { ready, how, deploys, notApplicable, branch, user } = part ?? {};
  const mayNotApply = MONITORING.includes(name);
  const nothingDeploys = name === 'deploy' && deploys === false ? { deploys } : {};
  if (ready === true && isOneLine(how) && branch === undefined && user === undefined) return { ready, how: how.trim(), ...nothingDeploys };
  if (mayNotApply && isOneLine(notApplicable)) return { notApplicable: notApplicable.trim() };
  if (branch !== undefined || user !== undefined) {
    return { ...(branch === undefined ? {} : madeOn(name, part)), ...(user === undefined ? {} : { user: stepOf(name, user) }), ...nothingDeploys };
  }
  throw Error(`${name} needs ready: true with how it works in a line${mayNotApply ? ', notApplicable with the reason' : ''}, branch for the change you made on a branch `
    + 'of its own, or user for the one step only the user can take. A part is never recorded as only missing: make its change, or ask for that step.');
}

/** Several parts named in a sentence. */
export const wordsOf = names => {
  const said = names.map(name => partWords[name].toLowerCase());
  return said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : said[0];
};
const titleOf = names => `YOLO readiness: ${wordsOf(names)}`;

const description = (project, names, parts) => [
  `# ${titleOf(names)}`,
  '',
  `What this branch sets up on ${nameOf(project)}, so YOLO mode can merge small changes there and a regression shows when one does:`,
  '',
  ...names.map(name => `- ${partWords[name]}: ${parts[name].how}`),
  '',
  `Proof: ${names.map(name => parts[name].proof).join(' ')}`,
  '',
  'Hobkin\'s YOLO readiness work made this branch. It merges on your yes, or by itself once its rating meets your rules and Hobkin\'s own checks pass. Nothing on it deploys by itself.',
  '',
].join('\n');

/**
 * A branch a readiness run set parts up on becomes finished work of its own, with a description written from those parts. It is a feature, so it
 * shows as one, and lands on the user's yes or by its rating (`isReadinessWork`). Parts on the readiness work's own branch are that work's.
 */
function fileBranch(root, project, { branch, names, parts, own, now }) {
  if (branch === own.branch) return own.id;
  const title = titleOf(names);
  const brief = names.map(name => `${partWords[name]}: ${parts[name].how}`).join(' ');
  const filed = fileItem(root, project.slug, { key: `${PULL_KEY}${branch}`, kind: 'feature', title, brief, impact: 'high', effort: 'small' }, now);
  if (!['open', 'branch'].includes(filed.state)) return filed.id;

  const proof = names.map(name => parts[name].proof).join(' ');
  updateItem(root, project.slug, filed.id, { state: 'branch', branch, title, brief, summary: brief, proof }, now);
  const file = prFile(root, project.slug, filed.id);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, description(project, names, parts), { mode: 0o600 });
  return filed.id;
}

const stepKey = (slug, title) => `yolo:${slug}:${createHash('sha256').update(title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).digest('hex').slice(0, 16)}`;

/** One action item for each step only the user can take, however many parts wait on it. The same step asked again is the one still open. */
function fileStep(root, project, { user, names, parts, items, now }) {
  const key = stepKey(project.slug, user.title);
  const why = `For YOLO mode on ${nameOf(project)}: ${wordsOf(names)}. Hobkin carries on with the rest.`;
  const from = `YOLO readiness, ${nameOf(project)}`;
  // A shared step has a linked change only when every part names that same branch.
  const branches = new Set(names.map(name => parts[name].branch));
  const [branch] = branches;
  const item = branches.size === 1 && branch ? readItems(root, project.slug).find(({ id }) => id === items.get(branch)) ?? { branch } : {};
  const workContext = workActionContext(project, item, readUnmerged(root).projects[project.slug]?.open);
  const { id } = fileActionItem(root, { title: user.title, detail: user.step, why, key, from, answerTo: { kind: 'action', yolo: project.slug }, workContext }, now);
  return { key, action: id };
}

/**
 * Files what a readiness run found: finished work for each branch and an action item for each step. `parts` holds the ones it sent, one or
 * several of them. It answers those as Hobkin keeps them.
 */
export function fileParts(root, project, parts, own, now = Date.now()) {
  const sent = RECORDED.filter(name => parts[name]);
  const byBranch = Map.groupBy(sent.filter(name => parts[name].branch), name => parts[name].branch);
  const byStep = Map.groupBy(sent.filter(name => parts[name].user), name => parts[name].user.title);
  const items = new Map([...byBranch].map(([branch, names]) => [branch, fileBranch(root, project, { branch, names, parts, own, now })]));
  const steps = new Map([...byStep].map(([title, names]) => [title, fileStep(root, project, { user: parts[names[0]].user, names, parts, items, now })]));
  return Object.fromEntries(sent.map(name => {
    const part = parts[name];
    const item = part.branch ? { item: items.get(part.branch) } : {};
    const user = part.user ? { user: { ...part.user, ...steps.get(part.user.title) } } : {};
    return [name, { ...part, ...item, ...user }];
  }));
}

/** Where the change of a part stands, by the item that holds it: landed, waiting for the user's yes as a branch or a PR, refused, or being worked on. */
function changeOn(item) {
  if (LANDED.includes(item.state)) return { state: 'done' };
  if (CLOSED_UNLANDED.includes(item.state)) return { state: 'todo', said: 'You said no to its branch.' };
  const pr = item.state === 'pr' && item.pr ? { pr: item.pr } : {};
  const problem = item.state === 'branch' && item.prError ? { problem: item.prError } : {};
  return { state: WAITS_FOR_A_YES.includes(item.state) ? 'pr' : 'doing', branch: item.branch, item: item.id, ...pr, ...problem };
}

/** Where a step only the user can take stands: open, done and waiting for the next check to confirm, or not something they will do. */
function stepOn(root, user, open, answersByKey) {
  if (!user?.action) return null;
  if (open.has(user.action)) return { state: 'user' };
  const answer = answersByKey ? answersByKey.get(user.key) : latestAnswer(root, user.key);
  if (answer?.answer === 'drop') return { state: 'todo', said: 'You are not taking its step.' };
  return { state: 'doing', said: `You took its step, "${user.title}", and the next check confirms it.` };
}

/**
 * One recorded part, in place or not. One recorded as in place while the readiness work's own branch waits for the user's yes may be on that
 * branch, as readiness used to record it, so it counts once that branch lands. A record from before this has parts that are only missing, and
 * those are still to do.
 */
function recordedPart(root, part, { itemsById, own, open, answersByKey }) {
  if (part.notApplicable) return { state: 'done', line: part.notApplicable, notApplicable: true };
  if (part.ready === false) return { state: 'todo', line: part.missing };
  const holder = part.item ? itemsById.get(part.item) : part.ready && WAITS_FOR_A_YES.includes(own?.state) && own;
  const change = holder ? changeOn(holder) : null;
  const asked = stepOn(root, part.user, open, answersByKey);
  const { said, state, ...where } = change ?? {};
  const action = asked ? { action: part.user.action } : {};

  if (asked?.state === 'user') return { state: 'user', line: part.user.title, ...where, ...action };
  if (change && state !== 'done') return { state, line: said ?? part.how, ...where, ...action };
  if (asked) return { state: asked.state, line: asked.said, ...action };
  return { state: 'done', line: part.how, ...(part.deploys === false ? { deploys: false } : {}) };
}

/**
 * Every part of a project's readiness, from its last record, its readiness work, and the models part Hobkin works out, each with whether it is
 * part of the bar and whether it holds YOLO mode back now. Before any record, a part is in progress while the readiness work is under way.
 * One a readiness run recorded says `recorded`, so a reader tells what a run found from what nobody has looked at yet.
 */
export function partsOf(root, { record, items, own, models }) {
  const asks = RECORDED.some(name => record?.parts?.[name]?.user);
  const open = new Set(asks ? openDecisions(root).map(({ id }) => id) : []);
  let answersByKey = null;
  if (asks) {
    const neededKeys = new Set();
    for (const name of RECORDED) {
      const part = record?.parts?.[name];
      if (!part || part.notApplicable || part.ready === false) continue;
      if (part.user?.action && !open.has(part.user.action)) neededKeys.add(part.user.key);
    }
    if (neededKeys.size > 0) {
      answersByKey = new Map();
      for (const decision of readAllDecisions(root)) {
        if (!decision.answeredAt || !neededKeys.has(decision.key)) continue;
        const prev = answersByKey.get(decision.key);
        if (!prev || decision.answeredAt.localeCompare(prev.answeredAt) >= 0) answersByKey.set(decision.key, decision);
      }
    }
  }
  const itemsById = new Map();
  for (const item of items) {
    if (!itemsById.has(item.id)) itemsById.set(item.id, item);
  }
  const underWay = runnableStates.includes(own?.state);
  const before = underWay ? { state: 'doing', line: 'Its readiness run sets this up.' } : { state: 'todo', line: 'Not checked yet.' };
  const recorded = name => {
    const part = record?.parts?.[name];
    return part ? { ...recordedPart(root, part, { itemsById, own, open, answersByKey }), recorded: true } : before;
  };
  return Object.fromEntries(PARTS.map(name => {
    const { blocks, ...part } = name === 'models' ? models : recorded(name);
    const needed = NEEDED.includes(name);
    return [name, { ...part, needed, blocks: blocks ?? (needed && part.state !== 'done') }];
  }));
}

/** A part in a few words, as a readiness run hears it back. */
export function partSaid({ state, line, pr, problem, action }) {
  if (state === 'pr') return pr ? `PR open at ${pr}` : problem ? `its PR did not open: ${problem}` : 'its PR opens next';
  if (state === 'user') return `waits on the user, action item ${action}`;
  return { done: 'done', doing: 'in progress' }[state] ?? `to do: ${line}`;
}

/** A part that holds YOLO mode back, in the line its project's needs say. */
export function needOf({ state, line, pr }) {
  if (state === 'pr') return pr ? 'its PR waits for your merge.' : 'its branch waits to merge.';
  if (state === 'user') return `waits on you: ${sentence(line)}`;
  return state === 'doing' ? 'in progress.' : sentence(line);
}

/** The projects whose branches Hobkin offers as PRs now: the user's setting asks for them, YOLO mode is on there, and Work mode runs. */
function projectsOffering(root, mode, now) {
  if (whyWorkModeWaits(mode, now)) return [];
  return chosenProjects(root).filter(project => project.paused !== true && landing(project) !== 'off' && yoloOnProject(root, project.slug, mode));
}

// A branch that waits for the user's yes and was not offered as a PR at this branch yet. With YOLO mode off, readiness's own branches alone.
const toOffer = ({ key = '', state, branch, prTried }, improving) => (improving ? isImprovementKey(key) : key === READY_KEY || key.startsWith(PULL_KEY))
  && state === 'branch' && Boolean(branch) && prTried !== branch;

/**
 * Offers branches of Hobkin's own improvement work as PRs by itself, where the project's PR setting asks for PRs. While YOLO mode is on for a
 * project, that work lands there by its rating and Hobkin's own checks, so it stays a local branch, and `waits` names the ones that were rated
 * and are left to the user, as `<project>:<item>` (`leftToTheUser` in `improve.mjs`): those are offered (106-self-improvement). With YOLO mode
 * off nothing lands by itself, so each branch readiness made is offered at once, as the user asked that readiness open every PR it needs.
 *
 * It pushes the branch and opens its PR the way the user's own Open PR does (`publishItem`), once for each branch, and a PR that will not open
 * keeps its branch for the user's yes, saying why. Nothing merges. A branch whose run is still going waits. The readiness run's own try, from
 * wherever that run is, is not the last: the owner's survey tries once more, so a push that run's place could not make still gets its chance.
 * Nothing is pushed or opened while Work mode is off or paused, nor on a project that is paused or that YOLO mode is off on. Opening one takes a
 * while, so all of that is read again before each.
 */
export async function openReadinessPulls(root, { slug = null, gh, lastTry = true, waits = null, now = Date.now() } = {}) {
  const offered = () => {
    const mode = readMode(root);
    const improving = readYolo(root, mode).on;
    const { running } = ownerView(root);
    const runs = (project, { id }) => running.some(run => run.slug === project && run.item === id);
    const left = (project, { id }) => !improving || waits?.has(`${project}:${id}`);
    return projectsOffering(root, mode, now).filter(project => !slug || project.slug === slug).flatMap(project => readItems(root, project.slug)
      .filter(item => toOffer(item, improving) && left(project.slug, item) && !runs(project.slug, item))
      .map(({ id, branch }) => ({ slug: project.slug, id, branch })));
  };

  const opened = [];
  for (const { slug: its, id, branch } of offered()) {
    if (!offered().some(still => still.slug === its && still.id === id && still.branch === branch)) continue;
    try {
      await publishItem(root, its, id, { ...(gh ? { gh } : {}), now });
      updateItem(root, its, id, { prTried: branch, prError: null }, now);
      opened.push({ slug: its, id });
    } catch (error) {
      updateItem(root, its, id, { ...(lastTry ? { prTried: branch } : {}), prError: firstLine(error.message) }, now);
    }
  }
  return opened;
}
