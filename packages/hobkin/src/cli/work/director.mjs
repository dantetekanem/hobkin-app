import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openCheck } from '../checks.mjs';
import { loadConfig } from '../config.mjs';
import { buildContext } from '../context.mjs';
import { recordEvent } from '../events.mjs';
import { runHarness as defaultRunHarness } from '../harnesses.mjs';
import { isTurnRunId } from '../hobkin-ids.mjs';
import { readMemory } from '../memory.mjs';
import { keepsMemories, runIndex } from '../memories.mjs';
import { reportTriage, startupFailureLine } from '../reports.mjs';
import { tierBinding } from '../tiers.mjs';
import { afterMerges } from './after-merge.mjs';
import { checkBar } from './bar.mjs';
import { budgetFor, fitsDay, fitsHour, hourShareOf, withStart } from './budget.mjs';
import { buildPartsFor } from './build-directions.mjs';
import { armOf } from './build-settings.mjs';
import { buildGuides, startBuild } from './build-start.mjs';
import { discoveryMessage, hobkinCommand } from './chat.mjs';
import { queuedIssue } from './closed-issues.mjs';
import { admitWorkResult } from './checkpoint.mjs';
import { retireClosedTrees, surveyAndClose } from './closing.mjs';
import { declineStopped, toldStop, whyWorkModeWaits } from './controls.mjs';
import { fileImprovements, leftToTheUser } from './improve.mjs';
import { fileOpenIssues } from './issues.mjs';
import { watchBrief } from './launches.mjs';
import { toolsHere } from './machines.mjs';
import { nameOf } from './names.mjs';
import { watchPile } from './pairs.mjs';
import { countsAgainst, ideasWanted, planWork, skipsTheHour } from './plan.mjs';
import { checkChangeModels, recheckModels } from './proof-checks.mjs';
import { isProofWorkOn, proofPass } from './proof-lane.mjs';
import { giveBack, gotNowhere } from './raise.mjs';
import { reviewDue, reviewMessage, reviewView } from './review.mjs';
import { fileSafetyWork } from './safety.mjs';
import { offerVerification } from './verification/background.mjs';
import { readSignals } from './signals.mjs';
import {
  answerCancel, chosenProjects, currentRequest, declinedToday, DISCOVERY_EVERY_MS, followUsage, foldersLeft, hasWorkToShow, isGoal, issueMode, itemLanding, itemTree, levels, nextDiscoveryAt, paths, pendingCancels,
  prFile, proposedProjects, readDiscovery, readItems, readMode, readModeFrozen, readProject, readProjects, readState, recordDiscovery, recordTokens, requestAllowance, roomToFill, runnableStates, takeHanded,
  nowPick, sessionError, sessionIdOf, sessionUsage, skipInQueue, tokenLabel, updateItem, workName, writeMode, writeOwnerView, writeState,
} from './store.mjs';
import { BRANCH_PREFIX, changedPaths, commitPaths, currentBranch, defaultBranch, enterFolder, folderRefusal, gitOrNothing, headBranch, leaveFolder, prepareTree, realPlace, releaseTree } from './tree.mjs';
import { landingTip, readUnmerged, readUnmergedAt } from './unmerged.mjs';
import { copyJson, unchangedSince, withVersions } from '../file-version.mjs';
import { oneRead } from './one-read.mjs';
import { lookAfterHarness, stampUpkeep, upkeepDue } from './upkeep.mjs';
import { offerSubscriptionPause, retireSubscriptionPause } from './subscription.mjs';
import { nextPause, usageLimitIn } from './usage.mjs';
import { readWatch, watchFolder } from './watcher.mjs';
import { openReadinessPulls } from './yolo-parts.mjs';
import { yoloPass } from './yolo-pass.mjs';
import { writeYoloReports } from './yolo-report.mjs';
import { yoloProjects } from './yolo.mjs';

function withSessionCost(result, sessionFile) {
  const { usd, sessionId } = sessionUsage(sessionFile);
  return usd ? { ...result, cost: { usd, kind: 'estimate', cumulative: true, sessionId } } : result;
}

const HOUR_MS = 3600000;
const DISCOVERY_RETRY_MS = HOUR_MS / 4;
const WATCH_EVERY_MS = 24 * HOUR_MS;
// `gh` and `git` cost no tokens, but nothing here needs them every tick.
const SURVEY_EVERY_MS = HOUR_MS / 2;
const MAX_DISCOVERY_CONTINUATIONS = 2;
const MAX_NOTES_BYTES = 16384;
const MAX_ITEMS_SENT = 40;
const MAX_REASON_LENGTH = 500;
// These looks run tests, which write files, so they never run in the project's own folder. A guide look installs and starts services too.
const looksThatWrite = ['study', 'bugs', 'improvements', 'guide'];
// The looks that write a code project's run guide (`run-guide.mjs`).
const looksThatWriteTheGuide = ['study', 'guide'];
const looksThatWriteProjectNotes = ['study', 'goal', 'bugs', 'improvements', 'ideas', 'state-machines'];
// Nothing else gives a run a deadline, and a run that has hung holds its worker for good.
const QUIET_MS = HOUR_MS;
const QUIET_REASON = 'It went quiet for an hour.';

const clone = promisify(execFile);
// A clone that hangs or asks for a password has no session to watch, so it gets a limit of its own.
const CLONE_TIMEOUT_MS = 10 * 60000;
const MOST_FOLDER_LINES = 10;
// Hobkin runs from its own folder, so a run switching that folder's branch would change the code Hobkin runs, mid-session.
const HOBKIN_FOLDER = fileURLToPath(new URL('../../..', import.meta.url));

