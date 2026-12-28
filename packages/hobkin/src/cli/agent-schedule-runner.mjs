import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson } from './config.mjs';
import { copyJson } from './file-version.mjs';
import { executeShell } from './shell.mjs';
import { TURN_TOKEN } from './hobkin-tell.mjs';
import { forgetRuns, keepRun, runsOf, scheduleRunsView } from './agent-schedule-runs.mjs';
import {
  afterRun, askedSchedule, ended, endedWhyForAgent, expiredWhy, isDue, isExpired, isLive, KEPT_AFTER_END_MS, MOST_AT_ONCE, wakeCap,
  sameOwner, scheduleForAgent, scheduleView, SHOWN_AFTER_END_MS,
} from './agent-schedules.mjs';

/**
 * The schedules agents keep for themselves (`agent-schedules.mjs`), kept in the home and fired on the runtime's tick.
 * Only the running Hobkin writes the store, whole and safely, after every change. A command runs with `executeShell` in
 * its owner's folder, three at once at most and never two of one schedule, and is ended at its timeout through its
 * signal. A wake is kept with the schedules until whoever delivers it says it is delivered, so one a restart cut off is
 * delivered after. Nothing here knows how an agent is woken: the application takes the wakes and delivers them.
 */

export const STORE = join('runtime', 'agent-schedules.json');
/** The environment a scheduled command never gets: Hobkin's own tokens. */
export const SCHEDULE_TOKEN = 'HOBKIN_SCHEDULE_TOKEN';
const HIDDEN = [TURN_TOKEN, SCHEDULE_TOKEN];
// Closing waits this long for running commands to stop. A child that escaped its process group can hold a pipe for
// good, and Hobkin's close must not wait on it.
const CLOSE_WAIT_MS = 5000;
const NO_SUCH = 'There is no schedule with that id.';
const NOT_YOURS = 'There is no schedule of yours with that id. List yours with action list.';
const ENDED = 'That schedule has already ended.';

const copy = value => copyJson(value);
const ownerKey = owner => `${owner?.kind ?? ''}:${owner?.id ?? ''}`;
const iso = time => new Date(time).toISOString();

/** The store as the home holds it. A missing or unreadable one is empty, so a home that never scheduled reads as none. */
export function readAgentSchedules(root) {
  const file = join(root, STORE);
  if (!existsSync(file)) return { schedules: [], wakes: [] };
  try {
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    return {
      schedules: Array.isArray(stored?.schedules) ? stored.schedules : [],
      wakes: Array.isArray(stored?.wakes) ? stored.wakes : [],
    };
  } catch {
    return { schedules: [], wakes: [] };
  }
}

const withoutTokens = env => Object.fromEntries(Object.entries(env).filter(([name]) => !HIDDEN.includes(name)));

export class AgentScheduleRunner {
  // Each command running now, by its schedule's id: how to stop it and whether Hobkin ended it at its timeout.
  running = new Map();
  closed = false;
  // Why the store could not be written last, or null once a write went through. What is kept in memory goes on, and
  // the next write catches up.
  lastError = null;

  /**
   * `shell` runs a command as `executeShell` does, `timers` holds the timeout, and `env` is the environment a command
   * starts from, Hobkin's tokens taken out. `onChange` hears of every change, for the snapshot.
   */
  constructor({ root, now = Date.now, shell = executeShell, timers = globalThis, env = process.env, onChange = () => {} }) {
    Object.assign(this, { root, now, shell, timers, env, onChange });
    this.schedules = [];
    this.pending = [];
  }

