import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';
import { adoptBranch } from './adopt.mjs';
import { buildCommand, checksCommand, evidenceCommand, pulseCommand } from './build-commands.mjs';
import {
  addItem, addProject, answerAllow, askAgent, callTrouble, cancelRuns, declineItem, dropWork, markDone, markMax, mergeExplicit, newProject, openRunPull, pauseWork, publishItem, putBackRow, reply, requestReview, resumeWork, retryNow, setGrade, setLevel, setPriority, setPrMode, skipRow,
  skipWork, startMode, stopMode, syncWork, takeProject, triggerRow, trueOutcome, trustPattern,
} from './controls.mjs';
import { deployNow, recordDeployed } from './deploys.mjs';
import { lookAheadEachMinute } from './forecast.mjs';
import { goalRows, openGoal } from './goals.mjs';
import { isHobkinsKey, isImprovementKey } from './improvement-keys.mjs';
import { offersView } from './land-offer.mjs';
import { assertLaunch, recordWatch } from './launches.mjs';
import { readMachines, recordMachines, toolsFound } from './machines.mjs';
import { findItem, findProject, nameOf } from './names.mjs';
import { parseWorkProjectSetup, runWorkProjectSetup } from './project-setup.mjs';
import { parseWorkProjectDetail, runWorkProjectDetail } from './project-detail.mjs';
import { parseWorkProjectGoals, runWorkProjectGoals, PROJECT_GOAL_HELP } from './goal-command.mjs';
import { showChange } from './change-access.mjs';
import { requestGuideCommand, tryItPreview } from './guide-access.mjs';
import { finishedActionAccess } from './finished-actions-access.mjs';
import { runMetricsAccess } from './metrics-access.mjs';
import { NAMED_WORK_HELP, isNamedWork, runNamedWork, hostContext } from './named-commands.mjs';
import { ownerReadiness } from './offline-owner-view.mjs';
import { oneRead } from './one-read.mjs';
import { fileFirstPair, setShipFirst } from './pairs.mjs';
import { filePickUp } from './pick-up.mjs';
import { proofLaneView, proofPass } from './proof-lane.mjs';
import { finishesWork, holdingOf, MAX_RUNS_A_DAY, MAX_RUNS_AT_ONCE, planWork, rowWait } from './plan.mjs';
import { assertState, attentionView, closingItems, itemCounts, itemsView, landingList, projectsView, prView, queueView, readyItems, runningView, searchView, statusView, watchingView } from './reads.mjs';
import { reviewView } from './review.mjs';
import { readRunGuide, recordGuideRun } from './run-guide.mjs';
import { safetyCommand } from './safety.mjs';
import { verificationCommand, VERIFY_HELP } from './verification/commands.mjs';
import { readSignals, recordSignals, signalGaps } from './signals.mjs';
import {
  agentStates, chooseAutoPick, currentRequest, fileItem, folderSearched, isGoal, issueMode, landing, MAX_AGENTS, nextDiscoveryAt, nextLookAt, noteDiscovery, ownerView, paths, priorityOf, proposeProject,
  readDiscovery, readItems, readMode, readProject, readProjects, readState, setAgents, setDailyTokens, tokenLabel, updateItem, writeMode,
} from './store.mjs';
import { gitOrNothing, prepareTree } from './tree.mjs';
import { unmergedNow } from './unmerged.mjs';
import { readWatch } from './watcher.mjs';
import { recordAfterDeploy } from './yolo-pass.mjs';
import { writeYoloReports, yoloStatus } from './yolo-report.mjs';
import { openReadinessPulls, partSaid, partWords, RECORDED } from './yolo-parts.mjs';
import { mainModels, readinessOf, recordReadiness, yoloOnProject } from './yolo.mjs';

