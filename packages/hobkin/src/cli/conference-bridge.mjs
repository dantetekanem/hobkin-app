import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { turnRunId } from './hobkin-ids.mjs';
import { assertPromptBytes, promptByteLimit } from './prompt-bounds.mjs';
import { checkSwarmParent, listSwarmCandidates, resolveRestorableSwarm, restoredEngine } from './swarm-restore.mjs';

const ROOM = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const BUSY_RETRY_MS = 50;
const ADMISSION_RETRY_MS = 10;
// A stopped turn is given this long to settle, so an engine that is slow to quit never holds up the room's Stop.
const STOP_SETTLE_MS = 5000;
const FACILITATOR_MS = 300_000;
const REPORT_MS = 600_000;
const STOPPED = 'The conference turn was stopped.';
const FEWEST_RESTORED = 3;
const MOST_RESTORED = 10;

/** Settles once `promise` does or `signal` aborts, whichever is first, and leaves no listener behind. */
function settledOrAborted(promise, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { signal.removeEventListener('abort', done); resolve(); };
    signal.addEventListener('abort', done, { once: true });
    Promise.resolve(promise).then(done, done);
  });
}

const eligible = (h, row) => Boolean(row) && row.state !== 'ended' && !row.compute && !row.workspaceGrant && !row.mode
  && !row.origin && !h.closing.has(row.id) && !h.runner.stopped;

function member(h, row, bindings) {
  const { kind } = row.engine;
  const key = JSON.stringify(row.engine);
  if (!bindings.has(key)) bindings.set(key, kind === 'tier' ? h.binding(row.engine) : row.engine);
  const { model = 'default', effort = 'default' } = bindings.get(key);
  const { tokens, window } = row.context ?? {};
  // With turns behind it and no reading, take the conservative path: never assume an empty context.
  const percent = Number.isFinite(tokens) && window > 0 ? Math.min(100, Math.ceil(100 * tokens / window)) : row.turns ? 100 : 0;
  return {
    id: row.id,
    name: row.title,
    // Home is no project.
    project: row.cwd === h.home || row.cwd === dirname(row.cwd) ? '' : row.cwd,
    engine: kind === 'tier' ? 'pi' : kind,
    model,
    effort,
    state: row.state === 'working' ? 'working' : 'waiting',
    percent,
    turns: row.turns ?? 0,
  };
}

/**
 * Conference Room's way to durable agents: each thing it says is an ordinary turn of the agent, on its own session and
 * with all its tools. Nothing is reserved or locked, so the user can message or steer an agent at any time.
 */
export class ConferenceBridge {
  listeners = new Set();

  constructor(hobkins) {
    this.h = hobkins;
  }

  changed() {
    for (const notify of this.listeners) {
      try { notify(); } catch { /* A listener cannot undo a committed change. */ }
    }
  }

  /** Everything given here ends with `lifetime`, the integration's own. */
  bind(source, lifetime) {
    if (source !== 'conference-room') throw Error('Only Conference Room can talk to agents this way.');
    return {
      list: () => { lifetime.throwIfAborted(); return this.list(); },
      subscribe: listener => {
        lifetime.throwIfAborted();
        const remove = () => { this.listeners.delete(listener); lifetime.removeEventListener('abort', remove); };
        this.listeners.add(listener);
        lifetime.addEventListener('abort', remove, { once: true });
        return remove;
      },
      send: (id, request) => this.#send(id, request, lifetime),
      facilitate: request => this.#facilitate(request, lifetime),
      delegateReport: (brief, signal) => this.#delegateReport(brief, signal, lifetime),
      hasReport: async roomId => {
        lifetime.throwIfAborted();
        if (!ROOM.test(roomId)) return false;
        const state = await this.h.runtime.state();
        return Boolean(state.runs?.[`conference:${roomId}`]);
      },
      listSwarm: async parentId => {
        lifetime.throwIfAborted();
        return listSwarmCandidates(this.h.root, checkSwarmParent(parentId), { claudeProjectsDir: this.h.claudeProjectsDir });
      },
      restoreSwarm: (parentId, keys, signal) => this.#restoreSwarm(parentId, keys, signal, lifetime),
    };
  }

