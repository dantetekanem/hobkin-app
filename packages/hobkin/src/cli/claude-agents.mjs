import { stripVTControlCharacters } from 'node:util';
import { JobActivity } from './job-activity.mjs';
import { keptSteps } from './teams-agents.mjs';

/**
 * The subagents a Claude Code run starts, shown as a run's pi-extended-teams agents are (`046-teams-layer`, "Claude
 * Code's own subagents"). A wrapper: it turns what the host's Claude stream says of each subagent
 * (`host/src/claude-code/stream.ts`) into rows of the teams agents' own shape, so the rows under the input and the
 * navigator draw them unchanged. Display only: hobkin never starts, stops or messages them, and nothing here is
 * custody, a stop target or a cost.
 *
 * A row starts with its call (`subagent_start`). The subagent's own steps (`subagent_event`) and what Claude Code says
 * of it while it works (`subagent_progress`: its model, what its context holds, what it is doing and with which tool)
 * fill it in. Its report (`subagent_report`) or its call's own result ends it. One still out when its run ended is
 * unknown, since nothing of a run outlives it.
 */

const ORDER = ['running', 'unknown', 'failed', 'done'];
const MOST_ROWS = 24;
const MOST_ENDED_RUNS = 20;
// Each row's own feed keeps a few more steps than a row shows, and of each tool's output only what a row could show.
const MOST_FEED = 64;
const MOST_FEED_OUTPUT = 1000;
// A run never seen running in a refresh, and this old, has ended.
const UNSEEN_MS = 30000;
const NAME_CHARS = 80;
const TASK_CHARS = 2000;
const SLOT_CHARS = 60;
const MODEL_CHARS = 120;
const LEVEL_CHARS = 20;
const TOOL_CHARS = 80;
const PROGRESS_CHARS = 200;
const SUMMARY_CHARS = 400;

const clean = value => typeof value === 'string'
  ? stripVTControlCharacters(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '') : '';
const cut = (value, most) => {
  const text = clean(value).trim();
  return text ? text.slice(0, most) : undefined;
};
const oneLine = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ') : value);
const count = value => (Number.isFinite(value) && value > 0 ? Math.round(value) : undefined);
const fields = row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));

/** The words of a call's result. */
const resultText = result => (Array.isArray(result?.content) ? result.content : [])
  .filter(part => part?.type === 'text' && typeof part.text === 'string')
  .map(part => part.text)
  .join('\n');