// One screen of every command, as the main agent and people read it; `help all` gives each one's flags, keys and confirmations.
const HELP = `Usage: hobkin work [command] [--home folder]. Reads print JSON.
  status (default), running, queue      mode, agents, plan and holds
  projects [--state state], items [project] [--state state]
  ready [explicit], pr <project> <item>  what can land, and why not; a local PR
  guide PROJECT [study], guide request PROJECT, try PROJECT ITEM
  change show|refresh-merge|merge|reply|... PROJECT ITEM  a finished change
  metrics --days 7|30|90, pulse [--project P] [--days N]  figures; build arms
  review [project item], search <text>  recent/requested review; find work
  attention, offers, watching, signals <project>  user steps, offers and signals
  yolo [project], proofs [land], verify help  YOLO mode; proof work; properties
  yolo propose|settings|readiness ...  switch, rules, readiness, by the user
Change, printing ok and message. Project: name, slug or path. Item: id start.
  start [folder] [--auto], stop, pause, resume [project]  agents finish if held
  trigger <project> [look|study|item]  run it next, inside limits (was run)
  cancel <project|run id|item> [--decline]  stop it; --decline: not approved
  sync [project]                       find what merged or closed; file rebases
  add project <path|name> [level] [--goal]  take it (was choose); --goal: no git
  add item <project> <title> [--brief text]  add work by hand
  skip, back <project> [look|study|item]  skip a proposal or row; put it back
  retry, ask <project> <item> [note]    tries reset; ask runs your note first
  done, decline, merge <project> <item> [commit]  close, say no, or merge
  publish <project> <item> [commit] [draft], run-pr <project> <item> <commit>
  deploy <project>, trust <pattern> <on|off>  deploy; switch pattern offers
  trouble <project> <item> [severe] [why]  a merge went wrong: files the fix
  drop <project> [item]                stop work on it; branches and PRs stay
  grade, max <project> <item> [P0..P3|auto]  its grade; max: ahead of critical
  level, priority <project> <value>    low..max: its worth; P0..P3: how often
  prs <project> <off|draft|published>  local PR, draft PR or published PR
  auto, reviews, ship [on|off]         auto-pick; reviews (unused); ship first
  agents <1-100>, tokens <number>      agents at once; the daily token limit
  build classic|pulse|split, checks again|once|hosted [--project P]
  safety off|on [--project P]  tests and models for a project not yet ready
  allow [number|no], reset             a yes for today; forget all, while off
Used by agents inside a run, with JSON on stdin:
  item, signals, watch, propose, progress, tree, machines, guide <project>
  yolo <project> [item], deployed <project> <commit>  readiness; live check
  evidence <project> [commit]          what is known of a commit's checks
Live Work, projects and goals, by exact key:
  discovery, issues, queue-row, start-now, workload, project, discover, goal
    hobkin work help all: each command's flags, keys and confirmations.
`;

// Every command with its flags, the exact keys of live Work, and what each change confirms.
const FULL_HELP = `Usage: hobkin work [command] [--home folder]. Reads print JSON.
  status (default), running, queue      mode, agents, plan and holds
  projects [--state state], items [project] [--state state]
  ready [explicit], pr <project> <item>  what can land, and why not; a local PR
  guide PROJECT [study], guide request PROJECT, try PROJECT ITEM
    Piped guide request study records a legacy study on project 'request'; no pipe requests project 'study'.
  change show PROJECT ITEM [--actions|--grades]  saved finished change, quality evidence
  change refresh-merge PROJECT ITEM FULL_HEAD [--preview]  exact protected handoff (does not merge)
  change merge|merge-pr|review-again|rebase|done|decline|close-without-merge P I SHA [--preview]
  change reply|ask-changes P I SHA --note TEXT [--preview]  native handoff; awaiting-user is not execution
    Preview records the offered version and expiry. Confirmation approves the exact native handoff only; reply/ask may fill an empty unsent draft. It never sends words or runs the action.
  metrics --days 7|30|90 [--project P --chart C --from D --to D]
  pulse [--project P] [--days N]       classic and pulse builds, compared
  review [project item], search <text>  recent/requested review; find work
  attention, offers, watching, signals <project>  user steps, offers and signals
  yolo [project], proofs [land]        YOLO mode; proof work, or land it now
  yolo propose on|off [--project SLUG]  preview/confirm a switch through the user
  yolo settings show|propose|inherit [--project SLUG]  inspect or propose settings
  yolo readiness show|run SLUG           view or request readiness (not deployment)
    hobkin open yolo --project SLUG --readiness  navigate without running
Change, printing ok and message. Project: name, slug or path. Item: id start.
  start [folder] [--auto], stop, pause, resume [project]  agents finish if held
  trigger <project> [look|study|item]  run it next, inside limits (was run)
  cancel <project|run id|item> [--decline]  stop it; --decline: not approved
  sync [project]                       find what merged or closed; file rebases
  add project <path|name> [level] [--goal]  take it (was choose); --goal: no git
  add item <project> <title> [--brief text]  add work by hand
  skip, back <project> [look|study|item]  skip a proposal or row; put it back
  retry, ask <project> <item> [note]    tries reset; ask runs your note first
  done, decline, merge <project> <item> [commit]  close, say no, or merge
  publish <project> <item> [commit] [draft], run-pr <project> <item> <commit>
  deploy <project>, trust <pattern> <on|off>  deploy; switch pattern offers
  trouble <project> <item> [severe] [why]  a merge went wrong: files the fix
  drop <project> [item]                stop work on it; branches and PRs stay
  grade, max <project> <item> [P0..P3|auto]  its grade; max: ahead of critical
  level, priority <project> <value>    low..max: its worth; P0..P3: how often
  prs <project> <off|draft|published>  local PR, draft PR or published PR
  auto, reviews, ship [on|off]         auto-pick; reviews (unused); ship first
  agents <1-100>, tokens <number>      agents at once; the daily token limit
  build classic|pulse|split, checks again|once|hosted [--project P]
  safety off|on [--project P]  tests and models for a project not yet ready
  allow [number|no], reset             a yes for today; forget all, while off
Used by agents inside a run, with JSON on stdin:
  item, signals, watch <project>       an item or finished branch; a look's find
  propose, progress, tree <project>    a project; a look's place; a test tree
  yolo <project> [item], deployed <project> <commit>  readiness; live check
  machines, guide <project> [study]    a look's state machines; a run guide
  evidence <project> [commit]          what is known of a commit's checks
  ${VERIFY_HELP.replaceAll('hobkin work ', '')}
${NAMED_WORK_HELP}
  project inspect PATH | project new PATH --kind code|goal [--wants-file -] [--yolo] [--confirm VERSION]
  discover FOLDER --list | setup FOLDER --pick PATH [--pick PATH ...] [--confirm VERSION]
  New/setup preview first; repeat exact request with confirmation version; native approval still required.
  project show PROJECT
${PROJECT_GOAL_HELP}`;
// What the tab and an agent asking need, and a long plan would otherwise fill the status.
const MAX_PLAN_SENT = 50;
// No main agent hears a command's reply, so a note or a review asked here waits in the queue whatever the mode.
const QUEUED = { toMainAgent: false };