  list() {
    const bindings = new Map();
    return Object.values(this.h.records).filter(row => eligible(this.h, row)).map(row => member(this.h, row, bindings));
  }

  #check(row) {
    if (!eligible(this.h, row)) throw Error('That agent is not available for a conference.');
    if (row.readOnlyHold) throw Error('That agent is in a read-only session. End it first.');
    // Any turn drops the wait, and with it the work the agent was going to carry on by itself.
    if (row.quotaWait?.status === 'waiting') throw Error('That agent is waiting for its provider limit to reset.');
  }

  /** Waits for the agent's own work to end, then takes its next turn in one write. The user's words always go first. */
  async #nextTurn(id, cancelled) {
    const { h } = this;
    const free = row => row.state === 'waiting' && !row.run && !h.sending.has(id);
    for (;;) {
      cancelled.throwIfAborted();
      const row = h.records[id];
      this.#check(row);
      if (free(row) && !h.ending.has(id)) {
        const next = await h.change(rows => {
          cancelled.throwIfAborted();
          const current = rows[id];
          this.#check(current);
          if (!free(current)) return null;
          // `count` stays: a conference turn is not the user's word, so it buys no more messages between hobkins.
          const turns = (current.turns ?? 0) + 1;
          return Object.assign(current, { state: 'working', turns, run: turnRunId(id, turns), waiting: null });
        });
        if (next) return next;
      }
      await settledOrAborted(h.ending.get(id) ?? wait(BUSY_RETRY_MS), cancelled);
    }
  }

  /** Stops one exact run. It may not be admitted yet, and a run that ended has nothing to stop. */
  async #stopRun(runId, isOver) {
    const { runtime } = this.h;
    while (!isOver()) {
      const active = runtime.active.get(runId);
      if (active?.admitted) {
        try {
          await runtime.cancelExactRun(runId, active, { source: 'user', reason: STOPPED }, () => {});
        } catch {
          active.controller.abort();
        }
        return;
      }
      await wait(ADMISSION_RETRY_MS);
    }
  }

  async #send(id, { room, title, label, prompt, signal }, lifetime) {
    const { h } = this;
    const cancelled = AbortSignal.any([lifetime, signal]);
    cancelled.throwIfAborted();
    for (const text of [room, label, prompt]) {
      if (typeof text !== 'string' || !text.trim()) throw Error('Invalid conference turn request.');
    }
    const next = await this.#nextTurn(id, cancelled);
    const runId = next.run;
    h.startTurn(next, label, { kind: 'conference', id: room, title }, undefined, {}, undefined, undefined, prompt);
    let over = false;
    const ended = Promise.resolve(h.ending.get(id)).finally(() => { over = true; });
    await settledOrAborted(ended, cancelled);
    if (!over) {
      void this.#stopRun(runId, () => over);
      await Promise.race([ended, wait(STOP_SETTLE_MS, undefined, { ref: false })]);
      if (!over) return { status: 'interrupted', text: '', error: STOPPED };
    }
    const run = (await h.runtime.state()).runs[runId];
    const text = run?.result?.text ?? '';
    if (run?.status === 'completed' || run?.status === 'no_change') return { status: 'completed', text };
    const interrupted = run?.status === 'interrupted';
    const error = run?.result?.error ?? run?.error ?? (interrupted ? STOPPED : 'The turn did not finish.');
    return { status: interrupted ? 'interrupted' : 'failed', text, error: String(error) };
  }

  /** Brings back the subagents an agent spawned, each on its own real session: all of them, or none. */
  async #restoreSwarm(parentId, keys, signal, lifetime) {
    const { h } = this;
    const cancelled = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
    cancelled.throwIfAborted();
    checkSwarmParent(parentId);
    if (!Array.isArray(keys) || keys.length < FEWEST_RESTORED || keys.length > MOST_RESTORED) {
      throw Error(`Choose ${FEWEST_RESTORED} to ${MOST_RESTORED} agents to restore.`);
    }
    const agents = resolveRestorableSwarm(h.root, parentId, keys, { claudeProjectsDir: h.claudeProjectsDir }).map(record => ({
      key: record.key,
      spec: {
        name: record.name, cwd: record.cwd, engine: restoredEngine(record), summary: record.summary,
        piSessionFile: record.piSessionFile, claudeSessionId: record.claudeSessionId,
      },
    }));
    // Everything is checked before the first one is created.
    h.checkRestores(agents.map(({ spec }) => spec));
    const restored = [];
    try {
      for (const { key, spec } of agents) {
        cancelled.throwIfAborted();
        const { id, title } = await h.restoreFromSubagent(spec);
        restored.push({ key, id, name: title });
      }
      cancelled.throwIfAborted();
    } catch (error) {
      const ended = await Promise.allSettled(restored.map(({ id }) => h.end(id)));
      const left = restored.filter((_, index) => ended[index].status === 'rejected');
      if (left.length) throw Error(`${error.message} These could not be ended again: ${left.map(({ name }) => name).join(', ')}.`, { cause: error });
      throw error;
    }
    return restored;
  }

  /** One tool-free answer on the user's `high` tier. It is no agent's turn, so it shows in no chat. */
  async #facilitate({ system, prompt, signal }, lifetime) {
    const { h } = this;
    const cancelled = AbortSignal.any([lifetime, signal, AbortSignal.timeout(FACILITATOR_MS)]);
    cancelled.throwIfAborted();
    if (h.runner.stopped) throw Error('hobkin is stopping, so it starts nothing now.');
    if (typeof system !== 'string' || !system.trim()) throw Error('The facilitator needs its directions.');
    const { harness, model, effort } = h.binding({ kind: 'tier', tier: 'high' });
    const jobs = join(h.root, 'jobs');
    mkdirSync(jobs, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const result = await h.runner.runHarness({
      id, harness, model, effort, cwd: h.root, purpose: 'conference-facilitator', directions: system, prompt,
      sessionFile: join(jobs, `${id}.jsonl`), signal: cancelled,
    });
    cancelled.throwIfAborted();
    const text = result?.text?.trim();
    if (result?.status !== 'completed' || !text) throw Error(result?.error || 'The facilitator gave no answer.');
    return { text, model: result.model || model, effort: result.effort || effort };
  }

  /** The room's one report, written as a tracked background job so it is an ordinary Report. Resolves once writing starts. */
  async #delegateReport(brief, signal, lifetime) {
    const { runner, config, root } = this.h;
    const assertLive = () => { signal.throwIfAborted(); lifetime.throwIfAborted(); };
    assertLive();
    if (!ROOM.test(brief.room) || !brief.reviewed?.trim()) throw Error('Invalid conference handoff.');
    const id = `conference:${brief.room}`;
    const prompt = JSON.stringify(brief);
    assertPromptBytes(prompt, promptByteLimit(), 'Conference report brief');
    const jobs = join(root, 'jobs');
    mkdirSync(jobs, { recursive: true, mode: 0o700 });
    const harnessId = randomUUID();
    const { harness, model, effort } = this.h.binding({ kind: 'tier', tier: 'mid' });
    const binding = { harness, model, effort, cwd: root };
    const started = Promise.withResolvers();
    const { work } = runner.startTracked({
      id, kind: 'background', scheduleId: 'conference-room', title: brief.title, ...binding, harnessId,
    }, async stopped => {
      stopped.throwIfAborted();
      assertLive();
      const writing = runner.runHarness({
        id: harnessId, ...binding, purpose: 'conference-report', prompt,
        sessionFile: join(jobs, `${harnessId}.jsonl`),
        signal: AbortSignal.any([stopped, AbortSignal.timeout(REPORT_MS)]),
      }, { onEvent: event => runner.onActivity(id, event) });
      started.resolve();
      const result = await writing;
      if (result.status === 'completed' && !result.text?.trim()) throw Error('The conference writer returned no report.');
      return result;
    });
    // A room that already has its report, or a stopping hobkin, ends this without starting a writer.
    await Promise.race([started.promise, work.then(() => { throw Error('Report writer not admitted.'); })]);
  }
}