  /**
   * Reads the store and applies what a restart means: a run that was cut off counts as interrupted and fires again
   * once, as an overdue schedule does, one whose lifetime passed while Hobkin was closed ends quietly, and the wakes not
   * delivered stay to be delivered.
   */
  open() {
    const { schedules, wakes } = readAgentSchedules(this.root);
    const now = this.now();
    let changed = false;
    this.schedules = schedules.map(schedule => {
      let next = schedule;
      if (next.state === 'running') {
        next = afterRun({ ...next, state: 'waiting' }, { fired: now, result: { interrupted: true } }, now).schedule;
        keepRun(this.root, next);
        if (next.resumeTo === 'paused') next.state = 'paused';
        delete next.resumeTo;
        changed = true;
      }
      if (isExpired(next, now)) {
        next = ended(next, 'expired', expiredWhy(next, true), now);
        changed = true;
      }
      return next;
    });
    this.pending = wakes;
    if (changed) this.save();
    return this;
  }

  /** Writes the store whole. A write that fails, as on a full disk, never throws: its error is kept and the next write tries again. */
  save() {
    const now = this.now();
    // An ended schedule shows for an hour and leaves the store a day after it ended, its runs with it.
    const kept = [];
    const goneIds = [];
    for (const schedule of this.schedules) {
      if (isLive(schedule) || now - Date.parse(schedule.endedAt) < KEPT_AFTER_END_MS) kept.push(schedule);
      else goneIds.push(schedule.id);
    }
    if (goneIds.length) forgetRuns(this.root, goneIds);
    this.schedules = kept;
    try {
      if (this.schedules.length || this.pending.length || existsSync(join(this.root, STORE))) {
        atomicJson(join(this.root, STORE), { version: 1, schedules: this.schedules, wakes: this.pending });
      }
      this.lastError = null;
    } catch (error) {
      this.lastError = String(error?.message ?? error);
    }
    try {
      this.onChange();
    } catch {
      // The snapshot catches up on its next rebuild.
    }
  }

  find(id) { return this.schedules.find(schedule => schedule.id === id); }

  replace(next) {
    this.schedules = this.schedules.map(schedule => (schedule.id === next.id ? next : schedule));
  }

  /** The live schedules of one owner, or of every owner. */
  live(owner) {
    return this.schedules.filter(schedule => isLive(schedule) && (!owner || sameOwner(schedule.owner, owner))).length;
  }

  /** When the last of an owner's live schedules ends at the latest: Infinity when one has no end, or null when it has none. */
  liveUntil(owner) {
    const ends = this.schedules.filter(schedule => isLive(schedule) && sameOwner(schedule.owner, owner))
      .map(schedule => (schedule.until == null ? Infinity : Date.parse(schedule.until)));
    return ends.length ? Math.max(...ends) : null;
  }

  /** The wakes waiting for one owner, oldest first. */
  wakesFor(owner) {
    if (!this.pending.length) return [];
    const matched = [];
    for (const wake of this.pending) {
      if (sameOwner(wake.owner, owner)) matched.push(copy(wake));
    }
    return matched;
  }

  /** Makes one for `owner`, its command run in `cwd`. Answers it as the agent reads it, or throws the refusal. */
  make(owner, cwd, asked) {
    if (this.closed) throw Error('Hobkin is closing, so it keeps no new schedule now.');
    let id;
    do id = randomUUID().slice(0, 8); while (this.find(id));
    const { schedule, refused } = askedSchedule(asked, { now: this.now(), owner, cwd, live: this.schedules, id });
    if (refused) throw Error(refused);
    this.schedules.push(schedule);
    this.save();
    return scheduleForAgent(schedule);
  }

  /** The owner's own schedules as it reads them: the live ones, then those that ended in the last hour. */
  list(owner) {
    const now = this.now();
    return this.schedules
      .filter(schedule => sameOwner(schedule.owner, owner) && (isLive(schedule) || now - Date.parse(schedule.endedAt) < SHOWN_AFTER_END_MS))
      .map(scheduleForAgent);
  }

