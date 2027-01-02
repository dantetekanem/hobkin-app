import { staleChat } from './chat-send-native.mjs';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { copyJson } from './file-version.mjs';
import { hobkinCommand } from './work/chat.mjs';
import { changeSchedule, loadSchedules, scheduleDate, scheduleTimes } from './schedules.mjs';
import { runHarness as defaultRunHarness } from './harnesses.mjs';
import { isTurnRunId } from './hobkin-ids.mjs';
import { buildContext } from './context.mjs';
import { answerRoutineAlert, routineAlertDispositions } from './routine-alert-feedback.mjs';
import { completedQuietReceipt, deletedReportIds, isQuietRun, reportText, reportTriage, runOutcomeText } from './reports.mjs';
import { readMemory } from './memory.mjs';
import { keepsMemories, runIndex } from './memories.mjs';
import { formatMemoryTreeSummary } from './memory-tree.mjs';
import { imagesProblem } from './paste-image.mjs';
import { checkHold, keepOnceFile, openCheck, scheduleDefinition } from './checks.mjs';
import { MOST_CONCURRENCY } from './config.mjs';
import { hasSchedule, loadWorkflows, switchWorkflow } from './workflows.mjs';
import { directionsPath, profileDirections } from './directions.mjs';
import { contextFileIn } from './resource-catalog.mjs';

import { annualSlots } from './annual.mjs';

const realOrSame = path => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * A routine that works in the data root has AGENTS.md there from Pi, which reads the context file of the folder a run
 * works in (`contextFileIn` names the one Pi takes). Its request then carries only the line about the user in front of
 * the directions, so AGENTS.md is not sent twice.
 */
const directionsFromPi = (root, cwd) => (realOrSame(cwd) === realOrSame(root) && contextFileIn(root) === directionsPath(root)
  ? { directions: profileDirections(root) }
  : {});

function partsAt(formatter, time) {
  return Object.fromEntries(formatter.formatToParts(time)
    .filter(part => part.type !== 'literal')
    .map(part => [part.type, Number(part.value)]));
}

function utc(parts) {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour ?? 0, parts.minute ?? 0);
}

// The scheduler asks every routine for its times each second. A formatter is made once per time zone, the clock is read once per zone and
// minute, and a wall time's instant once per zone, date and time: each is the same pure answer every time it is asked.
const formatters = new Map();
const clocks = new Map();
const instants = new Map();
const MOST_KEPT = 4096;
/** Longest steering/follow-up note accepted by default (`messageCheck`), matching `HOBKIN_MESSAGE_MAX`. */
export const MESSAGE_CHECK_MAX = 32768;
const keep = (kept, key, value) => {
  if (kept.size >= MOST_KEPT) kept.clear();
  kept.set(key, value);
  return value;
};

function calendarFormatter(timeZone) {
  const known = formatters.get(timeZone);
  if (known) return known;

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return keep(formatters, timeZone, formatter);
}

/** The wall clock in `timeZone` at `time`, to the minute, as `partsAt` gives it. Frozen, since every caller in that minute gets it. */
function clockAt(timeZone, formatter, time) {
  const key = `${timeZone}\0${Math.floor(time / 60000)}`;
  return clocks.get(key) ?? keep(clocks, key, Object.freeze(partsAt(formatter, time)));
}

function matchesDate(schedule, date) {
  const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
  return schedule.cadence === 'daily'
    || (schedule.cadence === 'once' && schedule.date === `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`)
    || (schedule.cadence === 'weekly' && [schedule.weekday].flat().includes(weekday))
    || (schedule.cadence === 'monthly' && schedule.day === date.day);
}

/** The first instant whose wall time in the formatter's zone is `at` on `date`, or Infinity when the zone skips that time. */
function wallInstant(formatter, date, at) {
  const [hour, minute] = at.split(':').map(Number);
  const target = utc({ ...date, hour, minute });
  const matches = [];
  // Sample both sides of a timezone transition, then verify candidate wall times exactly.
  for (let offset = -36; offset <= 36; offset += 6) {
    const probe = target + offset * 3600000;
    const candidate = target - (utc(partsAt(formatter, probe)) - probe);
    const local = partsAt(formatter, candidate);
    if (local.year === date.year && local.month === date.month && local.day === date.day
      && local.hour === hour && local.minute === minute) matches.push(candidate);
  }
  return Math.min(...matches);
}