/** A wrong command needs nothing but the help. */
class WrongCommand extends Error {}

function autoPickFrom(word) {
  if (!['on', 'off'].includes(word)) throw Error('Say auto on or auto off.');
  return word === 'on';
}

function reviewsFrom(word) {
  if (!['on', 'off'].includes(word)) throw Error('Say reviews on or reviews off.');
  return word === 'on';
}

const reviewsLine = on => `Legacy reviews setting: ${on ? 'on' : 'off'}. This setting does not start reviews. Request one explicitly, or use the YOLO and pull-request settings.`;

async function readText(input) {
  let text = '';
  for await (const chunk of input) text += chunk;
  return text;
}

const readJson = async input => JSON.parse(await readText(input));

/** With nothing piped this only reads. A terminal has no end to read to, so it is not read at all. */
async function signalsCommand(root, reference, input) {
  const project = findProject(root, reference);
  const report = input && !input.isTTY ? await readText(input) : '';
  if (!report.trim()) return readSignals(root, project.slug) ?? { signal: null, wants: null, checkedAt: null };

  const signals = recordSignals(root, project.slug, JSON.parse(report));
  const { signal, wants } = signals;
  return reply(`${nameOf(project)} is at signal ${signal} and wants ${wants}.`, { signal, wants, gaps: signalGaps(signals) });
}

/**
 * With no project this reads YOLO mode, and with one it reads that project's readiness. Piped JSON is what a readiness run found, or, with an
 * item, what the monitoring showed after that change was deployed. A readiness record opens each PR its branches need at once, and the run
 * hears every part back. Nothing here turns YOLO mode on or off or sets its rate: that is the user's alone, in the window.
 */
async function yoloCommand(root, [reference, change], input, home) {
  // With each project's waiting changes and why each still asks, and what merged by itself, as Work status carries it.
  if (!reference) return yoloStatus(root);
  const project = findProject(root, reference);
  const report = input && !input.isTTY ? await readText(input) : '';
  if (change) {
    if (!report.trim()) throw Error('Pipe what the monitoring showed after the deploy, as JSON.');
    const { regressed, line } = recordAfterDeploy(root, project, findItem(root, project, change), JSON.parse(report));
    writeYoloReports(root, { slug: project.slug });
    return reply(line, { regressed });
  }
  // `on` is the project's own switch, which only the user sets, in the window.
  const on = yoloOnProject(root, project.slug);
  if (!report.trim()) {
    const live = project.slug === 'hobkin-app' ? await ownerReadiness(home, project.slug) : null;
    return { ...(live ?? readinessOf(root, project.slug)), on };
  }

  recordReadiness(root, project.slug, JSON.parse(report));
  await openReadinessPulls(root, { slug: project.slug, lastTry: false });
  const { ready, needs, parts } = readinessOf(root, project.slug);
  const off = on ? '' : ' YOLO mode is off on it, so its changes wait for the user until they turn it on there.';
  const bar = `${ready ? 'YOLO mode can run on it.' : `YOLO mode waits on: ${needs.join(' ')}`}${off}`;
  const each = RECORDED.map(name => `${partWords[name]}: ${partSaid(parts[name])}`).join('; ');
  return reply(`Recorded the readiness of ${nameOf(project)}. ${bar} Each part: ${each}.`, { ready, needs, parts });
}

/**
 * What a state-machines look found, piped by the look: each machine with the files it lives in, an empty list when it found none. Hobkin
 * notes whether Java and TLC were found as the list comes in, since readiness counts only a look that could check a model.
 */