  /**
   * What `hobkin_schedules` does for its agent: lists, cancels, pauses, resumes or runs one now, only ever one of the
   * agent's own. Throws the refusal.
   */
  manage(owner, { action, id } = {}) {
    if (action === 'list') return { schedules: this.list(owner) };
    if (!['cancel', 'pause', 'resume', 'run'].includes(action)) throw Error('action is one of list, cancel, pause, resume or run.');
    const schedule = typeof id === 'string' ? this.find(id) : undefined;
    if (!schedule || !sameOwner(schedule.owner, owner)) throw Error(NOT_YOURS);
    const actions = {
      cancel: () => this.cancel(id, 'agent'),
      pause: () => this.pause(id, true, 'agent'),
      resume: () => this.pause(id, false, 'agent'),
      run: () => this.runNow(id),
    };
    const answer = actions[action]();
    if (!answer.ok) throw Error(answer.reason);
    return { schedule: scheduleForAgent(this.find(id)) };
  }

  /** Ends a live schedule: from the window (`user`) or by its own agent. A command it was running is stopped. */
  cancel(id, by = 'user') {
    const schedule = this.find(id);
    if (!schedule) return { ok: false, reason: NO_SUCH };
    if (!isLive(schedule)) return { ok: false, reason: ENDED };
    const why = by === 'user' ? 'the user cancelled it from the window' : { user: 'the agent cancelled it', agent: 'you cancelled it' };
    this.end(schedule, 'cancelled', why, by);
    this.running.get(id)?.controller.abort();
    return this.saveChange('Cancelled');
  }

  /** Holds a live schedule, or lets a held one go on. A running one is held once its run ends. */
  pause(id, paused, by = 'user') {
    const schedule = this.find(id);
    if (!schedule) return { ok: false, reason: NO_SUCH };
    if (!isLive(schedule)) return { ok: false, reason: ENDED };
    if (schedule.state === 'running') {
      this.replace({ ...schedule, resumeTo: paused ? 'paused' : 'waiting' });
    } else if (paused) {
      this.replace({ ...schedule, state: 'paused', pausedBy: by });
    } else {
      // A time that passed while it was held comes at once.
      const { pausedBy: _, ...rest } = schedule;
      const nextAt = iso(Math.max(Date.parse(schedule.nextAt), this.now()));
      this.replace({ ...rest, state: 'waiting', nextAt });
    }
    return this.saveChange(paused ? 'Paused' : 'Resumed');
  }

  /** Do not acknowledge a volatile change as durable: a restart could restore the previous schedule. */
  saveChange(action) {
    this.save();
    return this.lastError
      ? { ok: false, reason: `${action} in this session, but not saved. A restart could undo it. Hobkin will retry saving.` }
      : { ok: true };
  }

  /** Runs a live schedule once now, a held one included, which stays held. */
  runNow(id) {
    const schedule = this.find(id);
    if (!schedule) return { ok: false, reason: NO_SUCH };
    if (!isLive(schedule)) return { ok: false, reason: ENDED };
    if (schedule.state === 'running') return { ok: false, reason: 'It is running now.' };
    if (this.closed) return { ok: false, reason: 'Hobkin is closing.' };
    const now = this.now();
    if (isExpired(schedule, now)) {
      this.end(schedule, 'expired', expiredWhy(schedule), 'hobkin');
      this.save();
      return { ok: false, reason: 'That schedule has expired.' };
    }
    this.replace({ ...schedule, runNow: true });
    this.startDue(id, now);
    return this.saveChange('Run requested');
  }

  /** Every live schedule of an owner that ended ends with it, quietly: nobody is left to tell. */
  endOwnerQuiet(owner, why) {
    const theirs = this.schedules.filter(schedule => isLive(schedule) && sameOwner(schedule.owner, owner));
    for (const schedule of theirs) {
      this.end(schedule, 'cancelled', why, 'owner');
      this.running.get(schedule.id)?.controller.abort();
    }
    const before = this.pending.length;
    this.pending = this.pending.filter(wake => !sameOwner(wake.owner, owner));
    return theirs.length > 0 || before !== this.pending.length;
  }

  /** Every live schedule of an owner that ended ends with it, quietly: nobody is left to tell. */
  endOwner(owner, why) {
    if (this.endOwnerQuiet(owner, why)) this.save();
  }