function occurrenceAt(schedule, formatter, date, at) {
  const key = `${schedule.timezone}\0${date.year}-${date.month}-${date.day}\0${at}`;
  const due = instants.get(key) ?? keep(instants, key, wallInstant(formatter, date, at));
  if (!Number.isFinite(due)) return null;
  const localDate = `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
  // A workflow's id has a slash, which a run's id may not (`<integration>/<name>`), and no routine's id has a colon.
  const id = `${schedule.id.replaceAll('/', ':')}:${localDate}${Array.isArray(schedule.at) || schedule.window ? `:${at}` : ''}`;
  return { id, scheduledAt: new Date(due).toISOString(), localDate };
}

function occasions(schedule, instant, runs, notBefore, years) {
  const formatter = calendarFormatter(schedule.timezone);
  const today = clockAt(schedule.timezone, formatter, instant);
  return annualSlots(schedule, today, runs, notBefore, date => occurrenceAt(schedule, formatter, date, schedule.at), years);
}

/** Only the latest due time today is eligible; older missed checks are never replayed. A once file keeps its date eligible however late. */
export function dueOccurrence(schedule, now = new Date(), { notBefore = null, runs = [] } = {}) {
  if (!schedule.enabled) return null;
  const instant = new Date(now).getTime();
  if (!Number.isFinite(instant)) throw Error('Invalid scheduler time');
  if (schedule.cadence === 'annual') return occasions(schedule, instant, runs, notBefore, 1).find(slot => Date.parse(slot.scheduledAt) <= instant) ?? null;
  const formatter = calendarFormatter(schedule.timezone);
  const once = schedule.cadence === 'once';
  const today = once ? scheduleDate(schedule.date) : clockAt(schedule.timezone, formatter, instant);
  if (!matchesDate(schedule, today)) return null;
  const localTime = `${String(today.hour).padStart(2, '0')}:${String(today.minute).padStart(2, '0')}`;
  if (!once && schedule.window && localTime > schedule.window.end) return null;
  const notBeforeMs = notBefore == null ? null : Date.parse(notBefore);
  for (const at of scheduleTimes(schedule).reverse()) {
    const occurrence = occurrenceAt(schedule, formatter, today, at);
    if (!occurrence || Date.parse(occurrence.scheduledAt) > instant) continue;
    return notBeforeMs != null && Date.parse(occurrence.scheduledAt) <= notBeforeMs ? null : occurrence;
  }
  return null;
}

export function nextOccurrence(schedule, now = new Date(), { runs = [], notBefore = null } = {}) {
  if (!schedule.enabled) return null;
  if (schedule.cadence === 'annual') return occasions(schedule, new Date(now).getTime(), runs, notBefore, 10)[0] ?? null;
  const admittedIds = new Set();
  const admittedTimes = new Set();
  for (const run of runs) {
    admittedIds.add(run.id);
    if (run.scheduleId === schedule.id) admittedTimes.add(run.scheduledAt);
  }
  const admitted = occurrence => admittedIds.has(occurrence.id) || admittedTimes.has(occurrence.scheduledAt);
  const due = dueOccurrence(schedule, now, { notBefore });
  if (due && !admitted(due)) return due;
  const boundary = Math.max(new Date(now).getTime(), notBefore == null ? 0 : Date.parse(notBefore));
  const formatter = calendarFormatter(schedule.timezone);
  const today = clockAt(schedule.timezone, formatter, boundary);
  const midnight = Date.UTC(today.year, today.month - 1, today.day);
  const once = schedule.cadence === 'once';
  const onceDate = once ? scheduleDate(schedule.date) : null;
  const times = scheduleTimes(schedule);
  // Two months cover the longest gap between valid monthly dates (for example, the 31st).
  for (let offset = 0; offset <= (once ? 0 : 62); offset++) {
    const day = new Date(midnight + offset * 86400000);
    const date = once ? onceDate
      : { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate() };
    if (!matchesDate(schedule, date)) continue;
    for (const at of times) {
      const occurrence = occurrenceAt(schedule, formatter, date, at);
      if (occurrence && Date.parse(occurrence.scheduledAt) > boundary && !admitted(occurrence)) return occurrence;
    }
  }
  return null;
}

/** Nothing before the home began, or before the routine was last turned on, is ever due. */
const notBeforeFor = (schedule, config) => [config.initializedAt, schedule.enabledAt].filter(Boolean)
  .reduce((latest, value) => (Date.parse(value) > Date.parse(latest) ? value : latest));

// Only an explicit first-line instruction opts a recurring check into deletion. A completed run alone
// says nothing about the case, and a marker copied from a source or an earlier report cannot finish it.
function completionMarkerFor(schedule) {
  if (!schedule.enabled || schedule.integration || schedule.cadence === 'once' || !/^Delete routine when:[ \t]+\S/.test(schedule.prompt)) return;
  return `hobkin-complete:${randomUUID()}`;
}

function hasCompletionReport(run) {
  if (run?.status !== 'completed' || run.result?.noModel || run.result?.error || isQuietRun(run)) return false;
  const triage = reportTriage(run);
  return triage?.level === 'useful' && !triage.next;
}

/** A once file is finished when its latest time has run and no later one is left. */
const isFinishedOnce = (schedule, runs, now, notBefore) => {
  if (schedule.cadence !== 'once' || !schedule.enabled) return false;
  if (runs.some(run => run.status === 'running') || nextOccurrence(schedule, now, { runs, notBefore })) return false;

  const latest = dueOccurrence(schedule, now, { notBefore });
  return Boolean(latest) && runs.some(run => run.scheduledAt === latest.scheduledAt);
};

/** The run that started a hold names it: a retry that fails leaves it standing, and only a working run or a schedule edit ends it. */
const holdStart = (schedule, runs) => {
  const finished = runs.filter(run => run.finishedAt).toSorted((a, b) => a.finishedAt.localeCompare(b.finishedAt));
  let start = finished.length - 1;
  // No wait has run out at time zero, so this asks only whether the streak stands.
  while (checkHold(schedule, finished.slice(0, start), 0)) start--;
  return finished[start];
};

// The run index is the same object until a commit, so what is worked out from it alone is worked out once per commit. A runtime
// without an index gives a new copy of its state each time, which is worked out each time, as before.
const routineRuns = new WeakMap();
const runningChecks = new WeakMap();

/** Each routine's runs, in the index's order, frozen. */
function runsOfRoutines(index) {
  if (!routineRuns.has(index)) {
    const groups = new Map();
    for (const run of Object.values(index.runs)) {
      if (!groups.has(run.scheduleId)) groups.set(run.scheduleId, []);
      groups.get(run.scheduleId).push(run);
    }
    for (const runs of groups.values()) Object.freeze(runs);
    routineRuns.set(index, groups);
  }
  return routineRuns.get(index);
}
const runsOfRoutine = (index, id) => runsOfRoutines(index).get(id) ?? [];

/** How many ordinary checks are running: background runs that are neither Work's nor a durable Hobkin's. */
function runningCheckCount(index) {
  if (!runningChecks.has(index)) {
    const running = Object.values(index.runs).filter(run => run.kind === 'background' && run.status === 'running' && !run.work && !run.hobkin);
    runningChecks.set(index, running.length);
  }
  return runningChecks.get(index);
}

const noteUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// What a workflow's start hands its run, as JSON, at most this big.
const MOST_INPUT_BYTES = 32768;
const notQueued = message => Object.assign(Error(message), { notQueued: true });
// How the user's message waits for a running check's turn, as Pi's keys queue it (`runHarness`'s inbox).
const MESSAGE_QUEUES = ['steer', 'follow-up', 'interrupt'];
// What a living job last said, as the main agent hears it, at most this long.
const LONGEST_SAID = 4000;

export class HobkinRunner {
  pendingNotes = new Map();
  receivedNotes = new Map();
  #shownSteeringReceipts = null;
  // Active routine browser grants owned strictly by admitted non-workflow schedule runs.
  #routineBrowsers = new Map();
  #routineBrowserTokens = new Map();
  // Only window notes Pi actually admitted, consumed at the next idle handoff for that session job.
  latestJobNotes = new Map();

  /**
   * `workflows`, when given, says which folders of workflows the host's integrations have (`workflows.mjs`,
   * 065-integration-drops): they run beside the routines, and are only ever read. `onIdleChange` hears a living job go
   * idle or start a turn again, so the window can say which.
   */
  constructor({ runtime, root, config, now = () => new Date(), runHarness = defaultRunHarness, compatibilityDue = null, compatibility = null, onActivity = () => {}, onTick = () => {}, onIdleChange = () => {}, onConfirmDue = null, workflows = null }) {
    if (!Number.isInteger(config.concurrency) || config.concurrency < 1 || config.concurrency > MOST_CONCURRENCY) throw Error(`concurrency must be 1–${MOST_CONCURRENCY}`);
    if (!Number.isFinite(new Date(config.initializedAt).getTime())) throw Error('Invalid scheduler configuration bounds');
    Object.assign(this, { runtime, root, config, now, runHarness, compatibilityDue, compatibility, onTick, onIdleChange, onConfirmDue, workflows });
    this.onActivity = (id, event) => {
      try {
        this.receiveNote(id, event);
        onActivity(id, event);
      } catch {
        // Activity previews are best-effort and cannot fail scheduled work.
      }
    };
    this.loaded = { schedules: [], errors: [], counts: { daily: 0, weekly: 0, monthly: 0, once: 0 } };
    this.jobs = new Map();
    this.inboxes = new Map();
    // Jobs that live until their agent says they are done and sit idle between turns, by run id: their title, the
    // routine id a message reaches them on, when their turn ended, what they said then, and whether the main agent heard it.
    this.idle = new Map();
    this.legacySessions = new Set();
    this.stopped = false;
    this.lastError = null;
  }

  start({ intervalMs = 1000 } = {}) {
    if (!Number.isInteger(intervalMs) || intervalMs < 100) throw Error('intervalMs must be at least 100');
    if (this.stopped) throw Error('Runner has stopped');
    if (!this.timer) {
      const tick = () => {
        void this.tick().catch(error => { this.lastError = error.message; });
      };
      this.timer = setInterval(tick, intervalMs);
      this.timer.unref();
      tick();
    }
    return this;
  }

  tick() {
    if (this.stopped) return Promise.resolve();
    if (!this.ticking) this.ticking = this.serialize(() => this.performTick()).finally(() => { this.ticking = null; });
    return this.ticking;
  }

  /** The routines, and after them every workflow of the host's integrations. Without workflows, the routines alone. */
  loadAll() {
    const routines = loadSchedules(this.root);
    if (!this.workflows) return routines;
    const background = this.config.background ?? {};
    const defaults = { model: background.model ?? null, effort: background.effort, cwd: background.cwd ?? this.config.main?.cwd };
    const flows = loadWorkflows(this.root, this.workflows(), defaults, new Date(this.now()).getTime());
    return { ...routines, schedules: [...routines.schedules, ...flows.schedules], errors: [...routines.errors, ...flows.errors] };
  }

  /**
   * Starts every routine, reminder and workflow whose time has come. None of them waits for a place: several due at the
   * same time all start then, however many already work (the user, 2026-11-27: "they cant run all 3 at 10am ... this
   * should be supported, we just need to spawn more agents"). `concurrency` holds back only a run that was asked for
   * (`trigger`, `startWorkflow`, a `hobkin session` job), and a routine's run counts toward it while it works.
   */
  async performTick() {
    const now = new Date(this.now());
    this.loaded = this.loadAll();
    this.lastError = null;
    const index = await this.runIndex();
    // Every run whole, results and all, is read only for a routine that is due and has not run: its hold and its start
    // weigh them. Read once a tick, as before, so every routine in it sees the same runs.
    let whole = null;
    const wholeState = async () => (whole ??= await this.readDoc());
    for (const schedule of this.loaded.schedules) {
      if (this.stopped) break;
      if (schedule.cadence === 'compatibility') {
        try {
          await this.startCompatibility(schedule, await wholeState(), now);
        } catch (error) {
          this.loaded.errors.push({ path: schedule.path, message: error.message });
        }
        continue;
      }
      // A workflow with no schedule of its own starts only when its integration starts it (`startWorkflow`).
      if (schedule.integration && !hasSchedule(schedule)) continue;
      const own = runsOfRoutine(index, schedule.id);
      const occurrence = schedule.cadence === 'annual'
        ? dueOccurrence(schedule, now, { runs: own, notBefore: notBeforeFor(schedule, this.config) })
        : this.compatibilityDue
        ? this.compatibilityDue(schedule, now, { notBefore: notBeforeFor(schedule, this.config), defaultDue: dueOccurrence })
        : dueOccurrence(schedule, now, { notBefore: notBeforeFor(schedule, this.config) });
      if (!occurrence || index.runs[occurrence.id] || this.jobs.has(occurrence.id)) continue;
      // Keep completed admissions when a setting changes between one time and a list.
      if (schedule.cadence !== 'annual' && own.some(run => run.scheduledAt === occurrence.scheduledAt)) continue;
      if (own.some(run => run.status === 'running')) continue;
      const state = await wholeState();
      if (checkHold(schedule, Object.values(state.runs), now.getTime())) continue;
      if (schedule.confirm) {
        this.onConfirmDue?.(schedule, occurrence);
        continue;
      }
      try {
        await this.startNative(schedule, occurrence, state);
      } catch (error) {
        this.loaded.errors.push({ path: schedule.path, message: error.message });
      }
    }
    await this.retireFinishedOnce(now);
    this.lastTick = now.toISOString();
    await this.onTick();
  }

  /** This comes after dispatch, so a time that was missed gets its run before the file leaves. */
  async retireFinishedOnce(now) {
    if (!this.loaded.counts.once) return;

    // Whether a time has run needs only each run's routine, occurrence and status.
    const index = await this.runIndex();
    for (const schedule of this.loaded.schedules) {
      // A workflow's folder is only read: its once file stays where it is, and stays finished.
      if (schedule.integration) continue;
      const own = runsOfRoutine(index, schedule.id);
      if (!isFinishedOnce(schedule, own, now, notBeforeFor(schedule, this.config))) continue;
      try {
        keepOnceFile(this.root, schedule);
      } catch (error) {
        this.loaded.errors.push({ path: schedule.path, message: error.message });
      }
    }
  }

  /** The committed runtime document when available (read-only), falling back to state() on mock runtimes. */
  readDoc() {
    return typeof this.runtime.document === 'function' ? this.runtime.document() : this.runtime.state();
  }

  /** Every run, to count and match them: the runtime's index, or the whole state from a runtime without one. */
  runIndex() {
    return typeof this.runtime.runIndex === 'function' ? this.runtime.runIndex() : this.readDoc();
  }

  /**
   * How many places are taken, for a run that was asked for and waits for one. Work runs have their own pool, and a
   * durable Hobkin's turn is the user's, so neither takes a place. Nor does a living job while it sits idle between
   * turns (072-jobs-live-until-done). A routine's run at its own time takes one while it works, though it waited for none.
   */
  scheduledJobCount(state) {
    const tracked = [...this.jobs.keys()].filter(id => !id.startsWith('work:') && !isTurnRunId(id) && !this.idle.has(id));
    const idleRunning = [...this.idle.keys()].filter(id => state.runs[id]?.status === 'running').length;
    return Math.max(tracked.length, runningCheckCount(state) - idleRunning);
  }

  /**
   * A living job's turn ended without `hobkin_done`, saying `said`: it sits idle until a turn starts on it again. The folder it works
   * in goes with what it said, so the main agent never takes one project's job for another's.
   */
  jobIdle({ id, title, scheduleId, cwd }, said) {
    const latestUserNote = this.latestJobNotes.get(id);
    this.latestJobNotes.delete(id);
    this.idle.set(id, {
      ...(latestUserNote ? { latestUserNote } : {}),
      title,
      ...(cwd ? { cwd } : {}),
      id,
      routineId: scheduleId,
      since: new Date(this.now()).toISOString(),
      said: String(said ?? '').trim().slice(0, LONGEST_SAID),
      told: false,
    });
    this.onIdleChange();
  }

  /** A turn started on a living job, so it works again. */
  jobWoken(id) {
    if (this.idle.delete(id)) this.onIdleChange();
  }

  /** What living jobs said as their turns ended that the main agent has not heard yet, oldest first. A turn that said nothing tells nobody. */
  idleReplies() {
    return [...this.idle.values()].filter(reply => reply.said && !reply.told)
      .sort((a, b) => a.since.localeCompare(b.since));
  }

  /** A later turn gets a fresh reply object even within the same millisecond. Mark only those we sent. */
  toldIdle(replies) {
    for (const reply of replies) reply.told = true;
  }

  serialize(operation) {
    const work = (this.admission ?? Promise.resolve()).then(operation);
    this.admission = work.catch(() => {});
    return work;
  }

  trigger(scheduleId, requestId, signal) {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      if (this.stopped) throw Error('Runner has stopped');
      this.loaded = this.loadAll();
      // A workflow is its integration's to start (`startWorkflow`), never a routine run by name.
      const native = this.loaded.schedules.filter(item => item.cadence !== 'compatibility' && !item.integration);
      if (!scheduleId) return {
        schedules: native.slice(0, 20).map(({ id, title, enabled }) => ({ id, title, enabled })),
        more: native.length > 20,
      };
      const schedule = native.find(item => item.id === scheduleId);
      if (!schedule) throw Error('Unknown exact native routine ID; list candidates first.');
      const id = `once:${createHash('sha256').update(requestId).digest('hex')}`;
      const state = await this.readDoc();
      if (state.runs[id]) {
        if (state.runs[id].scheduleId !== scheduleId) throw Error('Request ID already belongs to another routine.');
        return { id, status: state.runs[id].status, replay: true };
      }
      // Only the routine’s own approval runs its configured command and supplies the verifier’s receipt.
      if (schedule.confirm) throw Error(`This routine needs its own approval in Action Items: “${schedule.confirm.question}” Answer it when it appears.`);
      const running = Object.values(state.runs).filter(run => run.kind === 'background' && run.status === 'running');
      if (running.some(run => run.scheduleId === scheduleId)) throw Error('Routine is already running.');
      if (this.scheduledJobCount(state) >= this.config.concurrency) throw Error('Background capacity is full.');
      const accepted = Promise.withResolvers();
      const occurrence = { id, requestedAt: new Date(this.now()).toISOString(), trigger: 'manual' };
      const { work } = await this.startNative(schedule, occurrence, state, signal, accepted.resolve);
      return Promise.race([accepted.promise, work.then(() => {
        throw Error(this.lastError ?? 'Dispatch failed before admission.');
      })]).then(() => ({ id, status: 'running' }));
    });
  }

  answerRoutineAlert(answer) {
    return this.serialize(() => this.runtime.change(state => {
      const { schedules } = this.loadAll();
      return answerRoutineAlert(state.runs, schedules, deletedReportIds(this.root), answer, this.now());
    }));
  }

  /** Changes one routine's file between ticks (`changeSchedule`), so the next snapshot already has it. */
  change(scheduleId, change, observedSwitchDefinition) {
    return this.serialize(async () => {
      if (this.stopped) throw Error('Runner has stopped');
      if (Object.hasOwn(change, 'delete')) {
        const state = await this.readDoc();
        if (Object.values(state.runs).some(run => run.scheduleId === scheduleId && run.status === 'running')
          || [...this.jobs.keys()].some(id => state.runs[id]?.scheduleId === scheduleId)) throw Error('Routine is already running.');
      }
      const changed = changeSchedule(this.root, scheduleId, typeof observedSwitchDefinition === 'string' && Object.keys(change).length === 1 && typeof change.enabled === 'boolean' ? { ...change, expectedDefinition: observedSwitchDefinition } : change, new Date(this.now()));
      this.loaded = this.loadAll();
      return changed;
    });
  }

  /**
   * Starts one run of a workflow now, as its integration asks: on a press, after a command, or from its own code. `input`
   * goes into the run's context as it is. Several runs of one workflow may run at once, each taking a place as a check does.
   */
  startWorkflow(id, input, verify = undefined) {
    return this.serialize(async () => {
      if (this.stopped) throw Error('Runner has stopped');
      let given;
      try {
        given = input === undefined ? undefined : JSON.parse(JSON.stringify(input));
      } catch {
        throw Error("A workflow's input must be JSON.");
      }
      if (given !== undefined && Buffer.byteLength(JSON.stringify(given)) > MOST_INPUT_BYTES) throw Error(`A workflow's input may be at most ${MOST_INPUT_BYTES} bytes.`);
      this.loaded = this.loadAll();
      const workflow = this.loaded.schedules.find(item => item.integration && item.id === id);
      if (!workflow) throw Error('Unknown workflow.');
      if (!workflow.enabled) throw Error('That workflow is turned off.');
      const state = await this.readDoc();
      if (this.scheduledJobCount(state) >= this.config.concurrency) throw Error('Background capacity is full.');
      if (verify && !verify(workflow)) throw Error('Workflow handoff is stale.');
      const run = `once:${createHash('sha256').update(randomUUID()).digest('hex')}`;
      const accepted = Promise.withResolvers();
      const occurrence = { id: run, requestedAt: new Date(this.now()).toISOString(), trigger: 'manual' };
      const { work } = await this.startNative(workflow, occurrence, state, undefined, accepted.resolve, { input: given, verify });
      await Promise.race([accepted.promise, work.then(() => {
        throw Error(this.lastError ?? 'Dispatch failed before admission.');
      })]);
      return { run };
    });
  }

  /** Turns a workflow on or off, in the home: its file is never written. */
  setWorkflowEnabled(id, enabled, verify = undefined) {
    return this.serialize(async () => {
      if (this.stopped) throw Error('Runner has stopped');
      if (typeof enabled !== 'boolean') throw Error('Say whether the workflow is on: true or false.');
      const workflow = this.loadAll().schedules.find(item => item.integration && item.id === id);
      if (!workflow) throw Error('Unknown workflow.');
      if (verify && !verify(workflow)) throw Error('Workflow handoff is stale.');
      switchWorkflow(this.root, id, enabled, new Date(this.now()));
      this.loaded = this.loadAll();
      return { id, enabled };
    });
  }

  /** Starts a confirmation-gated routine occurrence after the user explicitly said yes. */
  startConfirmed(schedule, occurrence, options = {}) {
    return this.serialize(async () => {
      if (this.stopped) throw Error('Runner has stopped');
      const state = await this.readDoc();
      if (state.runs[occurrence.id] || this.jobs.has(occurrence.id)) return null;
      return this.startNative(schedule, occurrence, state, undefined, undefined, options);
    });
  }

  async startNative(schedule, occurrence, state, signal, onAdmitted, { input = occurrence.occasion ? { occasion: occurrence.occasion } : undefined, verify = undefined } = {}) {
    if (schedule.harness !== 'pi') throw Error('Execution requires an explicit Pi binding.');
    const history = Object.values(state.runs)
      .filter(run => run.scheduleId === schedule.id && run.status !== 'running')
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? '') || b.id.localeCompare(a.id));
    const previous = history[0];
    const decide = hobkinCommand(this.root, `decide routine ${schedule.id}`);
    const action = hobkinCommand(this.root, `action routine ${schedule.id}`);
    // Hobkin's shared memories, as an index in the request and with tools to read one whole and suggest one (057-shared-memory).
    const memories = keepsMemories(this.root);
    const memoryTree = formatMemoryTreeSummary(this.root, { private: false, maxBytes: 1200, recall: 'hobkin_recall', now: this.now() });
    const completionMarker = completionMarkerFor(schedule);
    const prompt = await buildContext(schedule, previous, readMemory(this.root), { ...openCheck(this.root, schedule.id, schedule, this.now()), ...directionsFromPi(this.root, schedule.cwd), decide, action, reportId: occurrence.id, completionMarker,
      routineAlertDispositions: routineAlertDispositions(history),
      ...(memories ? { memories: runIndex(this.root, 'hobkin_recall') } : {}),
      ...(memoryTree ? { memoryTree } : {}),
      ...(input === undefined ? {} : { input }) });
    const id = randomUUID();
    const directory = join(this.root, 'jobs');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // Revalidate the complete folder after asynchronous preflight; stale definitions grant no authority.
    const fresh = this.loadAll();
    const current = fresh.schedules.find(item => item.id === schedule.id);
    if (!current || JSON.stringify(current) !== JSON.stringify(schedule)) {
      throw Error('Routine changed during preflight; not dispatched');
    }
    signal?.throwIfAborted();
    if (verify && !verify(current)) throw Error('Workflow handoff is stale.');
    if (this.stopped) throw Error('Runner has stopped');
    const inbox = Promise.withResolvers();
    inbox.promise.catch(() => {});
    this.inboxes.set(occurrence.id, inbox);
    const definition = scheduleDefinition(schedule);
    let completionSignal;
    const tracked = this.startTracked({
      ...occurrence,
      kind: 'background',
      scheduleId: schedule.id,
      title: schedule.title,
      harness: 'pi',
      model: schedule.model,
      effort: schedule.effort,
      cwd: schedule.cwd,
      harnessId: id,
      definition,
    }, async signal => {
      const admitted = this.loadAll().schedules.find(item => item.id === schedule.id);
      if (!admitted || JSON.stringify(admitted) !== JSON.stringify(schedule)) {
        throw Error('Routine changed before provider dispatch');
      }
      if (verify && !verify(admitted)) throw Error('Workflow handoff is stale before provider dispatch.');
      if (occurrence.trigger !== 'manual' && schedule.window && dueOccurrence(schedule, this.now())?.id !== occurrence.id) {
        return {
          status: 'incomplete',
          noModel: true,
          error: 'Routine window elapsed before dispatch; no provider started.',
        };
      }
      let browserToken;
      let revokeBrowser;
      if (!admitted.integration && Array.isArray(admitted.browserOrigins) && admitted.browserOrigins.length > 0) {
        const controller = new AbortController();
        const abortGrant = () => controller.abort();
        if (signal?.aborted) controller.abort();
        else signal?.addEventListener('abort', abortGrant, { once: true });
        browserToken = randomBytes(24).toString('base64url');
        const grant = Object.freeze({
          run: occurrence.id,
          origins: Object.freeze([...admitted.browserOrigins]),
          signal: controller.signal,
        });
        this.#routineBrowsers.set(occurrence.id, { grant, token: browserToken, controller });
        this.#routineBrowserTokens.set(browserToken, grant);
        revokeBrowser = () => {
          signal?.removeEventListener('abort', abortGrant);
          this.#routineBrowsers.delete(occurrence.id);
          this.#routineBrowserTokens.delete(browserToken);
          controller.abort();
        };
      }
      try {
        const result = await this.runHarness({
          id,
          harness: 'pi',
          cwd: schedule.cwd,
          model: schedule.model,
          effort: schedule.effort,
          prompt,
          sessionFile: join(directory, `${id}.jsonl`),
          quietCheck: true,
          ...(memories ? { memories: 'run' } : {}),
          ...(browserToken ? { env: { HOBKIN_ROUTINE_BROWSER: browserToken } } : {}),
          signal,
        }, {
          onEvent: event => this.onActivity(occurrence.id, event),
          onReady: send => inbox.resolve(send),
          ...(verify ? { verifyWorkflow: () => {
            const selected = this.loadAll().schedules.find(item => item.id === schedule.id);
            return !!selected && JSON.stringify(selected) === JSON.stringify(schedule) && verify(selected);
          } } : {}),
        });
        if (!completionMarker || typeof result?.text !== 'string') return result;
        const text = result.text.trimEnd();
        if (!text.endsWith(`\n${completionMarker}`)) return result;
        // Strip the control line before report editing, publication and memory capture.
        const clean = { ...result, text: text.slice(0, -completionMarker.length).trimEnd() };
        if (hasCompletionReport({ status: clean.status, result: clean })) completionSignal = signal;
        return clean;
      } finally {
        revokeBrowser?.();
      }
    }, onAdmitted);
    if (!completionMarker) return tracked;
    // Dispatch resolves after commit and job cleanup. Use the same serialized, version-checked
    // deletion as the window, so an intervening edit, pause or new run wins.
    const work = tracked.work.then(async run => {
      if (completionSignal && !completionSignal.aborted && run?.harnessId === id && hasCompletionReport(run)) {
        try { await this.change(schedule.id, { delete: definition }); }
        catch (error) { this.lastError = `Could not remove completed routine ${schedule.id}: ${error.message}`; }
      }
      return run;
    });
    return { work };
  }

  /** Dispatches work that `kill` and `stop` can reach. `options.resume` starts again a run that waited (053-run-waits). */
  startTracked(request, effect, onAdmitted, options) {
    const tracked = this.runtime.dispatch(request, effect, onAdmitted, options)
      .catch(error => { this.lastError = error.message; })
      .finally(() => {
        this.jobs.delete(request.id);
        this.idle.delete(request.id);
        this.latestJobNotes.delete(request.id);
        this.inboxes.get(request.id)?.reject(notQueued('That check has finished.'));
        this.inboxes.delete(request.id);
        for (const [key, note] of this.pendingNotes) {
          if (note.runId === request.id) this.pendingNotes.delete(key);
        }
      });
    this.jobs.set(request.id, tracked);
    return { work: tracked };
  }

  async startCompatibility(schedule, state, now) {
    if (!this.compatibility) throw Error('A migrated routine needs its pinned compatibility engine and delivery handlers.');
    const sessionId = schedule.legacy.session.sessionId;
    if (this.legacySessions.has(sessionId)
      || Object.values(state.runs).some(run => run.harnessId === sessionId && run.status === 'running')) {
      return false;
    }
    if (this.compatibility.handlers.ready && !this.compatibility.handlers.ready(sessionId)) return false;
    const prepared = await this.compatibility.prepare(schedule, state, now, { notBefore: this.config.initializedAt });
    if (!prepared || state.runs[prepared.occurrence.id] || this.jobs.has(prepared.occurrence.id) || this.stopped) return false;
    const current = () => {
      const value = loadSchedules(this.root).schedules.find(item => item.id === schedule.id);
      if (!value || JSON.stringify(value) !== JSON.stringify(schedule)) throw Error('Compatibility routine changed before execution.');
    };
    current();
    const reservation = this.compatibility.handlers.reserve?.(schedule.legacy);
    if (this.compatibility.handlers.reserve && !reservation) return false;
    this.legacySessions.add(sessionId);
    const work = this.runtime.dispatch({
      ...prepared.occurrence,
      kind: 'background',
      scheduleId: schedule.id,
      title: schedule.title,
      harness: 'pi',
      harnessId: sessionId,
      sessionId,
      cwd: schedule.cwd,
      legacy: true,
    }, signal => {
      current();
      return this.compatibility.execute(schedule.legacy, prepared, signal, reservation, {
        onEvent: event => this.onActivity(prepared.occurrence.id, event),
      });
    });
    const tracked = work
      .catch(error => { this.lastError = error.message; })
      .finally(() => {
        this.jobs.delete(prepared.occurrence.id);
        this.legacySessions.delete(sessionId);
        reservation?.release();
      });
    this.jobs.set(prepared.occurrence.id, tracked);
    return true;
  }

  /** `given` is a copy of the state the caller just read, which this reads and never changes. Without one it reads its own. */
  async snapshot(given = null) {
    const state = given ?? await this.readDoc();
    const runs = Object.values(state.runs);
    const reports = [];
    const byRoutine = new Map();
    for (const run of runs) {
      let list = byRoutine.get(run.scheduleId);
      if (!list) { list = []; byRoutine.set(run.scheduleId, list); }
      list.push(run);
      if (run.kind === 'background' && run.result?.text && !isQuietRun(run) && run.status !== 'no_change') {
        reports.push({
          id: run.id,
          title: run.title,
          status: run.status,
          text: run.result.text,
          scheduledAt: run.scheduledAt,
          finishedAt: run.finishedAt,
        });
      }
    }
    const now = new Date(this.now());
    const nowMs = now.getTime();
    const errorPaths = new Set(this.loaded.errors.map(error => error.path));
    const emptyRuns = [];
    const schedules = [];
    let onceCount = 0;
    for (const schedule of this.loaded.schedules) {
      const related = byRoutine.get(schedule.id) ?? emptyRuns;
      const notBefore = notBeforeFor(schedule, this.config);
      const isRunning = related.some(run => run.status === 'running');
      let hasOnceNext = false;
      let onceNext = null;
      if (schedule.cadence === 'once' && schedule.enabled && !isRunning) {
        onceNext = nextOccurrence(schedule, now, { runs: related, notBefore });
        hasOnceNext = true;
        if (!onceNext) {
          const latest = dueOccurrence(schedule, now, { notBefore });
          if (latest && related.some(run => run.scheduledAt === latest.scheduledAt)) continue;
        }
      }
      if (schedule.cadence === 'once') onceCount += 1;
      let nextRun = { state: 'paused', at: null };
      if (schedule.enabled) {
        if (errorPaths.has(schedule.path)) {
          nextRun = { state: 'blocked', at: null };
        } else if (schedule.integration && !hasSchedule(schedule)) {
          // A workflow with no schedule runs only when its integration starts it.
          nextRun = { state: isRunning ? 'running' : 'unscheduled', at: null };
        } else if (isRunning) {
          // A recurring check's next slot still counts as upcoming work while this run finishes.
          const next = schedule.cadence === 'compatibility' ? null
            : nextOccurrence(schedule, now, { runs: related, notBefore });
          nextRun = { state: 'running', at: next?.scheduledAt ?? null, ...(next?.occasion ? { occasion: next.occasion } : {}) };
        } else if (schedule.cadence === 'compatibility') {
          const last = related.toSorted((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
          const task = last?.result?.compatibilityTask ?? schedule.legacy.legacy;
          const at = task.nextRun ?? task.dueAt;
          if (related.some(run => run.status === 'interrupted')) {
            nextRun = { state: 'blocked', at: null, reason: 'interrupted_attempt' };
          } else if (related.some(run => !run.result?.compatibilityTask)) {
            nextRun = { state: 'blocked', at: null, reason: 'missing_final_receipt' };
          } else if (task.expiresAt && Date.parse(task.expiresAt) <= nowMs) {
            nextRun = { state: 'expired', at: null };
          } else if (['completed', 'failed', 'cancelled'].includes(task.status)) {
            nextRun = { state: task.status, at: null };
          } else if (!task.enabled) {
            nextRun = { state: 'paused', at: null };
          } else if (task.status === 'pending' && Date.parse(at) > Date.parse(this.config.initializedAt)) {
            nextRun = { state: 'scheduled', at };
          } else {
            nextRun = { state: 'pending', at: null, reason: 'awaiting_scheduler' };
          }
        } else {
          const hold = checkHold(schedule, related, nowMs);
          const next = hold
            ? nextOccurrence(schedule, hold.until, { runs: related, notBefore })
            : hasOnceNext
            ? onceNext
            : nextOccurrence(schedule, now, { runs: related, notBefore });
          if (hold) {
            const resumesAt = next && Date.parse(next.scheduledAt) > Date.parse(hold.until) ? next.scheduledAt : hold.until;
            nextRun = { state: 'held', at: resumesAt, reason: hold.reason, holdId: holdStart(schedule, related).id, ...(schedule.cadence === 'annual' ? { until: hold.until, occasion: next?.occasion } : {}) };
          } else if (next) {
            nextRun = { state: 'scheduled', at: next.scheduledAt, ...(next.occasion ? { occasion: next.occasion } : {}) };
          } else if (schedule.cadence !== 'once') {
            nextRun = { state: 'blocked', at: null, reason: 'no_occurrence_in_forecast' };
          } else {
            nextRun = { state: 'expired', at: null };
          }
        }
      }
      if (schedule.cadence === 'annual' && schedule.enabled) {
        // The detail shows the next two months. A full year of notice may put a January occasion two year numbers ahead.
        const end = nowMs + 64 * 86400000;
        const slots = occasions(schedule, nowMs, related, notBefore, 2);
        nextRun.calendar = slots.filter(slot => {
          const at = Date.parse(slot.scheduledAt);
          return at > nowMs && at <= end;
        });
      }
      const latestFinished = related
        .filter(run => run.status !== 'running' && run.finishedAt)
        .toSorted((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
      const lastRun = latestFinished ? {
        id: latestFinished.id,
        at: latestFinished.finishedAt,
        trigger: latestFinished.trigger ?? 'scheduled',
        status: latestFinished.status,
        quiet: isQuietRun(latestFinished),
        summary: String(
          completedQuietReceipt(latestFinished)?.summary
          || reportTriage(latestFinished)?.message
          || reportText(runOutcomeText(latestFinished) || '').split('\n', 1)[0]
          || (isQuietRun(latestFinished) ? 'Nothing new.' : ''),
        ).trim().slice(0, 200),
      } : null;
      schedules.push({ ...structuredClone(schedule), nextRun, ...(lastRun ? { lastRun } : {}) });
    }
    const counts = { ...this.loaded.counts, once: onceCount };
    const { schedules: _schedules, counts: _counts, ...restLoaded } = this.loaded;
    return { ...structuredClone(restLoaded), counts, schedules, runs, reports, lastTick: this.lastTick ?? state.lastTick, error: this.lastError };
  }

  /** Stops one running scheduled job this runner owns; its schedule file stays unchanged. */
  async kill(runId, stop = {}) {
    if (!this.jobs.has(runId)) return false;
    const run = (await this.readDoc()).runs[runId];
    if (run?.status !== 'running') return false;
    // A cancelled compatibility attempt finishes interrupted, so it still requires explicit reconciliation.
    return (await this.runtime.cancel(runId, stop)) !== false;
  }

  /** Bind to the actual tracked dispatch and inbox; a resumed run can reuse the same run ID. */
  bindJobChat(runId, active, options) {
    const inbox = this.inboxes.get(runId), tracked = this.jobs.get(runId), controller = active?.controller, transport = active?.transport;
    const request = active?.request;
    const check = () => {
      if (!request?.scheduleId || !request.harnessId || !inbox || !tracked || !controller || !transport || this.stopped
        || this.runtime.active.get(runId) !== active || this.jobs.get(runId) !== tracked || this.inboxes.get(runId) !== inbox
        || active.controller !== controller || active.transport !== transport || controller.signal.aborted || !active.admitted
        || active.finished || active.turnEnded || active.transportClosed || active.forceRequested) throw staleChat();
    };
    try { check(); } catch { return null; }
    return async (text, noteId, guard) => {
      const bound = { inbox, harnessId: request.harnessId, durableId: options?.durableId, dispatchCheck: options && request.harness === 'antigravity', check: () => { guard(); check(); } };
      const sent = await this.messageCheck({ scheduleId: request.scheduleId, runId, noteId, message: text, ...(options?.queue ? { queue: options.queue } : {}) }, { bound, durable: Boolean(options?.durableId) });
      if (!['queued', 'handled'].includes(sent?.status)) throw Error('Bound send outcome unconfirmed.');
      return { run: runId, ...(options ? { outcome: sent.status === 'queued' ? 'queued' : 'accepted' } : {}) };
    };
  }

  /**
   * A check shows as running before Pi is ready for it, so a message sent that early waits. With no schedule named, lists what is running.
   * `images` are the pictures the user attached to the words, as Pi's image content, and go with them.
   */
  async messageCheck({ scheduleId, runId, noteId, message, images, queue }, { durable = false, maxLength = MESSAGE_CHECK_MAX, bound, checkContext } = {}) {
    if (bound) bound.check();
    const takenAt = new Date(this.now()).getTime();
    const idleAtSend = noteId ? this.idle.get(runId) : undefined;
    const reachable = await this.reachableRuns(durable);
    if (bound) bound.check();
    if (!scheduleId) return { running: reachable.map(run => ({ scheduleId: run.scheduleId, title: run.title })) };

    const run = reachable.find(item => item.scheduleId === scheduleId && (runId === undefined || item.id === runId));
    if (!run) throw notQueued('That check is not running.');
    if (typeof message !== 'string' || !message.trim() || message.length > maxLength) throw notQueued(`Say what to tell the check in at most ${maxLength} characters.`);
    if (queue !== undefined && !MESSAGE_QUEUES.includes(queue)) throw notQueued('A message waits for the turn as steer, follow-up or interrupt.');
    if (noteId !== undefined && (!runId || typeof noteId !== 'string' || !noteUuid.test(noteId))) throw notQueued('Invalid steering note identity.');
    const unsendable = imagesProblem(images);
    if (unsendable) throw notQueued(unsendable);
    const pictures = images?.length ? images : undefined;
    const inbox = this.inboxes.get(run.id);
    if (bound && inbox !== bound.inbox) throw staleChat();
    if (!inbox) throw notQueued('That check has finished.');
    const send = await inbox.promise;
    const state = await this.readDoc();
    const current = state.runs[run.id];
    if (bound) {
      bound.check();
      if (current?.harnessId !== bound.harnessId || current?.status !== 'running' || (bound.durableId ? current.hobkin?.id !== bound.durableId : current.hobkin)) throw staleChat();
    }
    if (current?.status !== 'running' || this.inboxes.get(run.id) !== inbox) throw notQueued('That check has finished.');
    if (inbox.stopping) throw notQueued('This turn is stopping. Send the message again when it stops.');
    checkContext?.(state.hobkins?.[run.hobkin?.id]);
    const key = JSON.stringify([run.id, noteId]);
    const text = noteId === undefined ? message : `[hobkin-note:${noteId}]\n${message}`;
    if (noteId !== undefined) {
      if (current.hobkin?.noteId === noteId || this.pendingNotes.has(key) || this.receivedNotes.has(key)) throw notQueued('That note was already submitted.');
      if (this.pendingNotes.size >= 128) throw notQueued('Too many pending steering notes.');
      // Capture the question before send can wake the job. Never present a cut-off question as the terms of a yes.
      const prior = this.idle.get(run.id) === idleAtSend ? idleAtSend?.said : undefined;
      const userNote = current.session ? {
        text: message,
        ...(prior && prior.length <= 1000 ? { inReplyTo: prior } : {}),
        ...(pictures ? { images: pictures.length } : {}),
      } : undefined;
      this.pendingNotes.set(key, { runId: run.id, noteId, text, images: pictures?.length ?? 0, userNote });
    }
    try {
      const sending = send(text, pictures, queue ?? 'steer', ...(bound?.dispatchCheck ? [bound.check] : []));
      const pending = this.pendingNotes.get(key);
      if (pending) pending.sending = sending;
      const sent = await sending;
      const disposition = sent?.disposition;
      if (disposition === 'handled') this.pendingNotes.delete(key);
      const status = disposition === 'started' || disposition === 'queued' ? 'queued' : disposition === 'handled' ? 'handled' : 'unconfirmed';
      // What the turn it interrupted never read comes back, for the user's input.
      const unsent = queue === 'interrupt' ? this.givenBack(run.id, sent?.unsent) : undefined;
      // Only a note the window sent is the user's to keep, and one Pi handled never waits for the turn.
      const kept = noteId !== undefined && status !== 'handled';
      const added = kept
        ? {
          noteId,
          text: message,
          at: takenAt,
          queue: queue ?? 'steer',
          ...(pictures ? { images: pictures.length } : {}),
        }
        : null;
      await this.keepNotes(run.id, { added, takenBack: unsent, ...(bound ? { bound } : {}) });
      return { scheduleId, status, ...(unsent ? { unsent } : {}) };
    } catch (error) {
      if (bound?.dispatchCheck && error?.code === 'CHAT_STALE') {
        this.pendingNotes.delete(key);
        throw error;
      }
      if (error.commandRejected || error.notQueued === true) {
        this.pendingNotes.delete(key);
        throw notQueued(error.message);
      }
      throw error;
    }
  }

  // Stop owns only this inbox, not a later turn reusing its run id. Only the harness can say
  // what it still held: a missing receipt alone is not evidence that the note went unread.
  async recoverForStop(runId, inbox, current) {
    const notes = new Map();
    for (const [key, note] of this.pendingNotes) {
      if (note.runId === runId) notes.set(note.text, { key, note });
    }
    if (!notes.size) return { status: 'not-attempted' };
    await Promise.allSettled([...notes.values()].map(({ note }) => note.sending));
    const send = await inbox.promise;
    if (!current() || this.inboxes.get(runId) !== inbox) return { status: 'unknown' };
    const queue = await send(undefined, undefined, 'take-back');
    if (!current() || !Array.isArray(queue?.steering) || !Array.isArray(queue.followUp)) return { status: 'unknown' };

    const unread = [...queue.steering, ...queue.followUp].filter(text => {
      const held = notes.get(text);
      if (!held || this.pendingNotes.get(held.key) !== held.note) return false;
      notes.delete(text);
      return true;
    });
    const takenBack = this.givenBack(runId, unread);
    // Schedule the write before the cancellation transaction, without timing out a confirmed drain on disk I/O.
    void this.keepNotes(runId, { takenBack });
    return { status: 'confirmed', unsent: takenBack.map(note => note.text), noteIds: takenBack.map(note => note.noteId) };
  }

  /**
   * Pi's Alt+Up for a running check: what waits in its queue comes out, as the user typed it, and the check goes on. A note keeps
   * its id, and stops waiting for a receipt.
   */
  async takeBack({ scheduleId, runId }, { durable = false } = {}) {
    const run = (await this.reachableRuns(durable)).find(item => item.scheduleId === scheduleId && (runId === undefined || item.id === runId));
    if (!run) throw notQueued('That check is not running.');
    const send = await this.inboxes.get(run.id).promise;
    const queue = await send(undefined, undefined, 'take-back');
    const unsent = this.givenBack(run.id, [...(queue?.steering ?? []), ...(queue?.followUp ?? [])]);
    await this.keepNotes(run.id, { takenBack: unsent });
    return { scheduleId, unsent };
  }

  /**
   * What the user added to a run while it worked stays on the run's record, so its page shows it again after a reload, a
   * restart or leaving the page (021-agent-rendering, 034-durable-hobkins): the note's id, its words, when Hobkin took it,
   * how it waits for the turn, how many images went with it, and once the turn read it in, when. Only a note the window
   * sent has an id, so a message from the main agent or a schedule's wake is never kept as the user's. The images are not
   * kept. A note given back unread leaves the record, as it leaves the page. A run with no record keeps nothing, and a
   * store that cannot take the change costs the page its copy, never the message, which has gone already.
   */
  async keepNotes(runId, { added = null, takenBack = [], bound }) {
    const takenBackIds = new Set(takenBack.flatMap(({ noteId }) => (noteId ? [noteId] : [])));
    if (!added && !takenBackIds.size) return;

    await this.runtime.change(state => {
      const run = state.runs[runId];
      if (!run) return;
      if (bound) { bound.check(); if (run.harnessId !== bound.harnessId) return; }

      const notes = (run.notes ?? []).filter(note => !takenBackIds.has(note.noteId));
      if (added) {
        // A receipt can come before the send answers.
        const receipt = this.receivedNotes.get(JSON.stringify([runId, added.noteId]));
        notes.push(receipt ? { ...added, receivedAt: receipt.at } : added);
      }

      if (notes.length) run.notes = notes;
      else delete run.notes;
    }).catch(() => {});
  }

  /** What the user added to a run while it worked, as its record keeps it, for the run's page. None for a run Hobkin does not know. */
  async notesOf(runId) {
    return copyJson((await this.readDoc()).runs[runId]?.notes ?? []);
  }

  /** A note's receipt goes on its run's record as well, so it still reads as read once Hobkin has let its own go. Nothing waits for it. */
  keepReceipt(runId, noteId, at) {
    this.runtime.change(state => {
      const note = state.runs[runId]?.notes?.find(each => each.noteId === noteId);
      if (note && note.receivedAt === undefined) note.receivedAt = at;
    }).catch(() => {});
  }

  /**
   * The running checks a message can reach. A durable Hobkin's turn is the user's alone, so only its own page reaches it
   * (`hobkins.mjs`), never the main agent's tool.
   */
  async reachableRuns(durable) {
    const runs = Object.values((await this.readDoc()).runs);
    return runs.filter(run => run.status === 'running' && this.inboxes.has(run.id) && (durable || !run.hobkin));
  }

  /** Messages Pi gave back unread, as the user typed them: a note's mark comes off, and its id goes with it. */
  givenBack(runId, texts = []) {
    return texts.filter(text => typeof text === 'string').map(text => {
      const [, noteId, words] = text.match(/^\[hobkin-note:([0-9a-f-]{36})\]\n([\s\S]*)$/i) ?? [];
      if (!noteId) return { text };
      this.pendingNotes.delete(JSON.stringify([runId, noteId]));
      return { noteId, text: words };
    });
  }

  /**
   * Receipt is admission into Pi's turn, not provider delivery or obedience. Never match a partial or augmented body:
   * the same words, and as many images as went with them.
   */
  receiveNote(runId, event) {
    if (event?.type !== 'message_end' || event.message?.role !== 'user') return;
    const content = event.message.content;
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    if (!parts.every(part => (part?.type === 'text' && typeof part.text === 'string') || part?.type === 'image')) return;
    const text = parts.filter(part => part.type === 'text').map(part => part.text).join('');
    const images = parts.filter(part => part.type === 'image').length;
    for (const [key, note] of this.pendingNotes) {
      if (note.runId !== runId || note.text !== text || note.images !== images) continue;
      this.pendingNotes.delete(key);
      const at = new Date(this.now()).getTime();
      this.receivedNotes.set(key, { runId, noteId: note.noteId, at });
      if (note.userNote) this.latestJobNotes.set(runId, note.userNote);
      if (this.receivedNotes.size > 256) this.receivedNotes.delete(this.receivedNotes.keys().next().value);
      this.#shownSteeringReceipts = null;
      this.keepReceipt(runId, note.noteId, at);
    }
  }

  steeringReceipts() {
    if (this.#shownSteeringReceipts) return this.#shownSteeringReceipts;
    const runs = Object.create(null);
    for (const { runId, noteId, at } of this.receivedNotes.values()) (runs[runId] ??= []).push({ noteId, at });
    return this.#shownSteeringReceipts = { ...runs };
  }

  routineBrowserForAgent(agent) {
    if (typeof agent !== 'string' || !agent) return undefined;
    const entry = this.#routineBrowsers.get(agent);
    return entry && !entry.grant.signal.aborted ? entry.grant : undefined;
  }

  routineBrowserForToken(token) {
    if (typeof token !== 'string' || !token) return undefined;
    const grant = this.#routineBrowserTokens.get(token);
    return grant && !grant.signal.aborted ? grant : undefined;
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = null;
    await this.admission;
    await Promise.all([...this.jobs.keys()].map(id => this.runtime.cancel(id)));
    await Promise.all([...this.jobs.values()]);
    for (const entry of this.#routineBrowsers.values()) entry.controller.abort();
    this.#routineBrowsers.clear();
    this.#routineBrowserTokens.clear();
  }
}
