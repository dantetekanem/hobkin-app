import { statSync } from 'node:fs';
import { loadPiSdk } from './pi-installation.mjs';

// How full an agent's context is (the client's `_specs/083-context-meter`), read the way Pi's footer reads it: the tokens
// the conversation holds, the model's window, and whether the engine compacts by itself. Each engine's harness reads its
// own and sends each reading among the run's events as a `hobkin_context` event. The application keeps the latest by run
// and publishes them as `contexts`, and a run's result keeps its last.

/** The event a harness sends a reading in: `{ type: CONTEXT_EVENT, context }`. */
export const CONTEXT_EVENT = 'hobkin_context';

const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);
const positive = value => (Number.isSafeInteger(value) && value > 0 ? value : undefined);
const costField = sessionCostUsd => Number.isFinite(sessionCostUsd) && sessionCostUsd >= 0 ? { sessionCostUsd } : {};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A reading as the wire carries it, `{ engine, tokens, window, auto, compacting?, compactAt?, keepRecent?,
 * windowRemembered?, sessionCostUsd? }`, or null for anything that is not one. Tokens and window are whole counts or null, and only what
 * is known is kept. `windowRemembered` marks a window the last session on its model reported, which the host gives a
 * Claude Code session until it reports its own.
 */
export function contextReading(value) {
  if (typeof value !== 'object' || value === null) return null;

  const { engine, auto, compacting, compactAt, keepRecent, windowRemembered } = value;
  const tokens = value.tokens === null ? null : count(value.tokens);
  const window = value.window === null ? null : positive(value.window);
  if (engine !== 'pi' && engine !== 'claude' && engine !== 'antigravity') return null;
  if (tokens === undefined || window === undefined) return null;
  if (auto !== null && typeof auto !== 'boolean') return null;
  if (compactAt !== undefined && count(compactAt) === undefined) return null;
  if (keepRecent !== undefined && count(keepRecent) === undefined) return null;

  return {
    engine,
    tokens,
    window,
    auto,
    ...(compacting === true ? { compacting } : {}),
    ...(compactAt !== undefined ? { compactAt } : {}),
    ...(keepRecent !== undefined ? { keepRecent } : {}),
    ...costField(value.sessionCostUsd),
    ...(windowRemembered === true && window !== null ? { windowRemembered } : {}),
  };
}

/**
 * Pi's reading: `usage` is its `contextUsage` (`get_session_stats`, what its footer reads), whose tokens are null after a
 * compaction until the next reply. `auto` is its state's `autoCompactionEnabled`, `compaction` its compaction settings
 * for the run's model (`piCompactionSettings`), and Pi compacts by itself once the context holds more than the window
 * less the reserve (its `shouldCompact`). Null when Pi gives no window.
 */
export function piReading(usage, { auto = null, compaction = null, compacting = false, sessionCostUsd } = {}) {
  const window = positive(usage?.contextWindow);
  if (!window) return null;
  const tokens = Number.isFinite(usage.tokens) && usage.tokens >= 0 ? Math.round(usage.tokens) : null;
  const reserve = count(compaction?.reserveTokens);
  const keepRecent = count(compaction?.keepRecentTokens);
  // Pi's state says whether it compacts by itself, and its settings say so when there is no state.
  const settingsSay = typeof compaction?.enabled === 'boolean' ? compaction.enabled : null;
  return {
    engine: 'pi',
    tokens,
    window,
    auto: typeof auto === 'boolean' ? auto : settingsSay,
    ...costField(sessionCostUsd),
    ...(compacting ? { compacting: true } : {}),
    ...(reserve !== undefined ? { compactAt: Math.max(0, window - reserve) } : {}),
    ...(keepRecent !== undefined ? { keepRecent } : {}),
  };
}

/**
 * Pi's compaction settings for a run's folder and model, `{ enabled, reserveTokens, keepRecentTokens }`, as the run's own
 * Pi reads them from `agentDir` (Pi's own when not given) and the folder's `.pi`. Null when they cannot be read.
 */
export async function piCompactionSettings(cwd, model, agentDir) {
  try {
    const { SettingsManager } = await loadPiSdk();
    return SettingsManager.create(cwd, agentDir || undefined).getCompactionSettings(model ?? undefined);
  } catch {
    return null;
  }
}

/**
 * Keeps a Pi run's reading as its footer would show it. It asks Pi (`ask`, which answers its session stats or null) when
 * the turn starts, after each reply and after each compaction, one ask at a time: replies that end while one is out are
 * asked for once it is back. It tells `emit` each reading that differs from the last, `compacting` while a compaction
 * runs, and nothing once the turn has finished. Pi's events control the indicator independently of stats.
 */