  /**
   * Ends a schedule. One that ends by itself, or that the user cancelled, without its last run waking a run that owns
   * it, starts that run once more with a wake that says so, so it can write its report.
   */
  end(schedule, state, why, by) {
    const next = ended(schedule, state, why, this.now(), by);
    delete next.resumeTo;
    this.replace(next);
    this.tellOfEnd(next, by);
  }

  tellOfEnd(schedule, by) {
    if (schedule.owner.kind === 'run' && by !== 'agent' && by !== 'owner') this.queue(schedule, { kind: 'ended' });
  }

  /** A wake for the schedule's agent, kept until it is delivered. */
  queue(schedule, details) {
    this.pending.push({
      id: randomUUID(),
      scheduleId: schedule.id,
      owner: copy(schedule.owner),
      at: iso(this.now()),
      name: schedule.name,
      note: schedule.note,
      ...(schedule.command === undefined ? {} : { command: schedule.command }),
      ...details,
      ...(isLive(schedule)
        ? { ...(wakeCap(schedule) === null ? {} : { wakesLeft: wakeCap(schedule) - schedule.wakes }), ...(schedule.until == null ? {} : { until: schedule.until }) }
        : { endedWhy: endedWhyForAgent(schedule) }),
    });
  }

  /** The wakes not delivered yet, oldest first. */
  wakes() { return copy(this.pending); }

  /** Delivered, so they leave the store. */
  delivered(ids) {
    const gone = new Set(ids);
    const before = this.pending.length;
    this.pending = this.pending.filter(wake => !gone.has(wake.id));
    if (before !== this.pending.length) this.save();
  }

  /**
   * One second of the runtime's tick: schedules whose owner ended end with it (`alive` says, when given), those whose
   * lifetime passed end, and those due fire. A command runs on in the background, so this never waits for one.
   */
  tick({ alive } = {}) {
    if (this.closed) return;
    const now = this.now();
    let changed = false;
    const aliveCache = alive ? new Map() : null;
    const isOwnerAlive = owner => {
      const key = ownerKey(owner);
      if (aliveCache.has(key)) return aliveCache.get(key);
      const result = alive(owner) !== false;
      aliveCache.set(key, result);
      return result;
    };
    const deadOwners = new Set();
    for (const schedule of this.schedules.filter(isLive)) {
      const key = ownerKey(schedule.owner);
      if (deadOwners.has(key)) continue;
      if (aliveCache && !isOwnerAlive(schedule.owner)) {
        deadOwners.add(key);
        if (this.endOwnerQuiet(schedule.owner, 'its agent ended')) changed = true;
      } else if (isExpired(schedule, now)) {
        this.end(schedule, 'expired', expiredWhy(schedule), 'hobkin');
        changed = true;
      }
    }
    // A wake whose agent has gone has nobody to reach.
    const kept = aliveCache ? this.pending.filter(wake => isOwnerAlive(wake.owner)) : this.pending;
    if (kept.length !== this.pending.length) {
      this.pending = kept;
      changed = true;
    }
    // A store that could not be written is written again on each tick until it can be.
    if (this.startDue() || changed || this.lastError) this.save();
  }

  /** Fires what is due, earliest first. A plain wake fires at once, and a command only while fewer than three run. */
  startDue(id, now = this.now()) {
    const due = this.schedules.filter(schedule => (id === undefined || schedule.id === id) && isDue(schedule, now) && !this.running.has(schedule.id))
      .toSorted((a, b) => Date.parse(a.nextAt) - Date.parse(b.nextAt));
    let fired = 0;
    for (const schedule of due) {
      if (schedule.command === undefined) {
        this.settle(schedule, { fired: now }, schedule.state);
        fired++;
      } else if (this.running.size < MOST_AT_ONCE) {
        this.start(schedule);
        fired++;
      }
    }
    return fired > 0;
  }