async function machinesCommand(root, reference, input) {
  const project = findProject(root, reference);
  const report = input && !input.isTTY ? await readText(input) : '';
  if (!report.trim()) return readMachines(root, project.slug) ?? { at: null, tlc: false, machines: [] };

  const { machines, tlc } = recordMachines(root, project.slug, JSON.parse(report), { tlc: await toolsFound(root) });
  const found = machines.length ? `${machines.length} state ${machines.length === 1 ? 'machine' : 'machines'}` : 'no state machine';
  const tools = tlc ? 'with Java and TLC found' : 'without Java and TLC, so readiness waits for a look that has them';
  return reply(`Recorded ${found} on ${nameOf(project)}, ${tools}.`, { machines: machines.length, tlc });
}

/** A run of a project's run guide, piped by the run that followed it (`run-guide.mjs`). With nothing piped this only reads the guide. */
async function guideCommand(root, [reference, caller], input) {
  const report = input && !input.isTTY ? await readText(input) : '';
  if (!report.trim()) return readRunGuide(root, reference);
  return recordGuideRun(root, reference, JSON.parse(report), caller);
}

async function watchCommand(root, reference, input) {
  const project = findProject(root, reference);
  const { recorded, trouble } = recordWatch(root, project.slug, await readJson(input));
  const said = trouble.length ? `${trouble.length} went wrong, and an urgent fix is filed for each.` : 'Nothing went wrong.';
  return reply(`Recorded ${recorded} on ${nameOf(project)}. ${said}`, { recorded, trouble });
}

// `finishes` marks work on a finished branch, which starts even with auto-pick off.
const planRow = (entry, free) => {
  const { key, kind, lane, slug, project, level, grade, item, title, why, estimate, skipped, picked } = entry;
  return {
    key, kind, lane, slug, project, level, grade,
    item: item?.id ?? null,
    title, why, estimate, skipped, picked,
    finishes: finishesWork(entry),
    waiting: rowWait(entry, free),
  };
};
const runningRow = ({ id, tokens = 0, cached = 0, note = null, estimate }) => ({ id, tokens, cached, estimate, note });

function watchSummary(root) {
  const watch = readWatch(root);
  if (!watch) return null;
  const { at, noted: { added = [], changed = [], removed = [], proposed = [] } = {} } = watch;
  return { at, added: added.length, changed: changed.length, removed: removed.length, proposed: proposed.length };
}

/**
 * Starting with a pile says so with the real count, and the first two are filed at once, so a start never floods agents. Without `--auto`, which goes
 * before or after the folder, nothing new starts by itself, and what to pick up first waits in Action Items.
 */
function startWithPile(root, args) {
  const folder = args.find(arg => arg !== '--auto');
  const started = startMode(root, folder, { autoPick: args.includes('--auto') });
  const pile = fileFirstPair(root);
  const pickUp = filePickUp(root) ? 'What to start first waits in Action Items.' : null;
  return { ...started, message: [started.message, pile, pickUp].filter(Boolean).join(' ') };
}

/**
 * Status for agents and for the Work tab. `open`, `prs`, `branches` and `left` count what each project has going. `outlook` is what only the owner knows.
 * Each project's counts, models and readiness read the same survey and proof runs, so the whole status reads each of them once.
 * For the window (spec 053): `workload` is the user's settings as they stand, `holding` the one thing that holds work mode and until when, and the
 * status's own `outlook` about how many more changes start today and when the next one does.
 */
export function workStatus(root, outlook = {}, { shared = null, plan: planner = planWork } = {}) {
  // A look this tick's director already made, while nothing it read has changed (`sharedLook` in director.mjs): its plan, at its moment.
  if (shared) return oneRead(() => statusOf(root, { ...outlook, now: shared.now }, () => shared.plan), shared.kept);
  return oneRead(() => statusOf(root, outlook, mode => planner(root, { mode, ...outlook })));
}

/** A project's goals for its status, when it has any (080-project-goals). */
function goalsOf(root, slug, items) {
  const goals = goalRows(root, slug, items);
  return goals.length ? { goals } : {};
}