/** A result's first line with words in it, without heading marks: the summary its row shows. */
function headline(text) {
  const line = text.split('\n').map(part => part.replace(/^#+\s*/, '').trim()).find(Boolean);
  return cut(line, SUMMARY_CHARS);
}

export class ClaudeAgents {
  /** By run id, in the order hobkin first saw each: its rows by call id, and whether it still runs. */
  runs = new Map();
  published = {};
  publishedText = '{}';
  dirty = false;

  constructor({ now = Date.now, mostSteps = 16 } = {}) {
    Object.assign(this, { now, mostSteps });
  }

  /** One event of a run, as hobkin received it. It is only read: nothing in it is changed or kept whole. */
  observe(runId, event) {
    try {
      if (this.follow(runId, event)) this.dirty = true;
    } catch {
      /* Display data must not fail execution. */
    }
  }

  follow(runId, event) {
    if (event?.type === 'subagent_start') return this.started(runId, event);
    const row = typeof event?.toolCallId === 'string' ? this.runs.get(runId)?.rows.get(event.toolCallId) : undefined;
    // What comes for a subagent after it ended changes nothing: its row says how it ended.
    if (row?.state !== 'running') return false;
    if (event.type === 'subagent_progress') return this.progressed(row, event);
    if (event.type === 'subagent_event') return this.stepped(row, event.event);
    if (event.type === 'subagent_report') return this.ended(row, event.ok !== false, cut(oneLine(event.summary), SUMMARY_CHARS));
    // The call's own result: a subagent that worked while its call ran, or one that could not start.
    if (event.type === 'tool_execution_end') return this.ended(row, event.isError !== true, headline(resultText(event.result)));
    return false;
  }

  started(runId, event) {
    const key = cut(event.toolCallId, 240);
    if (!key) return false;
    let run = this.runs.get(runId);
    if (!run) this.runs.set(runId, run = { rows: new Map(), createdAt: this.now(), seenActive: false, endedAt: undefined });
    if (run.rows.has(key)) return false;
    if (run.rows.size >= MOST_ROWS) {
      const ended = [...run.rows.values()].find(row => row.state !== 'running');
      if (!ended) return false;
      run.rows.delete(ended.key);
    }
    run.rows.set(key, {
      key,
      name: cut(oneLine(event.name), NAME_CHARS) ?? cut(event.agentType, NAME_CHARS) ?? 'An agent',
      task: cut(event.task, TASK_CHARS) ?? '',
      modelSlot: cut(event.agentType, SLOT_CHARS),
      model: cut(event.model, MODEL_CHARS),
      thinking: cut(event.thinking, LEVEL_CHARS),
      state: 'running',
      startedAt: this.now(),
      feed: new JobActivity({ now: this.now, most: MOST_FEED, mostOutput: MOST_FEED_OUTPUT }),
    });
    return true;
  }

  progressed(row, event) {
    const next = fields({
      model: cut(event.model, MODEL_CHARS),
      tokens: count(event.tokens),
      progress: cut(oneLine(event.doing), PROGRESS_CHARS),
      phase: cut(event.tool, TOOL_CHARS),
    });
    const changed = Object.entries(next).filter(([name, value]) => row[name] !== value);
    Object.assign(row, Object.fromEntries(changed));
    return changed.length > 0;
  }

  /** One of the subagent's own steps, as a Pi run gives it, for its feed. A tool it starts is what it does now. */
  stepped(row, step) {
    if (!step || typeof step !== 'object') return false;
    row.feed.accept(step);
    if (step.type === 'tool_execution_start') row.phase = cut(step.toolName, TOOL_CHARS) ?? row.phase;
    return true;
  }

  ended(row, ok, summary) {
    Object.assign(row, fields({ state: ok ? 'done' : 'failed', endedAt: this.now(), summary }));
    return true;
  }

  /**
   * The rows by run id. With `active`, the runs still running: one that was and no longer is has ended, and only the
   * 20 that ended last are kept. The same object comes back while nothing changed, so it is not sent again.
   */
  snapshot(active) {
    try {
      if (active && this.settle(active)) this.dirty = true;
      if (!this.dirty) return this.published;
      this.dirty = false;

      const withRows = [...this.runs].filter(([, run]) => run.rows.size);
      const next = Object.fromEntries(withRows.map(([id, run]) => [id, this.rowsOf(run)]));
      const text = JSON.stringify(next);
      if (text !== this.publishedText) {
        this.published = next;
        this.publishedText = text;
      }
    } catch {
      /* The rows stay as they were. */
    }
    return this.published;
  }

  settle(active) {
    if (!this.runs.size) return false;
    const now = this.now();
    let changed = false;
    let endedCount = 0;
    for (const [id, run] of this.runs) {
      if (active.has(id)) {
        run.seenActive = true;
      } else if (run.endedAt === undefined && (run.seenActive || now - run.createdAt > UNSEEN_MS)) {
        run.endedAt = now;
        changed = true;
      }
      if (run.endedAt !== undefined) endedCount += 1;
    }
    if (endedCount > MOST_ENDED_RUNS) {
      const ended = [...this.runs]
        .filter(([, run]) => run.endedAt !== undefined)
        .sort(([, a], [, b]) => a.endedAt - b.endedAt);
      for (const [id] of ended.slice(0, ended.length - MOST_ENDED_RUNS)) {
        this.runs.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  /** Running first, then those whose end hobkin never saw, then failures, then the rest, each in the order they started. */
  rowsOf(run) {
    return [...run.rows.values()]
      .map((row, index) => ({ row: this.project(run, row), index }))
      .sort((a, b) => ORDER.indexOf(a.row.state) - ORDER.indexOf(b.row.state) || a.index - b.index)
      .map(({ row }) => row);
  }

  /** One row as the window gets it, in the teams agents' own shape (`shared/protocol/teams.ts`). */
  project(run, row) {
    const state = row.state === 'running' && run.endedAt !== undefined ? 'unknown' : row.state;
    const running = state === 'running';
    const steps = keptSteps(row.feed, this.mostSteps);
    return fields({
      key: row.key,
      name: row.name,
      task: row.task,
      modelSlot: row.modelSlot,
      model: row.model,
      thinking: row.thinking,
      state,
      // What it does now holds only while it runs. What its context holds stays, as its last measure.
      phase: running ? row.phase : undefined,
      progress: running ? row.progress : undefined,
      tokens: row.tokens,
      startedAt: row.startedAt,
      endedAt: state === 'done' || state === 'failed' ? row.endedAt : undefined,
      summary: row.summary,
      from: 'claude',
      steps: steps.length ? steps : undefined,
    });
  }
}