export function piContextMeter({ ask, settings = null, auto = null, emit }) {
  const settingsRead = Promise.resolve(settings).catch(() => null);
  let last = null;
  let compacting = false;
  let asking = false;
  let again = false;
  let stale = false;
  let finished = false;

  const settled = (clearTokens = false) => {
    if (!last) return null;
    const { compacting: _, ...reading } = last;
    if (clearTokens) reading.tokens = null;
    return reading;
  };

  const tell = reading => {
    if (finished || !reading || same(reading, last)) return;
    last = reading;
    emit(reading);
  };

  const statsNow = async () => {
    try {
      return await ask();
    } catch {
      // Pi may be closing. The reading stays as it was.
      return null;
    }
  };

  const read = async () => {
    if (finished) return;
    if (asking) {
      again = true;
      return;
    }
    asking = true;
    try {
      do {
        again = false;
        stale = false;
        const stats = await statsNow();
        const compaction = await settingsRead;
        if (!stale) tell(piReading(stats?.contextUsage, { auto, compaction, compacting, sessionCostUsd: stats?.cost }));
      } while (again && !finished);
      return last;
    } finally {
      asking = false;
    }
  };

  return {
    // Durable admission shares the first session-stats read instead of taking a second snapshot.
    start: read,
    observe(record) {
      switch (record?.type) {
        case 'message_end':
          if (record.message?.role === 'assistant') void read();
          break;
        case 'compaction_start':
          compacting = true;
          if (last) tell({ ...last, compacting: true });
          break;
        case 'compaction_end': {
          compacting = false;
          const completed = !record.aborted && !record.errorMessage;
          // A successful compaction invalidates both the last count and any read already in flight.
          if (completed && asking) stale = true;
          tell(settled(completed));
          void read();
          break;
        }
      }
    },
    /** The turn is over: its last reading, from Pi's final stats when they have one. Nothing is told after this. */
    async finish(stats) {
      finished = true;
      const compaction = await settingsRead;
      return piReading(stats?.contextUsage, { auto, compaction, sessionCostUsd: stats?.cost }) ?? settled();
    },
  };
}

/** Older readings kept the cumulative estimate on the turn result only. Use it only for its own session. */
export function savedContext(value, cost, sessionId) {
  const reading = contextReading(value);
  if (!reading || reading.sessionCostUsd !== undefined || !sessionId || cost?.sessionId !== sessionId || cost.cumulative !== true) return reading;
  return { ...reading, ...costField(cost.usd) };
}

/** The last reading a run keeps: its result's, or the one it kept when it went to wait. Null when it has none. */
export function lastContext(run) {
  const result = run?.result;
  return savedContext(result?.context, result?.cost, result?.sessionId) ?? contextReading(run?.context);
}

/** `{ context }` for a row or a summary that has a reading, and nothing for one that has none. */
export const contextField = context => (context ? { context } : {});

const SESSION_SIZE_TTL_MS = 5_000;
const SESSION_SIZE_MAX = 256;
const sessionSizes = new Map();

/**
 * Cached on-disk byte size of a conversation's JSONL file so snapshot projection avoids repeated `statSync` calls.
 * Settled entries reuse their cached size until `revision` changes; active ones re-stat at most once per 5 seconds.
 */
export function sessionFileBytes(file, revision, active, now = Date.now(), stat = path => statSync(path, { throwIfNoEntry: false })) {
  if (typeof file !== 'string' || !file) return undefined;
  const cached = sessionSizes.get(file);
  if (cached && cached.revision === revision && (!active || now - cached.at < SESSION_SIZE_TTL_MS)) {
    return cached.bytes;
  }
  let bytes;
  try {
    const size = stat(file)?.size;
    if (Number.isSafeInteger(size) && size >= 0) bytes = size;
  } catch {
    bytes = undefined;
  }
  if (sessionSizes.has(file)) sessionSizes.delete(file);
  sessionSizes.set(file, { bytes, revision, at: now });
  if (sessionSizes.size > SESSION_SIZE_MAX) sessionSizes.delete(sessionSizes.keys().next().value);
  return bytes;
}

/** Reset cached session file sizes (for tests). */
export function clearSessionFileBytesCache() {
  sessionSizes.clear();
}

/** The application's readings of working runs, by run id: the latest of each, until the run no longer runs. */
export function createContexts() {
  const readings = new Map();
  return {
    /** Keeps a run's reading. True when it changed what is kept. */
    keep(id, context) {
      const reading = contextReading(context);
      if (!reading || same(readings.get(id), reading)) return false;
      readings.set(id, reading);
      return true;
    },
    /** A run's reading goes once the state says it no longer runs. One the state does not list yet keeps its own. */
    endStopped(runs) {
      for (const id of readings.keys()) {
        if (Object.hasOwn(runs, id) && runs[id]?.status !== 'running') readings.delete(id);
      }
    },
    /** Every reading by run id, or undefined while there is none, so a snapshot without any is as it was. */
    published() {
      return readings.size ? Object.fromEntries(readings) : undefined;
    },
  };
}