function statusOf(root, outlook, planFor) {
  const mode = readMode(root);
  const plan = planFor(mode);
  const now = outlook.now ?? Date.now();
  const ahead = lookAheadEachMinute(root, plan, { now, running: outlook.running ?? [] });
  const { budget, entries, pause, subscription } = plan;
  const unmerged = unmergedNow(root);
  const projects = readProjects(root).map(project => {
    const items = readItems(root, project.slug);
    const state = readState(root, project.slug);
    const { lookError = null, folderNote = null } = state;
    // Its TLA+ models on the default branch and Hobkin's latest run of each, so a model that breaks there can show in Home's Problems.
    const models = mainModels(root, project.slug);
    return {
      ...project,
      priority: priorityOf(project),
      prMode: landing(project),
      issues: issueMode(project),
      ...itemCounts(items),
      ...(isGoal(project) ? { done: items.filter(item => item.state === 'done').length } : {}),
      ...goalsOf(root, project.slug, items),
      unmerged: unmerged.perProject[project.slug] ?? 0,
      nextLookAt: project.state === 'chosen' ? nextLookAt(root, project, state) : null,
      lookError,
      folderNote,
      signal: readSignals(root, project.slug)?.signal ?? null,
      ...(models.length ? { models } : {}),
    };
  });
  const { enabled, folder, autoPick } = mode;
  const visible = entries.filter(entry => !entry.skipped).slice(0, MAX_PLAN_SENT);
  const discovery = readDiscovery(root);
  const searched = discovery.folder === folder && discovery.status === 'finished';
  return {
    enabled,
    folder,
    autoPick,
    agents: plan.agents,
    agentsAllowed: mode.agents,
    maxRuns: {
      running: (outlook.running ?? []).filter(run => run.level === 'max').length,
      today: budget.maxRuns,
      atOnce: MAX_RUNS_AT_ONCE,
      perDay: MAX_RUNS_A_DAY,
    },
    dailyTokens: budget.limit,
    tokensToday: budget.used,
    tokensCached: budget.cached,
    hourShare: budget.hourShare,
    tokensThisHour: budget.hourUsed,
    pacing: pause?.kind === 'hour',
    paused: enabled && Boolean(pause),
    pause: enabled ? pause : null,
    pauseNotice: enabled && pause ? mode.pauseNotice ?? null : null,
    review: mode.review ?? null,
    harnessLines: mode.harnessLines ?? [],
    folderLines: mode.folderLines ?? [],
    shipFirst: plan.shipFirst,
    shipNotice: mode.ship?.notice ?? null,
    waitingOn: plan.waitingOn,
    nextStartAt: plan.nextStartAt,
    forecast: ahead.forecast,
    outlook: ahead.outlook,
    holding: holdingOf(plan, now),
    workload: plan.workload,
    allowanceRequest: enabled ? currentRequest(mode) : null,
    subscription,
    unmerged,
    running: (outlook.running ?? []).map(runningRow),
    queued: entries.filter(entry => !entry.skipped).length,
    plan: [...visible, ...entries.filter(entry => entry.skipped)].map(entry => planRow(entry, plan.free)),
    watch: watchSummary(root),
    discovery,
    nextDiscoveryAt: searched ? null : nextDiscoveryAt(mode),
    projects,
    ready: readyItems(root),
    yolo: yoloStatus(root, outlook.now),
    closing: closingItems(root),
    watching: watchingView(root),
  };
}