  /** Runs a schedule's command in the background, ended through its signal at its timeout, and settles it after. */
  start(schedule) {
    const fired = this.now();
    const controller = new AbortController();
    const entry = { controller, timedOut: false };
    entry.timer = this.timers.setTimeout(() => {
      entry.timedOut = true;
      controller.abort();
    }, schedule.timeoutMs);
    this.running.set(schedule.id, entry);

    const { runNow: _, ...rest } = schedule;
    const resumeTo = schedule.state === 'paused' ? 'paused' : 'waiting';
    this.replace({ ...rest, state: 'running', resumeTo, startedAt: iso(fired) });

    entry.done = this.runCommand(schedule, controller.signal).then(result => this.finish(schedule.id, entry, { fired, result }));
  }

  /** A command's run ended: the schedule settles with its result. Nothing here may reject, since nothing waits on it. */
  finish(id, entry, { fired, result }) {
    try {
      this.timers.clearTimeout(entry.timer);
      this.running.delete(id);
      const current = this.find(id);
      // One cancelled or ended meanwhile keeps its end, and Hobkin closing leaves it to the next open.
      if (current?.state !== 'running' || this.closed) return;
      this.settle(current, { fired, result, timedOut: entry.timedOut }, current.resumeTo);
      this.save();
    } catch (error) {
      this.lastError = String(error?.message ?? error);
    }
  }

  /** The shell's result, or one that says the command could not start. The shell is called at once, before any wait. */
  async runCommand(schedule, signal) {
    try {
      return await this.shell({ command: schedule.command, cwd: schedule.cwd, signal, env: withoutTokens(this.env) });
    } catch (error) {
      return { code: null, killed: false, stdout: '', stderr: '', error: String(error?.message ?? error) };
    }
  }

  /** A firing's result: the schedule as it is after, its wake queued, and its end with the reason kept. */
  settle(schedule, run, resumeTo) {
    const { resumeTo: _, ...firing } = schedule;
    const { schedule: after, wake } = afterRun(firing, run, this.now());
    keepRun(this.root, after);
    if (!isLive(after)) {
      this.replace(after);
      // Its last run woke its agent with the end in it, or the end is told on its own.
      if (wake) this.queue(after, wake);
      else this.tellOfEnd(after, 'hobkin');
      return;
    }

    const { startedAt: __, ...settled } = after;
    // One held while it ran, or run now while held, stays held.
    const held = resumeTo === 'paused' && settled.state === 'waiting';
    const next = { ...settled, state: held ? 'paused' : settled.state };
    this.replace(next);
    if (wake) this.queue(next, wake);
  }

  /** Every schedule as the window reads it: the live ones and those that ended in the last hour. `titleOf` names owners. */
  view(titleOf = () => undefined) {
    const now = this.now();
    return this.schedules
      .filter(schedule => isLive(schedule) || now - Date.parse(schedule.endedAt) < SHOWN_AFTER_END_MS)
      .map(schedule => scheduleView(schedule, titleOf(schedule.owner)));
  }

  /** One owner's schedules with their runs, for its conversation: every one the store still has, ended ones too. */
  runs(owner) {
    return this.schedules
      .filter(schedule => sameOwner(schedule.owner, owner))
      .map(schedule => scheduleRunsView(schedule, runsOf(this.root, schedule)));
  }

  /** Resolves once no command runs. */
  async idle() {
    while (this.running.size) await Promise.all([...this.running.values()].map(entry => entry.done));
  }

  /**
   * Hobkin closes: commands running now are stopped, and the next open counts them as interrupted. It waits for them
   * at most `CLOSE_WAIT_MS`.
   */
  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.lastError) this.save();
    for (const entry of this.running.values()) entry.controller.abort();
    const stopped = Promise.all([...this.running.values()].map(entry => entry.done));
    let timer;
    const limit = new Promise(resolve => {
      timer = this.timers.setTimeout(resolve, CLOSE_WAIT_MS);
      timer?.unref?.();
    });
    await Promise.race([stopped, limit]);
    this.timers.clearTimeout(timer);
  }
}