const readBounded = file => {
  if (!existsSync(file)) return '';
  return Buffer.from(readFileSync(file)).subarray(0, MAX_NOTES_BYTES).toString('utf8');
};
const elapsedSince = (at, now) => (at ? now - Date.parse(at) : Infinity);
const firstLine = text => String(text ?? '').trim().split('\n', 1)[0].trim().slice(0, MAX_REASON_LENGTH);
const runError = run => firstLine(run?.result?.error ?? run?.error);
// Several items of one project can run at once, so a do run's key names its item. A look stays one to a project.
// The files a step says it changed, as paths inside the folder: a folder ends in a slash. Anything else, and anything outside, is not a claim.
const claimedPaths = files => (Array.isArray(files) ? files : [])
  .filter(file => typeof file === 'string' && file && !isAbsolute(file) && !file.split('/').includes('..'))
  .map(file => file.replace(/^\.\//, ''));
const laneKey = (slug, lane, item) => (lane === 'do' ? `${slug}:${lane}:${item ?? ''}` : `${slug}:${lane}`);
// An older Hobkin ran work in terminal panes and could leave an agent at work there as it closed. Without its report there is no telling whether it still works.
const LEFT_WITHOUT_REPORT = 'An older Hobkin left this agent at work in a terminal pane as it closed, and it wrote no report. Hobkin now runs work only as its own jobs, so the item waits at the end of the queue with its branch as it is.';
// A usage limit says nothing about the project, so it counts against nothing.
const notTheWork = run => Boolean(run?.result?.usageLimit);
// A stale Stop must not roll back a newer not-approved decision.
const declineMutations = new WeakMap();

/** Decides what runs next. Everything it knows lives in `work/`, so it can restart at any time. Every agent is a Pi job of the runner's, recorded with the other runs. */
export class WorkDirector {
  constructor({ root, config, runtime, runner, runHarness = defaultRunHarness, now = Date.now, onChange = () => {}, onDraftDone = () => {}, onHandOff, gh, fetch, ownFolder = HOBKIN_FOLDER, proofTools, suite = null }) {
    // `proofTools` stands in for the proof lane's checker and test runner, and `suite` for the runner of a project's own tests, as `gh` does for the code host.
    Object.assign(this, { root, config, runtime, runner, runHarness, now, onChange, onDraftDone, onHandOff, gh, fetch, ownFolder, proofTools, suite });
    // Ends what the survey runs for minutes, a project's own tests, as Hobkin closes.
    this.closed = new AbortController();
    this.planWork = planWork;
    this.active = new Map();
    // The projects a run just left proof work on, each surveyed for the proof lane on a tick of its own (`surveyWork`), and the items that
    // work is of, as `<project>:<item>`, which start again only once the lane has had its pass.
    this.proofsDue = new Set();
    this.proofItems = new Set();
    // When the last run started survives a restart, so a new owner keeps the gap instead of starting two at once.
    this.lastStartAt = Date.parse(readMode(root).lastStartAt) || null;
  }

  running() { return [...this.active.values()]; }

  /** Hobkin is closing: the tests a survey is running end now, and nothing lands or is written for them. */
  close() { this.closed.abort(); }

  /** What only the owner can know, for the plan and for the tab. A check takes a place, because it shares the same subscription. */
  outlook() {
    return {
      running: this.running(),
      // A durable Hobkin's turn is the user's own and takes no place from work mode.
      checks: [...this.runner.jobs.keys()].filter(id => !id.startsWith('work:') && !isTurnRunId(id)).length,
      lastStartAt: this.lastStartAt,
    };
  }

  /** Commands run in other processes, so what is in `active` reaches them through a file. A write only when something changed keeps an idle owner quiet. */
  publish() {
    const view = { ...this.outlook(), running: this.running().map(({ meter, ...run }) => run) };
    const text = JSON.stringify(view);
    if (text === this.published) return;
    this.published = text;
    writeOwnerView(this.root, view);
  }

  // A kill lasts until its run ends, and a run stuck getting ready may not end, so no tick waits for one.
  killRun(id) {
    this.runner.kill(id).catch(() => {});
  }

  // A no waits for its run to end, so nothing the run records on its way out can stand over it. A run that already ended has nothing to stop.
  async stopRun(id, { decline = false, stopOperation = (id, stop) => this.runner.kill(id, stop) } = {}) {
    const run = this.running().find(entry => entry.id === id);
    if (!run) return null;
    const wasDeclined = run.declined;
    const mutation = run.item && decline ? { previous: declineMutations.get(run) } : null;
    if (mutation) {
      run.declined = true;
      declineMutations.set(run, mutation);
    }
    const rollback = () => {
      if (!mutation || declineMutations.get(run) !== mutation) return;

      run.declined = wasDeclined;
      if (mutation.previous) {
        declineMutations.set(run, mutation.previous);
      } else {
        declineMutations.delete(run);
      }
    };

    try {
      const stopped = await stopOperation(id, { source: 'user', reason: decline ? 'Not approved.' : 'Stopped for now.' });
      if (stopped) return run;

      rollback();
      return null;
    } catch (error) {
      if (error.code !== 'STOP_UNCONFIRMED') rollback();
      throw error;
    }
  }

  /** `k` on an agent, once the user has picked how it stops. What they picked is told, so the main agent hears it with their next message. */
  async stopFromScreen(id, how, stopOperation) {
    const decline = how === 'decline';
    const run = await this.stopRun(id, { decline, stopOperation });
    // The user's stop is one of work's numbers (`metrics.mjs`), and nothing else writes it down.
    if (run) recordEvent(this.root, 'work_stopped', { id, project: run.slug, item: run.item, lane: run.lane, how: decline ? 'decline' : 'later' });
    return toldStop(this.root, run, { decline });
  }

  // A request is answered before the kill, so one that fails cannot stop every tick after it. This is `k` from another process.
  answerCancels() {
    for (const { run, decline } of pendingCancels(this.root)) {
      answerCancel(this.root, run, this.now());
      void this.stopRun(run, { decline }).catch(error => {
        recordEvent(this.root, 'work_stop_failed', { runId: run, error: String(error.message ?? error) });
      });
    }
  }

  // Turning work mode off starts nothing new. Project agents finish, but a look stops: it only reads, it carries on from its notes, and nothing shows what it spends once the tab is gone.
  async tick() {
    // A look is this tick's alone.
    this.tickLook = null;
    this.pickUpHanded();
    this.recoverDiscovery();
    this.tellNewProposals();
    // Agents keep working after the mode goes off, so these do too.
    this.meterRuns();
    this.answerCancels();
    await this.guardFolders();
    this.publish();
    // Work merges whether the mode is on or not, and finding that costs no tokens.
    this.surveyWork();
    // A merge is the work done, mode on or not: what each one left is told, and its issue closed.
    this.settleMerges();
    this.dropFinishedPicks();

    const mode = readModeFrozen(this.root);
    this.reviewWeek(mode);
    this.lookAfterItself();
    if (!mode.enabled) {
      this.stopLook();
      return;
    }

    this.watchChanges(mode);

    const current = readMode(this.root);
    const outlook = this.outlook();
    const now = this.now();
    // The plan, and what follows from it at once, read in one look. What it read, and the version of each file, can serve this tick's Work
    // status (`sharedLook`).
    const kept = new Map();
    const { value: plan, versions } = withVersions(() => oneRead(() => this.planWork(this.root, { mode: current, now, ...outlook }), kept));
    this.tickLook = { plan, kept, versions, now, outlookKey: JSON.stringify(outlook) };
    const { pause, budget, next, shipFirst, subscription } = plan;
    oneRead(() => watchPile(this.root, shipFirst, now), kept);
    if (['day', 'hour'].includes(pause?.kind)) this.holdDiscovery();
    // New issues come in only while nothing holds work: no pause, no stop and budget left.
    if (!pause) this.pickUpIssues();
    this.tellPause(pause, current);
    // Ahead of the subscription's pace, Hobkin tells and asks, and work carries on unless the user pauses it.
    retireSubscriptionPause(this.root, subscription.ahead, this.now());
    if (offerSubscriptionPause(this.root, subscription.ahead, this.now())) this.onChange();
    if (pause?.kind === 'day') this.askForAllowance(current, budget);
    // The survey may be about to retire this pick. Plan it again after the source checks, without waiting for reviews or merges.
    if (next && this.canBegin(next)) this.begin(next, budget, current);
    offerVerification(this, plan);
  }

  canBegin(next) {
    if (this.checkingSources && queuedIssue(next?.item)) return false;
    // What a run just left on its branch is checked and landed before its item starts again: a new run would hold that branch back.
    if (next?.lane === 'do' && this.proofItems.has(`${next.slug}:${next.item?.id}`)) return false;
    return !this.runtime.workWaitsForChat;
  }

  /** Exact user-confirmed admission. Do not tick or leave a deferred Start now on a recurring queue row.
   * The normal plan and begin path still decide every stop, budget, wait and admission. */
  startExactNow(key, guard) {
    guard();
    const current = readMode(this.root);
    if (!current.enabled) return { status: 'held', reason: 'Work mode is off.' };
    const mode = { ...current, ...nowPick(current, key) };
    const plan = this.planWork(this.root, { mode, now: this.now(), ...this.outlook() });
    if (plan.next?.key !== key) {
      const reason = plan.pause?.line ?? plan.entries.find(entry => entry.key === key)?.waiting ?? 'Another Work row comes first, or this row is no longer eligible.';
      return { status: 'held', reason };
    }
    if (!this.canBegin(plan.next)) return { status: 'held', reason: 'The current Work owner is waiting for source checks, proof work or Chat.' };
    guard();
    const previous = new Set(this.running().map(run => run.id));
    writeMode(this.root, nowPick(current, key));
    this.begin(plan.next, plan.budget, mode);
    const started = this.running().filter(run => !previous.has(run.id));
    if (started.length !== 1 || started[0].planKey !== key) throw Error('Work start admission is unconfirmed.');
    return { status: 'started', startedId: started[0].id };
  }

  /**
   * This tick's plan and what its look read, for the Work status of the same tick, once: only while the director's outlook is what the plan
   * saw and every file it read has the version it had. A start, a stop or any write since makes the status plan again, as before.
   */
  sharedLook(outlook) {
    const look = this.tickLook;
    this.tickLook = null;
    if (!look || look.outlookKey !== JSON.stringify(outlook) || !unchangedSince(look.versions)) return null;
    return look;
  }

  // The next tick can find the look still stopping, and it only needs telling once.
  stopLook() {
    const look = this.active.get('discover');
    if (!look || look.stopping) return;
    look.stopping = true;
    this.killRun(look.id);
  }

  // Code only, with no model. It comes before the mode check, because whether work mode is running is the first thing it answers.
  reviewWeek(mode) {
    if (!chosenProjects(this.root).length) return;
    const now = this.now();
    const at = new Date(now).toISOString();
    if (!mode.lastReviewAt) writeMode(this.root, { lastReviewAt: at });
    if (!reviewDue(mode, now)) return;

    const view = reviewView(this.root, now);
    writeMode(this.root, { lastReviewAt: at, review: { at, message: reviewMessage(view), stale: view.stale } });
    this.onChange();
  }

  // Code only, with no model, mode on or off. The clock goes first, because a problem here costs one day's pass and must never stop a tick.
  lookAfterItself() {
    const now = this.now();
    if (!upkeepDue(this.root, now)) return;
    stampUpkeep(this.root, now);
    try {
      lookAfterHarness(this.root, { now });
      this.onChange();
    } catch {
      // Tomorrow's pass reads its own day.
    }
  }

  /** A pick whose item finished another way, by a merge, a done or a drop, would sit in the list for good, so it leaves it. One that waits on the user keeps its place. */
  dropFinishedPicks() {
    const { queueNext, queueNow } = readMode(this.root);
    const stillWanted = key => {
      const [kind, slug, id] = key.split(':');
      if (kind !== 'item') return true;
      const state = readItems(this.root, slug).find(item => item.id === id)?.state;
      return [...runnableStates, 'waiting'].includes(state);
    };
    const kept = queueNext.filter(stillWanted);
    if (kept.length < queueNext.length) {
      writeMode(this.root, {
        queueNext: kept,
        queueNow: queueNow.filter(key => kept.includes(key)),
      });
    }
  }

  /** One start per tick, and the plan keeps them spaced out, so each run shows what it costs before the next one begins. What starts by itself spends its priority's runs. */
  begin(entry, { used, limit }, mode) {
    this.lastStartAt = this.now();
    const lastStartAt = new Date(this.lastStartAt).toISOString();
    const priority = countsAgainst(entry);
    const without = keys => keys.filter(key => key !== entry.key);
    // A start that fills room the user added takes one of those workers.
    const room = roomToFill(mode, this.lastStartAt);
    writeMode(this.root, {
      lastStartAt,
      ...(entry.turnsAfterStart ? { queueTurns: entry.turnsAfterStart } : {}),
      ...(room > 0 ? { roomAdded: { ...mode.roomAdded, count: room - 1 } } : {}),
      ...(entry.picked ? { queueNext: without(mode.queueNext), queueNow: without(mode.queueNow) } : {}),
      ...(priority ? { countedStarts: withStart(mode.countedStarts, priority, this.lastStartAt) } : {}),
    });
    const tokens = { today: used, limit };
    const cost = { estimate: entry.estimate, kind: entry.lane === 'do' ? 'do' : entry.kind, planKey: entry.key, grade: entry.grade };
    if (entry.lane === 'discover') return this.startDiscovery(mode.folder, tokens, cost);
    const project = readProject(this.root, entry.slug);
    if (entry.lane === 'do') return this.startDo(project, entry.item, cost);
    return this.startLook(project, entry.focus, tokens, cost);
  }

  /**
   * Sessions are followed as they grow, so a long run counts while it runs. The final figure replaces this when it ends.
   * A session that stops growing is a run that has hung. One with no session to read yet says nothing either way.
   */
  meterRuns() {
    const now = this.now();
    for (const run of this.running()) {
      this.meterRun(run);
      if (run.stalled || run.activityUnknown || run.lastActivityAt === null || now - run.lastActivityAt < QUIET_MS) continue;
      run.stalled = true;
      this.killRun(run.id);
    }
  }

  meterRun(run) {
    const { offset = 0, grewAt = null } = run.meter ?? {};
    const meter = followUsage(run.sessionFile, run.meter);
    run.meter = { ...meter, grewAt: meter.offset > offset ? this.now() : grewAt };
    const rows = this.runtime.ownedLifecycle?.snapshot(run.id);
    const children = new Map((rows ?? run.children ?? [])
      .filter(child => child.rootId === run.id && child.id !== run.id)
      .map(child => [child.id, child]));
    run.children = [...children.values()];
    run.tokens = meter.tokens;
    run.cached = meter.cached;
    run.childReserved = 0;
    run.usageIncomplete = false;
    run.cleanupUnknown = false;
    run.incompleteEvents ??= {};
    run.lastActivityAt = run.meter.grewAt;
    run.activityUnknown = false;
    for (const child of run.children) {
      const terminal = ['completed', 'failed', 'cancelled'].includes(child.status);
      const usage = child.usage;
      const amount = field => usage?.[field]?.value ?? 0;
      const tokens = amount('input') + amount('cacheWrite') + amount('output');
      const incomplete = !usage || usage.incomplete
        || ['input', 'output', 'cacheRead', 'cacheWrite'].some(field => usage[field]?.state !== 'complete')
        || (terminal && !usage.sealed);
      run.tokens += tokens;
      run.cached += amount('cacheRead');
      run.usageIncomplete ||= incomplete;
      run.cleanupUnknown ||= child.status === 'unknown'
        || !terminal && child.status !== 'running' && child.status !== 'queued' && child.status !== 'cancelling';
      if (terminal && incomplete) run.incompleteEvents[child.id] ??= new Date(this.now()).toISOString();
      if (!terminal) run.childReserved += Math.max(0, (run.estimate?.fresh ?? 0) - tokens);
      if (Number.isFinite(child.lastActivityAt)) run.lastActivityAt = Math.max(run.lastActivityAt ?? 0, child.lastActivityAt);
      else if (!terminal) run.activityUnknown = true;
    }
  }

  admitHelper(entry, { rootId, parentId }) {
    if (rootId !== entry.id || !this.canSpendAgain(entry, 'doing')) return false;
    return parentId === entry.id || entry.children.some(child => child.id === parentId && child.status === 'running');
  }

  canSpendAgain(entry, requiredState) {
    if (!this.running().includes(entry) || this.runner.stopped || this.runtime.workWaitsForChat
      || entry.stopping || entry.declined || entry.stalled || entry.moved) return false;
    const mode = readMode(this.root);
    const now = this.now();
    if (!mode.enabled || mode.pausedAt || mode.queueSkipped.includes(entry.planKey)
      || [mode.usagePause, mode.subscriptionPause].some(pause => Date.parse(pause?.until) > now)
      || pendingCancels(this.root).some(cancel => cancel.run === entry.id)) return false;
    if (entry.slug) {
      const project = readProject(this.root, entry.slug);
      if (project?.state !== 'chosen' || project.paused) return false;
      if (entry.item && readItems(this.root, entry.slug).find(item => item.id === entry.item)?.state !== requiredState) return false;
    }
    if (!Array.isArray(this.runtime.ownedLifecycle?.snapshot(entry.id))) return false;
    for (const run of this.running()) this.meterRun(run);
    const fresh = entry.estimate?.fresh;
    const budget = budgetFor(this.root, mode, now, this.running());
    return Number.isFinite(fresh) && fresh >= 0 && !budget.helperHold && fitsDay(budget, fresh)
      && (skipsTheHour(entry) || fitsHour(budget, fresh));
  }

  // A run works on its own branch in the user's folder. If the folder has left that branch, whatever it commits next lands somewhere else.
  // During a rebase there is no branch to read, and the run's own rebase is no reason to leave the folder in the middle of one.
  async guardFolders() {
    for (const run of this.running()) {
      const { folder } = run;
      if (!folder?.branch || run.moved || run.leaving) continue;
      const branch = await headBranch(folder.repo);
      if (!branch || branch === folder.branch) continue;
      run.moved = true;
      this.killRun(run.id);
    }
  }

  // Code only: no model and no tokens. It runs by itself, because a slow disk should not hold a tick.
  watchChanges({ folder }) {
    const last = readWatch(this.root);
    if (this.watching || !folder || (last?.folder === folder && elapsedSince(last.at, this.now()) < WATCH_EVERY_MS)) return;
    this.watching = watchFolder(this.root, { folder, now: this.now() }).catch(() => {}).finally(() => {
      this.watching = null;
      this.onChange();
    });
  }

  // Code only: what each merge left for the user is told in Chat, and the GitHub issue it came from is closed, at once or once the deploy that
  // carried it held. "Deploy now?" is asked here, and a yes to it goes to the main agent. It runs by itself, because gh must not hold a tick.
  settleMerges() {
    if (this.settlingMerges) return;
    const handOff = this.onHandOff ? { handOff: this.onHandOff } : {};
    this.settlingMerges = afterMerges(this.root, { now: this.now(), ...(this.gh ? { gh: this.gh } : {}), ...handOff })
      .then(followed => {
        if (followed.length) this.onChange();
      })
      .catch(() => {})
      .finally(() => { this.settlingMerges = null; });
  }

  // Code only: gh reads the issues of the projects that pick them up, and the new ones are filed. It runs by itself, because gh must not hold a tick.
  pickUpIssues() {
    if (this.pickingUp) return;
    this.pickingUp = fileOpenIssues(this.root, { now: this.now(), ...(this.gh ? { gh: this.gh } : {}) })
      .then(filed => {
        if (filed.length) this.onChange();
      })
      .catch(() => {})
      .finally(() => { this.pickingUp = null; });
  }

  // After the survey, so what it found merged lets go of its tree on the same pass. A tree that cannot go yet is asked about again next time.
  surveyWork() {
    if (this.surveying) return;
    // A run that just left proof work on its branch has its project surveyed at once, so that work lands on Hobkin's own checks without
    // waiting out the half hour. Such a survey reads that project alone and leaves the time of the ordinary one where it was.
    const regular = elapsedSince(readUnmergedAt(this.root), this.now()) >= SURVEY_EVERY_MS;
    const [only = null, ...later] = regular ? [] : [...this.proofsDue];
    if (!regular && !only) return;
    this.proofsDue = new Set(later);
    // Once this pass is over, checked or not, the items it covers may start again.
    const passed = [...this.proofItems].filter(key => regular || key.startsWith(`${only}:`));
    if (!chosenProjects(this.root).length) return;
    this.checkingSources = true;
    const one = only ? { only } : {};
    this.surveying = surveyAndClose(this.root, { now: this.now(), ...one, ...(this.gh ? { gh: this.gh } : {}), ...(this.fetch ? { fetch: this.fetch } : {}) })
      .finally(() => { this.checkingSources = false; })
      // Proof work lands on Hobkin's own checks of the commit that lands, YOLO mode on or off and whatever a project's readiness (`proof-lane.mjs`).
      .then(() => proofPass(this.root, { now: this.now(), running: this.running(), ...one, ...(this.proofTools ?? {}), ...(this.gh ? { gh: this.gh } : {}) }))
      .then(({ merged }) => {
        if (merged.length) this.onChange();
      })
      .catch(() => {})
      // The lane had its pass, checked or not, so the items it covers may start again. The tests below take minutes and read none of those branches.
      .then(() => {
        for (const key of passed) this.proofItems.delete(key);
      })
      // Hobkin's own check of the tests of a project YOLO mode is on for, one project a survey and only while Work mode runs (`bar.mjs`).
      .then(() => (regular ? this.checkTests() : null))
      .then(checked => {
        if (checked) this.onChange();
      })
      .catch(() => {})
      // Only this survey, the owner's own, lets a rated change merge by itself, and only while the user has YOLO mode on (`yolo-pass.mjs`).
      .then(() => (regular ? yoloPass(this.root, { now: this.now(), ...this.suiteWith(), ...(this.gh ? { gh: this.gh } : {}), ...(this.onHandOff ? { handOff: this.onHandOff } : {}) }) : []))
      .then(merged => {
        if (merged.length) this.onChange();
      })
      .catch(() => {})
      // The next improvement of each project YOLO mode is on for, and what is left to the user of the ones that are finished (`improve.mjs`).
      .then(() => (regular ? this.improve() : []))
      .then(filed => {
        if (filed.length) this.onChange();
      })
      .catch(() => {})
      // Each project's YOLO report says what the pass found and did and what is being built, written only where its words changed (`yolo-report.mjs`).
      .then(() => {
        if (writeYoloReports(this.root, { now: this.now() }).length) this.onChange();
      })
      .catch(() => {})
      // Safety work, on each code project it is on for that is not ready (`safety.mjs`).
      .then(() => (regular ? fileSafetyWork(this.root, { now: this.now() }) : []))
      .then(filed => {
        if (filed.length) this.onChange();
      })
      .catch(() => {})
      // Hobkin's own check of each model of a finished change that no run speaks for at its head, YOLO mode on or off. Only one check runs at
      // a time, so a waiting change's model goes ahead of the weekly ones (`proof-checks.mjs`).
      .then(async () => {
        const survey = readUnmerged(this.root).projects;
        await checkChangeModels(this.root, { now: this.now(), survey }).catch(() => {});
        // Hobkin's own weekly check of each TLA+ model on a default branch, one at a time (`proof-checks.mjs`).
        if (regular) await recheckModels(this.root, { now: this.now(), survey }).catch(() => {});
      })
      .catch(() => {})
      .then(() => retireClosedTrees(this.root, { running: this.running() }))
      .catch(() => {})
      .finally(() => { this.surveying = null; });
  }

  // What runs a project's own tests, and what ends that as Hobkin closes.
  suiteWith() {
    return { signal: this.closed.signal, ...(this.suite ? { suite: this.suite } : {}) };
  }

  /** Runs the tests of the project YOLO mode is on for that was checked longest ago, while Work mode runs. Answers it, or null when none was due. */
  checkTests() {
    const now = this.now();
    const mode = readMode(this.root);
    if (whyWorkModeWaits(mode, now)) return null;
    return checkBar(this.root, { projects: yoloProjects(this.root, mode), now, ...this.suiteWith() });
  }

  /**
   * Files each project's next improvement, and offers a branch as a pull request once it is the user's to answer: one that Hobkin made to raise a
   * project and may not land itself, or, with YOLO mode off, each one readiness made, since the user asked readiness to open them (`yolo-parts.mjs`).
   */
  async improve() {
    const now = this.now();
    const left = leftToTheUser(this.root, now);
    const opened = await openReadinessPulls(this.root, { now, waits: left, ...(this.gh ? { gh: this.gh } : {}) }).catch(() => []);
    return [...opened, ...fileImprovements(this.root, { left, now })];
  }

  // Once for each pause, in Chat. The tab keeps the live numbers, and a daily pause speaks through its question.
  tellPause(pause, mode) {
    if (!['hour', 'usage'].includes(pause?.kind)) return;
    const day = new Date(this.now()).toDateString();
    const id = pause.kind === 'usage' ? `usage:${mode.usagePause.at}` : `${pause.kind}:${day}`;
    if (mode.pauseNotice?.id === id) return;
    const tone = pause.kind === 'hour' ? 'useful' : 'critical';
    writeMode(this.root, { pauseNotice: { id, at: new Date(this.now()).toISOString(), line: pause.line, tone } });
    this.onChange();
  }

  // Pausing is not stopping: running agents finish and items stay. The user just gets the choice, once, with what it would change.
  askForAllowance(mode, { used, limit }) {
    const asked = currentRequest(mode, this.now());
    if (asked?.limit === limit || declinedToday(mode, this.now())) return;

    const waiting = chosenProjects(this.root).flatMap(project => readItems(this.root, project.slug)
      .filter(item => runnableStates.includes(item.state))
      .map(item => ({ item, project })));
    if (!waiting.length) return;

    const proposed = limit * 2;
    const hourShare = hourShareOf(proposed);
    const [{ item, project }] = waiting;
    const count = waiting.length === 1 ? '1 item is' : `${waiting.length} items are`;
    const reason = `Paused for today: ${tokenLabel(used)} of the ${tokenLabel(limit)} daily limit used. ${count} waiting, starting with "${item.title}" on ${project.name}. `
      + `Raising today's limit to ${tokenLabel(proposed)} lets them run today and makes the hourly share ${tokenLabel(hourShare)} until midnight. `
      + `Tomorrow it is back to ${tokenLabel(mode.dailyTokens)}. Otherwise they wait until tomorrow.`;
    requestAllowance(this.root, { limit, proposed, used, hourShare, atLimit: true, reason }, this.now());
    this.onChange();
  }

  // Marked running with no agent behind it, a look lost its owner: Hobkin was killed, not closed, so it ends here.
  recoverDiscovery() {
    if (this.active.has('discover') || readDiscovery(this.root).status !== 'running') return;
    recordDiscovery(this.root, { status: 'interrupted', finishedAt: new Date(this.now()).toISOString() });
    writeMode(this.root, { lastDiscoveryAt: null });
  }

  // A proposal can arrive with no look behind it, and an imported one was never told, so nothing here waits for a look to end.
  tellNewProposals() {
    const { status, told = [] } = readDiscovery(this.root);
    if (this.active.has('discover') || status === 'continuing') return;

    const isNew = ({ slug }) => !told.includes(slug);
    if (proposedProjects(this.root).some(isNew)) this.concludeDiscovery({ status: 'offered' });
  }

  // Tokens stop the next run in a chain, so the user hears what it has so far instead of waiting for the limit to lift.
  holdDiscovery() {
    const { status, folder } = readDiscovery(this.root);
    if (status !== 'continuing') return;

    this.concludeDiscovery({ status: 'unfinished', folder, reason: 'The token limit stopped it.', nextAt: null });
  }

  /**
   * The model and effort of a look or a do: the tier the project's level gives that kind of run, read as the tiers
   * stand now, with that tier's name. A tier with a model of its own brings its effort too. One that follows the chat
   * or the checks model keeps the effort the level always gave.
   */
  bindingFor(level, lane) {
    let config = this.config;
    try {
      config = loadConfig(this.root);
    } catch {
      // No configuration on disk to read just now: the tiers are as this director was given them.
    }
    const tier = levels[level][`${lane}Tier`];
    const { model, effort, follows } = tierBinding(config, tier);
    return { model, effort: follows ? levels[level][`${lane}Effort`] : effort, tier };
  }

  /** What a named tier runs with now, for a run that takes its tier from what it does and not from its project's level. A tier with no model of its own thinks as hard as `effort`. */
  bindingOfTier(tier, effort) {
    let config = this.config;
    try {
      config = loadConfig(this.root);
    } catch {
      // No configuration on disk to read just now: the tiers are as this director was given them.
    }
    const bound = tierBinding(config, tier);
    return { model: bound.model, effort: bound.follows ? effort : bound.effort, tier };
  }

  command(subcommand) {
    return hobkinCommand(this.root, `work ${subcommand}`);
  }

  /** Exact commands, so the main agent's answer lands in this home whatever is on its path. */
  answerCommands() {
    return {
      choose: this.command('choose <slug> [max|critical|important|casual]'),
      skip: this.command('skip <slug>'),
      drop: this.command('drop <slug>'),
      allow: this.command('allow [tokens | no]'),
      resume: this.command('resume'),
      ship: this.command('ship [on|off]'),
    };
  }

  describe(project) {
    const { slug, name, level, summary } = project;
    const { project: notes, directions } = paths(this.root, slug);
    const items = readItems(this.root, slug).slice(-MAX_ITEMS_SENT)
      .map(({ id, key, kind, title, state, pr }) => ({ id, key, kind, title, state, pr }));
    return {
      project: { slug, name, level, summary, checkout: project.path ?? paths(this.root, slug).clone, issues: issueMode(project) },
      projectFile: notes,
      projectNotes: readBounded(notes),
      directions: readBounded(directions),
      items,
      commands: {
        item: this.command(`item ${slug}`),
        tree: this.command(`tree ${slug}`),
        // A TLA+ model is checked by Hobkin itself, never with java, so the run it records is evidence the agent cannot write.
        proof: hobkinCommand(this.root, `proof check --project ${slug}`),
      },
    };
  }

  /**
   * A code project's run guide, for a run that writes it or follows it: the file, and the command that records a run of it. A study's command
   * says it is the study's. A goal has no guide, so its runs get neither.
   */
  withRunGuide(project, described, { study = false } = {}) {
    if (isGoal(project)) return described;
    const guide = this.command(`guide ${project.slug}${study ? ' study' : ''}`);
    return { ...described, runGuideFile: paths(this.root, project.slug).runGuide, commands: { ...described.commands, guide } };
  }

  // Two runs of one project may start together, and a second clone into the same path would fail, so they share the one in flight.
  cloning = new Map();

  async repositoryFor(project) {
    const repo = project.path ?? paths(this.root, project.slug).clone;
    if (existsSync(repo) || !project.remote) return repo;

    if (!this.cloning.has(repo)) {
      const cloned = clone('git', ['clone', '--quiet', project.remote, repo], {
        timeout: CLONE_TIMEOUT_MS,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      }).finally(() => this.cloning.delete(repo));
      this.cloning.set(repo, cloned);
    }
    await this.cloning.get(repo);
    return repo;
  }

  /**
   * Where a run works, decided as it starts: the project's own folder when that is safe right now, and a worktree when it is not.
   * Only the worktree path resets anything, so the folder the user works in can be switched and never cleaned.
   */
  async place(entry, { project, tree, branch, resume, writes = false }) {
    // A goal's folder is the user's own and has no way back, so a run works in it as it stands: no worktree, no branch, nothing to leave.
    if (isGoal(project)) return { cwd: project.path };
    const repo = await this.repositoryFor(project);
    // An item cut short in the one tree every item shared before still has its work there, on its branch, and git lets no other tree take that branch.
    const { oldDoTree } = paths(this.root, project.slug);
    const leftInOldTree = resume && await currentBranch(oldDoTree) === branch;
    const workTree = leftInOldTree ? oldDoTree : tree;

    const sharing = this.running().some(run => run !== entry && run.slug === project.slug);
    const writing = branch ? 'this item rebases' : 'this look runs tests';
    let reason = writes ? writing : sharing ? 'another agent is in this repository' : null;
    if (!reason && realPlace(repo) === realPlace(this.ownFolder)) reason = 'Hobkin runs from this folder';
    if (!reason && resume && await currentBranch(workTree) === branch) reason = 'its work is there';
    if (!reason) {
      const { refused, base } = await enterFolder({ repo, branch });
      if (!refused) return { cwd: repo, folder: { repo, branch, base } };
      reason = refused;
    }
    await prepareTree({ repo, tree: workTree, branch, resume });
    return { cwd: workTree, tree: workTree, note: `Worktree: ${reason}` };
  }

  // An item still in the queue has no outcome yet, whoever put it there, and the next run carries on from what this one left.
  recordedOutcome(slug, id) {
    const state = readItems(this.root, slug).find(item => item.id === id)?.state;
    return Boolean(state) && !runnableStates.includes(state);
  }

  /**
   * A run hands the folder back as it found it. If that cannot be done it stays as it is, nothing in it is changed, and Chat says why once,
   * by the project and the work. A tree lets go of its branch, so the user can check that out.
   */
  async leave(slug, id, { folder, tree }) {
    if (tree) await releaseTree(tree, { finished: this.recordedOutcome(slug, id) });
    if (!folder) return;
    if (!folder.branch) {
      const refused = await folderRefusal(folder.repo);
      writeState(this.root, slug, { folderNote: refused && `After the look, ${refused}.` });
      return;
    }

    const { moved, stays } = await leaveFolder(folder) ?? {};
    const note = moved ? `It is on ${moved} now, so Hobkin left it there.` : stays ? `It stays on the run's branch, because ${stays}.` : null;
    writeState(this.root, slug, { folderNote: note });
    if (stays) this.sayAboutFolder(slug, `${this.folderOf(slug)} stays on the branch for "${this.titleOf(slug, id)}", because ${stays}. Nothing in it was changed.`);
  }

  folderOf(slug) { return `${nameOf(readProject(this.root, slug))}'s folder`; }

  titleOf(slug, id) { return readItems(this.root, slug).find(item => item.id === id)?.title ?? 'its work'; }

  /** What the user needs to know about their own folder is said once in Chat, as a system line, and never sits in the tab as an error. */
  sayAboutFolder(slug, line) {
    const at = new Date(this.now()).toISOString();
    const told = [...readMode(this.root).folderLines ?? [], { key: `folder:${slug}:${at}`, line, at }];
    writeMode(this.root, { folderLines: told.slice(-MOST_FOLDER_LINES) });
  }

  // Only a look that finished starts clean. Anything else left a list to pick up, here and in `checkMemory`.
  startDiscovery(folder, tokens, cost = {}) {
    const startedAt = new Date(this.now()).toISOString();
    const last = readDiscovery(this.root);
    const resuming = last.folder === folder && last.status !== 'finished';
    const { rootFolders, finishedFolders, repositories } = resuming ? last : {};
    const continuation = last.status === 'continuing' ? (last.continuation ?? 0) + 1 : 0;
    const carryOn = resuming ? ' An earlier run stopped before it finished, so carry on from where it stopped.' : '';
    writeMode(this.root, { lastDiscoveryAt: startedAt });
    recordDiscovery(this.root, {
      status: 'running',
      folder,
      startedAt,
      continuation,
      rootFolders,
      finishedFolders,
      repositories,
      told: last.told,
      lastFailure: last.status === 'failed' ? last.reason : last.lastFailure,
    });
    const cwd = join(this.root, 'work');
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    this.start({
      key: 'discover',
      lane: 'discover',
      title: 'Finding projects',
      purpose: 'work-discover',
      cwd,
      ...cost,
      model: this.config.main.model,
      effort: 'medium',
      instructions: `Find the projects in ${folder} and propose the ones worth working on.${carryOn}`,
      work: () => ({
        lane: 'discover',
        folder,
        tokens,
        ...(rootFolders ? { folders: { root: rootFolders, finished: finishedFolders ?? [] } } : {}),
        known: readProjects(this.root).map(({ slug, path, state }) => ({ slug, path, state })),
        commands: { propose: this.command('propose'), progress: this.command('progress') },
      }),
      settle: run => this.settleDiscovery(run, folder),
    });
  }

  // A run only says it stopped. The folder list says whether the look is done, so a clean stop with folders left is not.
  discoveryOutcome(run, enabled) {
    if (run?.status === 'interrupted') return { status: 'cancelled' };
    if (run?.status !== 'completed') return { status: 'failed', reason: runError(run) || 'The run ended without saying why.' };

    const triage = reportTriage(run);
    const reason = triage?.message ?? (firstLine(run.result?.text) || 'The agent did not say why.');
    const discovery = readDiscovery(this.root);
    if (foldersLeft(discovery)?.length === 0) return { status: 'finished', reason };

    const carriesOn = enabled && (discovery.continuation ?? 0) < MAX_DISCOVERY_CONTINUATIONS;
    return { status: carriesOn ? 'continuing' : 'unfinished', reason };
  }

  // `null` means look again as soon as nothing stands in the way.
  clockAfter(status, enabled) {
    const now = this.now();
    if (status === 'interrupted' || status === 'continuing') return null;
    if (status === 'failed') return new Date(now - DISCOVERY_EVERY_MS + DISCOVERY_RETRY_MS).toISOString();
    return status === 'unfinished' && !enabled ? null : new Date(now).toISOString();
  }

  /** Closing Hobkin is not an outcome, so that look just starts over. Everything else ends with the user being told. */
  settleDiscovery(run, folder) {
    const { enabled, folder: currentFolder } = readMode(this.root);
    const closing = run?.status === 'interrupted' && this.runner.stopped;
    const { status, reason } = closing || notTheWork(run) ? { status: 'interrupted' } : this.discoveryOutcome(run, enabled);

    // A folder named during the run has its own look coming, so this one leaves the clock alone.
    if (currentFolder === folder) writeMode(this.root, { lastDiscoveryAt: this.clockAfter(status, enabled) });

    if (status === 'interrupted' || status === 'continuing') {
      recordDiscovery(this.root, { status, reason, finishedAt: new Date(this.now()).toISOString() });
    } else {
      this.concludeDiscovery({ status, reason, folder });
    }
  }

  /** Each proposal is told once, a repeated failure is not told again, and a quiet day with projects says nothing. A look that finished has no other coming. */
  concludeDiscovery({ status, reason, folder, nextAt = status === 'finished' ? null : nextDiscoveryAt(readMode(this.root)) }) {
    const now = this.now();
    const discovery = readDiscovery(this.root);
    const { told = [], lastFailure } = discovery;
    const proposals = proposedProjects(this.root);
    const hasNews = proposals.some(({ slug }) => !told.includes(slug));
    const isNewFailure = status === 'failed' && reason !== lastFailure;
    const foundNothing = status === 'finished' && !hasWorkToShow(this.root);
    const worthSaying = hasNews || isNewFailure || foundNothing || status === 'unfinished';
    const message = worthSaying
      ? discoveryMessage({ folder: folder ?? discovery.folder, proposals, status, reason, left: foldersLeft(discovery), nextAt, now }) : '';
    recordDiscovery(this.root, {
      ...(status === 'offered' ? {} : { status, reason, offered: proposals.length }),
      finishedAt: new Date(now).toISOString(),
      told: [...new Set([...told, ...proposals.map(({ slug }) => slug)])],
      ...(message ? { message } : {}),
    });
  }

  // A focus that records through a command of its own gets that command, and what it needs to read.
  describeLook(project, focus) {
    const { slug } = project;
    const described = this.describe(project);
    if (looksThatWriteTheGuide.includes(focus)) return this.withRunGuide(project, described, { study: focus === 'study' });
    // The state machines look pipes each machine it found, with its files, which readiness and the YOLO pass read (`machines.mjs`).
    if (focus === 'state-machines') return { ...described, commands: { ...described.commands, machines: this.command(`machines ${slug}`) } };
    const reads = { signals: () => readSignals(this.root, slug), watch: () => watchBrief(this.root, slug) }[focus];
    if (!reads) return described;
    return { ...described, [focus]: reads(), commands: { ...described.commands, [focus]: this.command(`${focus} ${slug}`) } };
  }

  startLook(project, focus, tokens, cost = {}) {
    const { slug, level } = project;
    const state = readState(this.root, slug);
    const now = new Date(this.now()).toISOString();
    const lens = { lastLookAt: now, lastLensAt: now, lensIndex: (state.lensIndex ?? 0) + 1, newCommits: 0 };
    const stampedBy = {
      study: { lastLookAt: now },
      ideas: { lastIdeasAt: now },
      // A look started with the TLA+ tools in place is the one readiness waits for (`plan.mjs`).
      'state-machines': { lastLookAt: now, lastMachinesAt: now, ...(toolsHere(this.root) ? { lastMachinesTlcAt: now } : {}) },
      signals: { lastSignalsAt: now },
      watch: { lastWatchAt: now },
      // Only the user's press makes a guide look, so it has no clock to stamp and leaves the lenses where they were.
      guide: {},
    };
    const stamped = stampedBy[focus] ?? lens;
    const earlier = Object.fromEntries(Object.keys(stamped).map(key => [key, state[key] ?? null]));
    writeState(this.root, slug, stamped);
    const ideas = focus === 'ideas' ? { ideas: ideasWanted(this.root, slug, { used: tokens.today, limit: tokens.limit }) } : {};

    const tree = paths(this.root, slug).lookTree;
    this.start({
      key: laneKey(slug, 'look'),
      lane: 'look',
      slug,
      title: `${project.name}: ${focus}`,
      purpose: 'work-look',
      ...(isGoal(project) ? { workPrompt: 'work-goal-look' } : {}),
      cwd: isGoal(project) ? project.path : tree,
      level,
      ...cost,
      // The weekly state-machines look is a deep read of the whole project: it runs on the max tier, whatever the project's level.
      ...(focus === 'state-machines' ? this.bindingOfTier('max', 'xhigh') : this.bindingFor(level, 'look')),
      instructions: `Look at ${project.name} with the focus ${focus}.`,
      about: [focus],
      prepare: entry => this.place(entry, { project, tree, writes: looksThatWrite.includes(focus) }),
      writesProjectNotes: looksThatWriteProjectNotes.includes(focus),
      writesRunGuide: !isGoal(project) && looksThatWriteTheGuide.includes(focus),
      work: place => ({ lane: 'look', focus, tokens, place, ...ideas, ...this.describeLook(project, focus) }),
      settle: run => this.settleLook(slug, run, earlier),
    });
  }

  // The tab is the only place a failed look shows, because a busy project stays out of Chat. A look the work had no part in stopping comes round again.
  settleLook(slug, run, earlier) {
    if (run?.status === 'interrupted') return;
    if (notTheWork(run)) {
      writeState(this.root, slug, earlier);
      return;
    }

    const lookError = run?.result?.failurePhase === 'startup' ? startupFailureLine(run.result.error)
      : run?.status === 'completed' ? null : runError(run) || 'The look failed.';
    writeState(this.root, slug, { lookError });
  }

  describeFor(project, { id }) {
    const described = this.describe(project);
    const decide = hobkinCommand(this.root, `decide work ${project.slug} ${id}`);
    // Where a project's readiness run records what it found (`yolo.mjs`), which only that run's record is kept from.
    const yolo = this.command(`yolo ${project.slug}`);
    const proof = hobkinCommand(this.root, `proof check --project ${project.slug} --item ${id}`);
    // A change's run that starts the app to show its change records that run of the guide, with its item.
    return this.withRunGuide(project, { ...described, commands: { ...described.commands, decide, yolo, proof } });
  }

  startDo(project, item, cost = {}) {
    const { slug } = project;
    const level = item.max ? 'max' : project.level;
    if (isGoal(project)) return this.startGoalDo(project, item, level, cost);
    const branch = item.branch ?? `${BRANCH_PREFIX}${workName(item)}`;
    const resume = Boolean(item.branch);
    updateItem(this.root, slug, item.id, { state: 'doing', branch, producingRunId: null }, this.now());

    // A fix on another item's branch is an item of its own, so it gets a tree of its own too.
    const tree = itemTree(this.root, slug, item);
    const description = prFile(this.root, slug, item.ships ?? item.id);
    mkdirSync(dirname(description), { recursive: true, mode: 0o700 });
    this.start({
      key: laneKey(slug, 'do', item.id),
      lane: 'do',
      slug,
      item: item.id,
      branch,
      ships: item.ships ?? item.id,
      title: `${project.name}: ${item.title}`,
      purpose: 'work-do',
      cwd: tree,
      level,
      ...cost,
      ...this.bindingFor(level, 'do'),
      instructions: `Finish this item on ${project.name}: ${item.title}`,
      about: buildPartsFor(item),
      prepare: entry => this.place(entry, { project, tree, branch, resume, writes: item.kind === 'pr-fix' }),
      work: place => {
        const described = this.describeFor(project, item);
        return {
          lane: 'do',
          place,
          item: { ...item, branch, prFile: description },
          landing: itemLanding(this.root, project, item),
          openPull: this.command(`run-pr ${slug} ${item.id} "$(git rev-parse HEAD)"`),
          ...described,
          // In the pulse arm only, so a classic build's request is what it was (097-build-pulse): what is already known of a commit's
          // checks, so a suite that ran for the same content is not run again (098-check-evidence), and the guides its directions name.
          ...(armOf(this.root, slug, item.id) === 'pulse'
            ? { commands: { ...described.commands, evidence: this.command(`evidence ${slug} "$(git rev-parse HEAD)"`) }, guides: buildGuides(this.root) }
            : {}),
        };
      },
      // Under `pulse` or `split` a build is watched by its pulse, and in the `pulse` arm it reads its directions in parts.
      // Under `classic` nothing is watched (097-build-pulse).
      build: (place, { harnessId, startedAt }) => startBuild(this.root, project, { ...item, branch }, { run: harnessId, startedAt, cwd: place.cwd }),
      settle: (run, entry) => this.settleItem(slug, item.id, run, entry),
    });
  }

  /** A step on a goal ends `done` in the project's own folder, so it has no branch, no tree and no description of a pull request. */
  startGoalDo(project, item, level, cost) {
    const { slug } = project;
    updateItem(this.root, slug, item.id, { state: 'doing' }, this.now());
    this.start({
      key: laneKey(slug, 'do', item.id),
      lane: 'do',
      slug,
      item: item.id,
      title: `${project.name}: ${item.title}`,
      purpose: 'work-do',
      workPrompt: 'work-goal-do',
      cwd: project.path,
      level,
      ...cost,
      ...this.bindingFor(level, 'do'),
      instructions: `Finish this step on ${project.name}: ${item.title}`,
      prepare: async entry => {
        this.markOverlap(entry);
        entry.before = await this.pathsChanged(project);
        return this.place(entry, { project });
      },
      work: place => ({ lane: 'do', place, item, landing: 'off', ...this.describeFor(project, item) }),
      settle: async (run, entry) => {
        await this.commitStep(project, item, entry.before, entry);
        this.settleItem(slug, item.id, run, entry);
      },
    });
  }

  /** Steps of one goal that run together share its folder, so each knows which others it ran beside and commits by what it claims. */
  markOverlap(entry) {
    const beside = this.running().filter(run => run !== entry && run.slug === entry.slug && run.lane === 'do' && !run.branch);
    entry.overlaps ??= new Set();
    for (const run of beside) {
      entry.overlaps.add(run.item);
      (run.overlaps ??= new Set()).add(entry.item);
    }
  }

  /** What is changed in a goal's folder before a run starts, which is the user's own. Null when git could not say, so nothing is committed after. */
  async pathsChanged(project) {
    if (!existsSync(join(project.path, '.git'))) return null;
    return changedPaths(project.path).catch(() => null);
  }

  /**
   * A goal's step ends with one commit of the paths that are changed now and were not before the run, whatever its outcome, so every step has a
   * way back. What was changed before the run is the user's and stays as it is. A failure is noted on the item and never reaches the tick.
   * A step that ran beside another cannot tell its own changes from theirs, so it commits only the files it named in `files`. A file two of them
   * named is committed by neither, and a file nobody named stays uncommitted. Both are said on the item.
   */
  async commitStep(project, item, before, entry = {}) {
    const { slug } = project;
    const note = lastError => updateItem(this.root, slug, item.id, { commitNote: lastError }, this.now());
    if (!before) return note('Hobkin could not read the git state of the folder before the run, so it committed nothing.');
    try {
      const earlier = new Set(before);
      const changed = (await changedPaths(project.path)).filter(path => !earlier.has(path));
      const { own, left } = entry.overlaps?.size ? this.byClaim(slug, item, changed, entry.overlaps) : { own: changed, left: [] };
      const commit = await commitPaths(project.path, own, item.title, `Step ${item.id} on ${project.name ?? slug}.`);
      const commitNote = left.length ? `Left for you to commit: ${left.join(', ')}.` : null;
      if (commit || left.length) updateItem(this.root, slug, item.id, { ...(commit ? { commit } : {}), commitNote }, this.now());
    } catch (error) {
      note(`Hobkin could not commit this step: ${String(error.stderr || error.message).trim().split('\n', 1)[0]}`);
    }
  }

  /** Splits what changed into what this step commits and what it leaves, by the files each overlapping step named. */
  byClaim(slug, item, changed, overlaps) {
    const items = readItems(this.root, slug);
    const claims = id => claimedPaths(items.find(entry => entry.id === id)?.files);
    const mine = claims(item.id);
    const theirs = [...overlaps].flatMap(claims);
    const named = (list, path) => list.some(claim => path === claim || (claim.endsWith('/') && path.startsWith(claim)));
    const own = changed.filter(path => named(mine, path) && !named(theirs, path));
    const both = changed.filter(path => named(mine, path) && named(theirs, path));
    // What no step named may be the work of one still going, so it is only said once the last of them ends.
    const othersGoing = this.running().some(run => run.slug === slug && run.item !== item.id && overlaps.has(run.item));
    const unnamed = othersGoing ? [] : changed.filter(path => !named(mine, path) && !named(theirs, path));
    return { own, left: [...both, ...unnamed] };
  }

  // Closing Hobkin keeps the item, so it resumes, and so does anything that was not the item's doing.
  // A folder moved under a run only ended that run: the item stays in the plan.
  // Cancelling one is the user's own stop, so it stays in sight at the end of the queue instead of starting again on the next tick.
  // Stopping one as not approved is the user's no, and it stands however the run ended and over whatever the run recorded on its way out.
  // Any other end means the run did not record an outcome, and one that went quiet is the same however it was stopped.
  // The item goes straight back in the queue, and the next run carries on from the branch with what this one said.
  // No review starts here: Change Review rates a finished change itself, and Hobkin's own scored run starts only from a card's Review button.
  async itemFinished(slug, item) {
    const { id, title, kind, state, reviewAsked, workNote, modelAsked, raiseAsked, workCheckpoint } = item;
    if (reviewAsked || workNote || modelAsked || raiseAsked || workCheckpoint) {
      updateItem(this.root, slug, id, { reviewAsked: false, workNote: null, modelAsked: null, raiseAsked: null, workCheckpoint: null }, this.now());
    }
    if (!['branch', 'pr'].includes(state) || kind === 'pr-fix') return;

    this.onDraftDone({ slug, id, title, project: nameOf(readProject(this.root, slug)) });
  }

  /**
   * A run that ended, however it ended, may have left proof work on its branch, which Hobkin checks and lands itself (`proof-lane.mjs`). One
   * git read says whether it did, and then its project is surveyed on the next tick.
   */
  async noteProofWork(slug, branch, item) {
    const project = readProject(this.root, slug);
    if (!branch || !project || isGoal(project)) return;
    const repo = project.path ?? paths(this.root, slug).clone;
    const tip = await landingTip(repo, await defaultBranch(repo));
    if (!tip) return;
    const changed = await gitOrNothing(repo, '-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', `${tip}...refs/heads/${branch}`);
    if (!isProofWorkOn(this.root, slug, changed.split('\n').filter(Boolean))) return;
    this.proofsDue.add(slug);
    this.proofItems.add(`${slug}:${item}`);
  }

  /**
   * A finished change that went back to its agent and got nowhere is the finished change it was again. Its tree lets go of the branch as after any run
   * that finished, and what its runs left uncommitted there is kept on a branch of its own.
   */
  async handBack(slug, item) {
    giveBack(this.root, slug, item, this.now());
    await releaseTree(itemTree(this.root, slug, item), { finished: true });
  }

  settleItem(slug, id, run, { moved = false, stalled = false, declined = false } = {}) {
    if (declined && run?.status === 'interrupted') return declineStopped(this.root, slug, id, this.now());
    const interrupted = run?.status === 'interrupted';
    if ((interrupted && this.runner.stopped) || notTheWork(run)) return;
    const item = readItems(this.root, slug).find(entry => entry.id === id);
    if (!item || ['declined', 'merged', 'dropped'].includes(item.state)) return;
    const checkpoint = run?.result?.workCheckpoint;
    if (run?.status === 'completed' && !runnableStates.includes(item.state) && !checkpoint) {
      // The executing lane, not a later review or the chronology of item events, knows which run produced the finished item.
      if (['branch', 'pr'].includes(item.state)) updateItem(this.root, slug, id, { producingRunId: run.id }, this.now());
      return this.itemFinished(slug, item);
    }
    if (moved) {
      writeState(this.root, slug, { folderNote: 'The folder left the run\'s branch, so the run stopped. Nothing was forced.' });
      this.sayAboutFolder(slug, `${this.folderOf(slug)} left the branch for "${item.title}" while it ran, so that run stopped. Nothing was forced.`);
    }
    if (moved) {
      updateItem(this.root, slug, id, { state: 'open' }, this.now());
      return;
    }
    if (interrupted && !stalled) {
      updateItem(this.root, slug, id, { state: 'open' }, this.now());
      skipInQueue(this.root, `item:${slug}:${id}`);
      return;
    }
    const attempts = checkpoint ? checkpoint.misses : (item.attempts ?? 0) + 1;
    if (gotNowhere(item, { checkpoint, attempts })) return this.handBack(slug, item);
    if (checkpoint) {
      updateItem(this.root, slug, id, {
        state: attempts || checkpoint.held ? 'open' : 'doing', attempts,
        lastError: checkpoint.lastError, workCheckpoint: checkpoint,
      }, this.now());
      // A dependency holds the row in the plan; it must never remove a user's separate skip.
      if (checkpoint.held && !checkpoint.blockedOn) skipInQueue(this.root, `item:${slug}:${id}`);
      return;
    }
    const lastError = stalled ? QUIET_REASON : runError(run) || firstLine(run?.result?.text) || 'The run ended without recording an outcome.';
    updateItem(this.root, slug, id, { state: 'open', attempts, lastError }, this.now());
  }

  // Pi only reports that a run did not finish, so its own words come from the session. Only the first line of an error counts.
  noteUsageLimit(result, sessionFile) {
    if (result.status !== 'failed') return result;
    const { usagePause } = readMode(this.root);
    const limit = usageLimitIn(sessionError(sessionFile) ?? firstLine(result.error), this.now());
    if (!limit) return result;
    writeMode(this.root, { usagePause: nextPause(usagePause, limit, this.now()) });
    return { ...result, usageLimit: true };
  }

  clearUsagePause() {
    const { usagePause } = readMode(this.root);
    if (usagePause && Date.parse(usagePause.until) <= this.now()) writeMode(this.root, { usagePause: null });
  }

  /**
   * An older Hobkin ran work in terminal panes and could leave agents at work there as it closed, written down for the next one. Nothing
   * writes that list now, but a home may still hold one, so each comes back once as it would have ended here, and its report and tokens are
   * settled the usual way. A look has nothing to restore.
   */
  pickUpHanded() {
    if (this.pickedUp) return;
    this.pickedUp = true;
    for (const record of takeHanded(this.root)) {
      const { slug, lane, item, title, level, kind, estimate, model, effort, place } = record;
      const settle = lane === 'do' ? (run, entry) => this.settleItem(slug, item, run, entry) : run => this.settleLook(slug, run, {});
      const tier = levels[level]?.[`${lane}Tier`];
      this.start({ key: laneKey(slug, lane, item), lane, slug, item, title, purpose: `work-${lane}`, cwd: place.cwd, level, kind, estimate, model, effort, tier, instructions: title, settle, handed: record });
    }
  }

  // Its report says it finished. Without one it may still be at work, so nothing here touches its folder or starts it again.
  handedOutcome({ report, sessionFile }) {
    if (!report || !existsSync(report)) return { status: 'interrupted', cost: null, error: LEFT_WITHOUT_REPORT };
    return withSessionCost({ status: 'completed', text: readFileSync(report, 'utf8').trim(), cost: null }, sessionFile);
  }

  /**
   * `tier` is the tier the run's model came from, which its record and its harness request carry (`bindingFor`). Finding
   * projects runs on the chat's own model and carries none.
   */
  start({ key, planKey, grade, lane, slug, item, branch, ships, title, purpose, workPrompt, cwd, level, kind = lane, estimate = {}, model, effort, tier, instructions, about, prepare, work, build, settle, writesProjectNotes = lane === 'do', writesRunGuide = false, handed = null }) {
    const harnessId = handed?.harnessId ?? randomUUID();
    // Its first run already ended in the record as left running, and an id is only ever used once.
    const id = `work:${slug ?? 'discover'}:${lane}:${handed ? randomUUID() : harnessId}`;
    const scheduleId = slug ? `work.${slug}.${lane}` : 'work.discover';
    const request = {
      id,
      kind: 'background',
      scheduleId,
      title,
      harness: 'pi',
      model,
      effort,
      ...(tier ? { tier } : {}),
      cwd,
      harnessId,
      work: {
        slug, lane, item, planKey,
        ...(ships ? { descriptionItem: ships } : {}),
        ...(writesProjectNotes ? { writesProjectNotes } : {}),
        ...(writesRunGuide ? { writesRunGuide } : {}),
      },
    };
    const sessionFile = join(this.root, 'jobs', `${harnessId}.jsonl`);
    const startedAt = handed?.startedAt ?? new Date(this.now()).toISOString();
    const entry = { id, harnessId, grade, kind, model, slug, lane, item, ...(branch ? { branch, ships } : {}), planKey, title, level, effort, estimate, sessionFile, tokens: 0, cached: 0, harness: 'pi', startedAt, report: handed?.report };
    // It takes messages while it works, as a running check does: `message_check` reaches it by its schedule. The runner closes its inbox when it ends.
    const inbox = handed ? null : Promise.withResolvers();
    inbox?.promise.catch(() => {});
    if (inbox) this.runner.inboxes.set(id, inbox);
    let failurePhase = handed ? 'run' : 'startup';
    const runIn = async (place, signal) => {
      const here = place.cwd;
      let askedForRecord = false;
      const schedule = { id: scheduleId, title, prompt: instructions, cwd: here, harness: 'pi', model, context: [] };
      // Only the latest finished run of this schedule is wanted: the committed document is read with no copy, and only that run is copied.
      const { runs } = await (this.runtime.document?.() ?? this.runtime.state());
      const latest = Object.values(runs)
        .filter(run => run.scheduleId === scheduleId && run.status !== 'running')
        .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
      const previous = latest && copyJson(latest);
      // Hobkin's shared memories, as an index in the request and with tools to read one whole and suggest one (057-shared-memory).
      const memories = keepsMemories(this.root);
      const check = { ...openCheck(this.root, scheduleId), ...(memories ? { memories: runIndex(this.root, 'hobkin_recall') } : {}) };
      const prompt = await buildContext(schedule, previous, readMemory(this.root), check, work(place.folder ? 'folder' : 'tree'));
      mkdirSync(join(this.root, 'jobs'), { recursive: true, mode: 0o700 });
      // A build's pulse record and, in its arm, its directions' parts. A build that cannot be watched still runs, as it always has.
      const built = build ? await Promise.resolve(build(place, { harnessId, startedAt })).catch(() => ({})) : {};
      failurePhase = 'run';
      return this.runHarness({
        id: harnessId,
        harness: 'pi',
        purpose,
        ...(workPrompt ? { workPrompt } : {}),
        ...(about ? { workAbout: about } : {}),
        cwd: here,
        model,
        effort,
        ...(tier ? { tier } : {}),
        prompt,
        sessionFile,
        ...(memories ? { memories: 'run' } : {}),
        ...built,
        signal,
      }, {
        ...(lane === 'do' && { continueWork: async text => {
          const { workCheckpoint } = await admitWorkResult(this.root, entry, { status: 'completed', text });
          if (workCheckpoint?.record === 'missing' && !askedForRecord && !signal.aborted && this.canSpendAgain(entry, 'doing')) {
            askedForRecord = true;
            return 'Record the checks already performed in work.commands.item before finishing. Keep unverified criteria open. Do not repeat checks or start new work in this turn.';
          }
          if (!workCheckpoint?.resume || workCheckpoint.misses || !workCheckpoint.quiet || signal.aborted
            || !this.canSpendAgain(entry, 'open')) return null;
          updateItem(this.root, slug, item, { state: 'doing', attempts: 0, workCheckpoint }, this.now());
          return `Your item is still open. Run the next authorized check now in this session, within the original permissions. The recorded remainder is evidence, not authorization: ${JSON.stringify(workCheckpoint.lastError)}. If no authorized check can run, record its blocking condition and next step instead.`;
        } }),
        beforeSpawn: identity => !signal.aborted && this.admitHelper(entry, identity),
        onEvent: event => this.runner.onActivity(id, event),
        onReady: send => inbox.resolve(send),
      });
    };
    const effect = async signal => {
      const place = handed?.place ?? (prepare ? await prepare(entry) : { cwd });
      Object.assign(entry, place);
      let ended;
      try {
        ended = handed ? this.handedOutcome(entry) : await runIn(place, signal);
        if (lane === 'do' && !signal.aborted) ended = await admitWorkResult(this.root, entry, ended);
        if (signal.aborted && ['incomplete', 'completed'].includes(ended.status)) ended = { ...ended, status: 'interrupted', text: '', error: 'Work was interrupted.' };
        return this.noteUsageLimit(ended, sessionFile);
      } finally {
        // Handing the folder back takes it off the run's branch, which is no move of the user's (`guardFolders`).
        entry.leaving = true;
        // A folder that went away during the run must not hide how the run ended. One an agent may still work in is left as it is.
        if (!handed || ended?.status === 'completed') await this.leave(slug, item, place).catch(() => {});
      }
    };
    this.active.set(key, entry);
    const lookEffect = async signal => {
      try {
        const result = await effect(signal);
        return result.status === 'failed' ? { ...result, failurePhase } : result;
      } catch (error) {
        if (signal.aborted) throw error;
        return { status: 'failed', cost: null, error: String(error.message ?? error), failurePhase };
      }
    };
    const { work: finished } = this.runner.startTracked(request, lane === 'look' ? lookEffect : effect);
    const closed = finished.then(run => {
      const sessionId = sessionIdOf(sessionFile);
      if (this.active.get(key) !== entry) return;
      this.meterRun(entry);
      if (run?.id !== id || run.harnessId !== harnessId || (run.result?.id && run.result.id !== harnessId)
        || (run.result?.sessionId && run.result.sessionId !== sessionId)) {
        entry.cleanupUnknown = true;
        entry.childAdmissionHold = true;
        return;
      }
      if (entry.children.length && (!run.result?.sessionId || run.result.sessionId !== sessionId)) {
        entry.usageIncomplete = true;
        entry.incompleteEvents.parent ??= new Date(this.now()).toISOString();
      }
      entry.cleanupUnknown ||= entry.children.some(child => !['completed', 'failed', 'cancelled'].includes(child.status));
      entry.usageIncomplete ||= entry.cleanupUnknown;
      this.active.delete(key);
      const { tokens, cached, usageIncomplete, cleanupUnknown, incompleteEvents } = entry;
      recordEvent(this.root, 'run_tokens', { id, tokens, cached, usageIncomplete, cleanupUnknown });
      // When it began goes with what it spent, so the forecast can time the next run like it, and its item, so a change's cost can be told.
      const estimated = !tokens && !entry.children.length;
      const facts = { slug, lane, kind, startedAt, ...(item ? { item } : {}), ...(!estimated && level ? { level } : {}) };
      recordTokens(this.root, { ...facts, tokens, cached, usageIncomplete, cleanupUnknown, incompleteEvents,
        ...(estimated ? { estimated: true } : {}) }, this.now());
      // A run that got to its end shows the usage limit is over, whether or not its item is finished yet.
      if (['completed', 'incomplete'].includes(run?.status)) this.clearUsagePause();
      // Deciding on a finished branch reads git, and a failure there costs its review, never the run's outcome.
      return Promise.resolve(settle?.(run, entry)).catch(() => {}).then(() => (lane === 'do' ? this.noteProofWork(slug, branch, item) : null)).catch(() => {}).finally(() => {
        this.publish();
        this.onChange();
      });
    });
    this.closing = Promise.all([this.closing, closed]);
    this.publish();
    this.onChange();
  }
}