/** Forgets what work mode found, so the next start looks from nothing. Everything it held moves aside and nothing is deleted. Its folder, limits, directions and every branch stay. */
async function resetWork(root) {
  const mode = readMode(root);
  if (mode.enabled) throw Error('Turn work mode off first, so nothing is running in the trees this moves.');
  const { running } = ownerView(root);
  if (running.length) throw Error(`Agents are still running, so nothing was reset: ${running.map(({ title }) => title).join(', ')}.`);
  const projects = readProjects(root);
  const aside = join(root, 'runtime', `work-reset-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  mkdirSync(aside, { recursive: true, mode: 0o700 });
  for (const { slug, path } of projects) {
    const { directory } = paths(root, slug);
    // A tree's uncommitted work, a clone's branches, a local PR's description and the user's directions may exist nowhere else.
    if (existsSync(directory)) renameSync(directory, join(aside, slug));
    // Git goes on holding a moved tree's branch until it is told.
    if (path) await gitOrNothing(path, 'worktree', 'prune');
  }
  for (const name of ['projects.jsonl', 'discovery.jsonl', 'unmerged.json', 'watch.json']) {
    const file = join(root, 'work', name);
    if (existsSync(file)) renameSync(file, join(aside, name));
  }
  const checks = join(root, 'checks');
  // A check's name has a dot in it, and a project's slug cannot.
  for (const check of existsSync(checks) ? readdirSync(checks, { withFileTypes: true }) : []) {
    if (check.isDirectory() && check.name.startsWith('work.')) renameSync(join(checks, check.name), join(aside, check.name));
  }
  writeMode(root, { lastDiscoveryAt: null });
  return { forgot: projects.length, kept: aside };
}

/** For a look that turns out to need tests or a build, which never run in the user's own folder. */
async function treeFor(root, slug) {
  const project = readProject(root, slug);
  if (!project) throw Error(`Unknown project: ${slug}`);
  const { clone, lookTree } = paths(root, slug);
  await prepareTree({ repo: project.path ?? clone, tree: lookTree });
  return { tree: lookTree };
}

const GOAL_HAS_NO_BRANCHES = 'A goal has no branches or pull requests. Finish a step with the state done, a summary and what shows it.';

/** Work under one of Hobkin's own keys may land on a project that is not ready yet, so no agent can name its work that, however it writes the key. */
function refuseOwnKey(item) {
  if (isHobkinsKey(String(item?.key ?? '').trim().toLowerCase())) throw Error('Keys that start with yolo: or safety: are Hobkin\'s own, so give this work another key.');
}

/**
 * `hobkin work proofs` reads what the verified proof lane landed and what waits with why. `proofs land [project]` is the user's own order: it
 * lands now, work mode on or off, every proof change that passes Hobkin's own checks, as the last survey read them (`hobkin work sync` reads
 * again). Nothing an agent says lands anything here: only what the checks find does.
 */
async function proofsCommand(root, [word, reference], { gh, proofTools }) {
  if (!word) return proofLaneView(root);
  if (word !== 'land') throw new WrongCommand(HELP);
  const only = reference ? findProject(root, reference).slug : null;
  const { merged, waiting } = await proofPass(root, { explicit: true, only, ...(proofTools ?? {}), ...(gh ? { gh } : {}) });
  const count = list => `${list.length} verified proof ${list.length === 1 ? 'change' : 'changes'}`;
  const landed = merged.length ? `Landed ${count(merged)}: ${merged.map(({ title }) => `"${title}"`).join(', ')}. Nothing was pushed.` : 'No proof change passed every check, so nothing landed.';
  const waits = waiting.length ? ` ${waiting.length} still ${waiting.length === 1 ? 'waits' : 'wait'}: ${waiting.map(({ title, why }) => `"${title}" (${why})`).join('; ')}.` : '';
  return reply(`${landed}${waits}`, { merged, waiting });
}

/** These take no lock. They only append or rewrite `mode.json`, and the owner picks that up on its next tick. */
export async function runWorkCommand(requestedRoot, [action, ...args], input, { state, brief, gh, proofTools } = {}) {
  const words=[action,...args];
  const setup=parseWorkProjectSetup(words);
  if(setup) return runWorkProjectSetup(requestedRoot,setup,{input});
  const detail=parseWorkProjectDetail(words);
  if(detail) return runWorkProjectDetail(requestedRoot,detail);
  // `project` alone, or with a word it does not take, says how it is used instead of printing every command.
  if (action === 'project') throw Error('Usage: hobkin work project inspect PATH | project new PATH --kind code|goal | project show PROJECT.');
  const goal=parseWorkProjectGoals(words);
  if(goal) return runWorkProjectGoals(requestedRoot,goal);
  if (isNamedWork([action, ...args])) return runNamedWork(requestedRoot, [action, ...args]);
  const root = resolveDataRoot(requestedRoot);
  if (action === 'guide' && args[0] === 'request' && args.length >= 2) {
    // Before the request subcommand existed, the literal project "request" could
    // record a study using these exact words. Nonblank stdin keeps that meaning.
    if (args.length === 2 && args[1] === 'study' && input && !input.isTTY) {
      const report = await readText(input);
      if (report.trim()) return guideCommand(root, args, [report]);
      return requestGuideCommand(root, args.slice(1));
    }
    return requestGuideCommand(root, args.slice(1), input);
  }
  if (action === 'try') {
    if (args.length !== 2) throw Error('Usage: hobkin work try PROJECT ITEM');
    return tryItPreview(root, ...args);
  }
  if (action === 'change') return args[0] === 'show' ? showChange(root, args.slice(1)) : finishedActionAccess(args, await hostContext(requestedRoot));
  if (action === 'metrics') return runMetricsAccess(requestedRoot, args, hostContext);
  switch (action) {
    case undefined: return workStatus(root);
    case 'help': return args[0] === 'all' ? FULL_HELP : HELP;
    case 'status': return statusView(root);
    case 'projects': return projectsView(root, state);
    case 'running': return runningView(root);
    case 'queue': return queueView(root);
    case 'items': return itemsView(root, args[0], state);
    case 'ready': return landingList(root, { explicit: args[0] === 'explicit' });
    case 'pr': return prView(root, ...args);
    case 'review': return args.length ? requestReview(root, args[0], args[1], QUEUED) : reviewView(root);
    case 'search': return searchView(root, args.join(' '));
    case 'attention': return attentionView(root);
    case 'offers': return offersView(root);
    case 'trust': return trustPattern(root, ...args);
    case 'watching': return watchingView(root);
    case 'start':
    case 'on': return startWithPile(root, args);
    case 'stop':
    case 'off': return stopMode(root);
    case 'pause': return pauseWork(root, args[0]);
    case 'resume': return resumeWork(root, args[0]);
    case 'trigger':
    case 'run': return triggerRow(root, ...args);
    case 'cancel': return cancelRuns(root, args.find(arg => arg !== '--decline'), { decline: args.includes('--decline') });
    case 'sync': return syncWork(root, args[0]);
    case 'ship': return setShipFirst(root, args[0]);
    case 'add': {
      const [what, reference, ...rest] = args;
      if (what === 'project' && rest.includes('--goal')) {
        // A goal needs the user's own words, and they arrive on stdin.
        const wants = input && !input.isTTY ? await readText(input) : '';
        return newProject(root, { path: reference, kind: 'goal', wants, level: rest.find(word => word !== '--goal') });
      }
      if (what === 'project') return addProject(root, reference, ...rest);
      if (what === 'item') return addItem(root, reference, rest.join(' '), brief);
      throw new WrongCommand(HELP);
    }
    case 'choose': return takeProject(root, ...args);
    case 'skip': return skipWork(root, ...args);
    case 'later': return skipRow(root, ...args);
    case 'back': return putBackRow(root, ...args);
    case 'retry': return retryNow(root, ...args);
    case 'done': return markDone(root, ...args);
    case 'merge': return mergeExplicit(root, args[0], args[1], { head: args[2] ?? null, gh });
    case 'run-pr': return openRunPull(root, args[0], args[1], args[2]);
    case 'publish': {
      const draft = args.at(-1) === 'draft' && args.length > 2;
      if (draft) args.pop();
      if (args.length > 3) throw new WrongCommand(HELP);
      return publishItem(root, args[0], args[1], { head: args[2] ?? null, draft });
    }
    case 'deploy': return deployNow(root, args[0]);
    case 'decline': return declineItem(root, args[0], args[1]);
    case 'ask': return askAgent(root, args[0], args[1], args.slice(2).join(' '), QUEUED);
    case 'drop': return dropWork(root, ...args);
    case 'grade': return setGrade(root, ...args);
    case 'max': return markMax(root, ...args);
    case 'level': return setLevel(root, ...args);
    case 'priority': return setPriority(root, ...args);
    case 'prs': return setPrMode(root, ...args);
    case 'reset': {
      const { forgot, kept } = await resetWork(root);
      return reply(`Forgot ${forgot} projects. The next start looks from nothing, and everything they held is in ${kept}.`, { forgot, kept });
    }
    case 'agents': return reply(`Up to ${setAgents(root, Number(args[0])).agents} agents may run at once, from the next start.`);
    case 'tokens': return reply(`The daily limit is ${tokenLabel(setDailyTokens(root, Number(args[0])).dailyTokens)} fresh tokens, from now on.`);
    case 'auto': {
      if (!args.length) return { autoPick: readMode(root).autoPick };
      if (args.length !== 1) throw Error('Say auto on or auto off.');
      const { autoPick, enabled } = chooseAutoPick(root, autoPickFrom(args[0]));
      if (!enabled) return reply(`Auto-pick is ${autoPick ? 'on' : 'off'} for when Work mode is started. Work mode stays off.`);
      return reply(autoPick ? 'Auto-pick is on. The top of the queue starts by itself.' : 'Auto-pick is off. Work mode stays on, and only what is triggered runs.');
    }
    case 'reviews': {
      // Off unless the user turns them on, because each review costs a whole run.
      if (!args[0]) {
        const reviewOnFinish = readMode(root).reviewOnFinish === true;
        return { reviewOnFinish, line: reviewsLine(reviewOnFinish) };
      }
      const { reviewOnFinish } = writeMode(root, { reviewOnFinish: reviewsFrom(args[0]) });
      return reply(reviewsLine(reviewOnFinish));
    }
    case 'allow': return answerAllow(root, args[0]);
    case 'progress': return noteDiscovery(root, await readJson(input));
    case 'propose': {
      // A level is only a suggestion the user answers, but `priority`, `prMode`, `issues` and `kind` would pass unseen, and they are only ever the user's word.
      const { priority, prMode, issues, kind, ...proposal } = await readJson(input);
      (Array.isArray(proposal.first) ? proposal.first : []).forEach(refuseOwnKey);
      return proposeProject(root, proposal);
    }
    case 'item': {
      // Agents file work through this, and `max`, `grade`, `review` (Change Review's ratings come in through `recordGrades`, never from a run), `reviewAsked`, `reviewAskedFor`, `modelAsked`, `modelAskedFor`, `raiseAsked`, `raises`, `yoloCheck`, `yoloRefused`, `workNote`, the issue an item came from and what a merge, an offer or a deploy records are only ever Hobkin's or the user's word, so none can arrive here. `stack` is read only when a branch is registered.
      const { max, grade, review, reviewAsked, reviewAskedFor, explicitMergeHead, mergeWhenFresh, refreshForReview, modelAsked, modelAskedFor, modelAsks, raiseAsked, raises, yoloCheck, yoloRefused, workNote, landed, completedHead, closedByUser, offerHeldUntil, pushbacks, withMainAgent, issue, deploy, stack, workCheckpoint, ...item } = await readJson(input);
      if (isGoal(readProject(root, args[0])) && (item.branch !== undefined || item.pr !== undefined || ['branch', 'pr'].includes(item.state))) throw Error(GOAL_HAS_NO_BRANCHES);
      if (!item.id) refuseOwnKey(item);
      // A branch an agent already made, with no item yet, is registered as finished work. Its `issue` only finds Hobkin's own item for that issue.
      if (!item.id && item.branch !== undefined) return adoptBranch(root, args[0], { ...item, ...(issue === undefined ? {} : { issue }), stack });
      // A task names a goal its project has and did not remove (080-project-goals).
      if (item.goal !== undefined) openGoal(root, args[0], item.goal);
      if (!item.id) return fileItem(root, args[0], item);
      // An item's key is given once, as it is filed. A run that could change it could name its own work the project's readiness work.
      delete item.key;
      assertState(item.state, agentStates);
      // A drop ends that kind of improvement work on the project, which only the user's own no may do. A run that finds one no longer true is done with it.
      if (item.state === 'dropped' && isImprovementKey(readItems(root, args[0]).find(({ id }) => id === item.id)?.key)) Object.assign(item, { state: 'done', left: null });
      if (item.launch) assertLaunch(item.launch);
      if (item.files !== undefined && !(Array.isArray(item.files) && item.files.every(file => typeof file === 'string'))) throw Error('files must be a list of paths relative to the project\'s folder.');
      // A session the main agent was handed this work by has said how it went, so its card comes back now, not when the hand-off runs out.
      if (item.finding != null && (typeof item.finding.key !== 'string' || !item.finding.key.trim() || typeof item.finding.message !== 'string' || !item.finding.message.trim())) throw Error('finding requires a stable key and a message.');
      if (item.blockedOn != null) {
        const { condition, path, baseHead } = item.blockedOn;
        const hasText = value => typeof value === 'string' && value.trim();
        if (item.state !== 'open' || ![condition, item.proof, item.left].every(hasText)) throw Error('blockedOn needs an open item, proof, a condition and the next action in left.');
        if (path !== undefined || baseHead !== undefined) {
          const file = hasText(path) && !path.includes('\0') && path.split('/').every(part => part && part !== '.' && part !== '..');
          if (!file || typeof baseHead !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseHead)) throw Error('A base file blocker needs its repository-relative path and the full base commit checked.');
        }
      }
      const reported = item.state || item.proof ? { withMainAgent: null, finding: item.finding ?? null, blockedOn: item.blockedOn ?? null } : {};
      return updateItem(root, args[0], item.id, { ...(await trueOutcome(root, args[0], item)), ...reported });
    }
    case 'tree': return treeFor(root, args[0]);
    case 'signals': return signalsCommand(root, args[0], input);
    case 'watch': return watchCommand(root, args[0], input);
    case 'yolo': return yoloCommand(root, args, input, requestedRoot);
    case 'proofs': return proofsCommand(root, args, { gh, proofTools });
    case 'build': return buildCommand(root, args);
    case 'checks': return checksCommand(root, args);
    case 'safety': return safetyCommand(root, args);
    case 'verify': return verificationCommand(root, args);
    case 'evidence': return evidenceCommand(root, args, gh ? { gh } : {});
    case 'pulse': return pulseCommand(root, args);
    case 'deployed': {
      const report = input && !input.isTTY ? await readText(input) : '';
      if (!report.trim()) throw Error('Pipe the live check and what the monitoring showed after the deploy, as JSON.');
      return recordDeployed(root, args[0], args[1], JSON.parse(report));
    }
    case 'machines': return machinesCommand(root, args[0], input);
    case 'guide': return guideCommand(root, args, input);
    case 'trouble': return callTrouble(root, ...args);
    default: throw new WrongCommand(HELP);
  }
}

// One row to a line keeps a long list short to read and cheap for an agent.
const jsonText = result => (Array.isArray(result) && result.length
  ? `[\n${result.map(row => `  ${JSON.stringify(row)}`).join(',\n')}\n]\n`
  : `${JSON.stringify(result, null, 2)}\n`);

/** Every outcome goes to `output`, because that is what an agent reads, and the exit code says which it was. */
export async function printWorkCommand({ root, args, state, brief }, output, input) {
  try {
    const result = await runWorkCommand(root, args, input, { state, brief });
    output.write(typeof result === 'string' ? result : jsonText(result));
    return 0;
  } catch (error) {
    const { message, matches } = error;
    const failure = { ok: false, message, ...(matches ? { matches } : {}) };
    output.write(error instanceof WrongCommand ? message : jsonText(failure));
    return 1;
  }
}
