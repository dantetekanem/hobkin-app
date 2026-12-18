import { lookTime } from './chat.mjs';
import { dailyLimit, readItems, readProjects, tokenEventsFrozen, tokenLabel } from './store.mjs';

const HOUR_MS = 3600000;
// Any rolling hour may use a 12th of the day. A heavy real hour is 12 starts at about 550k each, or 6.6m, so at 100m a day
// this stops a runaway hour and leaves real work alone. A 24th would stop it. The subscription has its own guards in `usage.mjs`.
const HOURS_OF_WORK = 12;
const RECENT_RUNS = 12;
const ENOUGH_RUNS = 3;
const DAY_MS = 24 * HOUR_MS;

/**
 * Only P3 has a start-count limit, across all its projects in a rolling week. P0, P1 and P2 use the token, start-gap and concurrency limits.
 * A pick is the user's own word and closing work only lands what exists, so neither counts here.
 */
export const startBudgets = {
  P3: { runs: 1, withinMs: 7 * DAY_MS, period: 'this week' },
};

/** What a run costs before Hobkin has seen enough like it: a little over the worst of real sessions, in fresh and cached tokens. */
export const firstGuess = {
  discover: { fresh: 500000, cached: 10000000 },
  study: { fresh: 300000, cached: 2000000 },
  // A run guide written from the project's docs and followed once in a tree, on the user's press.
  guide: { fresh: 300000, cached: 2000000 },
  look: { fresh: 300000, cached: 2000000 },
  ideas: { fresh: 200000, cached: 1000000 },
  // A deep read of the whole project on the strongest model, once a week.
  machines: { fresh: 1500000, cached: 6000000 },
  signals: { fresh: 200000, cached: 1000000 },
  watch: { fresh: 200000, cached: 1000000 },
  do: { fresh: 1000000, cached: 2500000 },
};

// Derived per-version summaries for frozen `tokens.jsonl` arrays, built once per file version.
const tokenSummaries = new WeakMap();

function summaryOf(events) {
  let summary = tokenSummaries.get(events);
  if (summary) return summary;
  const lastBySlug = new Map();
  const firstDoByKey = new Map();
  const realEvents = [];
  const holdEvents = [];
  for (const event of events) {
    const atMs = timeOf(event);
    const prev = lastBySlug.get(event.slug);
    if (prev === undefined || atMs > prev) lastBySlug.set(event.slug, atMs);
    if (event.lane === 'do') {
      const key = event.item ? itemKey(event) : event;
      const began = startOf(event);
      const prevStart = firstDoByKey.get(key);
      if (prevStart === undefined || began < prevStart) firstDoByKey.set(key, began);
    }
    if (!event.estimated && !event.usageIncomplete && event.tokens > 0) realEvents.push(event);
    if (event.cleanupUnknown || event.childAdmissionHold || event.incompleteEvents || event.usageIncomplete) holdEvents.push(event);
  }
  summary = { lastBySlug, firstDoByKey, realEvents, holdEvents };
  tokenSummaries.set(events, summary);
  return summary;
}

/** Cached last-run timestamp by project slug from the frozen token log. */
export function lastRunBySlug(root) {
  return summaryOf(tokenEventsFrozen(root)).lastBySlug;
}

/** Real runs only. A guess for a pane nobody could measure must not teach the plan its own guess. */
export function costHistory(root) {
  const { realEvents } = summaryOf(tokenEventsFrozen(root));
  if (!realEvents.length) return [];
  const levelOf = new Map(readProjects(root).map(({ slug, level }) => [slug, level]));
  return realEvents.map(({ kind, lane, level, slug, tokens, cached }) => ({ kind: kind ?? lane, level: level ?? levelOf.get(slug), tokens, cached }));
}

const upperQuartile = values => values.toSorted((left, right) => left - right)[Math.floor(values.length * 0.75)];

/** The upper quartile of recent runs like this one, because a plan that runs short is the one that overspends. */
export function estimateRun(history, { kind, level }) {
  const sameKind = history.filter(run => run.kind === kind);
  const similar = [sameKind.filter(run => run.level === level), sameKind].find(runs => runs.length >= ENOUGH_RUNS);
  const guess = firstGuess[kind];
  if (!similar) return guess;

  const recent = similar.slice(-RECENT_RUNS);
  const cached = recent.flatMap(run => (Number.isFinite(run.cached) ? [run.cached] : []));
  return { fresh: upperQuartile(recent.map(run => run.tokens)), cached: cached.length ? upperQuartile(cached) : guess.cached };
}

const totalOf = (list, field) => list.reduce((sum, entry) => sum + (entry[field] ?? 0), 0);
const sameDay = (left, right) => new Date(left).toDateString() === new Date(right).toDateString();

// A saved run's record is frozen and shared (`tokenEvents`), so the time it was spent is read once for the life of the record.
const spentAt = new WeakMap();
const timeOf = event => {
  if (!spentAt.has(event)) spentAt.set(event, Date.parse(event.at));
  return spentAt.get(event);
};

// When a saved run began. A record from before runs kept that stands in with when it ended.
const beganAt = new WeakMap();
const startOf = event => {
  if (!beganAt.has(event)) beganAt.set(event, event.startedAt ? Date.parse(event.startedAt) : timeOf(event));
  return beganAt.get(event);
};

/** Whether `time` falls on the local day of `now`, from that day's own midnights, so a day of 23 or 25 hours counts as it is. */
const onDayOf = now => {
  const day = new Date(now);
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  return time => time >= start && time < end;
};

/** The local midnight that ends the day of `now`, when the day's budget and its cap on changes start again. */
export const dayEndsAt = now => new Date(now).setHours(24, 0, 0, 0);

const itemKey = ({ slug, item }) => `${slug}:${item}`;

/**
 * When each item's first run began, ended or running, keyed by `slug:item`, so the keys are the items that ever ran. A record from before runs
 * named their item is keyed by the record itself, a run of its own. A run going now leaves its record only as it ends, so nothing is counted twice.
 */
function firstRuns(firstDoByKey, running, now) {
  const hasRunningDo = running.some(run => run.lane === 'do');
  if (!hasRunningDo) return firstDoByKey;
  const first = new Map(firstDoByKey);
  for (const run of running) {
    if (run.lane !== 'do') continue;
    const key = run.item ? itemKey(run) : run;
    const began = Date.parse(run.startedAt) || now;
    const prev = first.get(key);
    if (prev === undefined || began < prev) first.set(key, began);
  }
  return first;
}

/**
 * The new changes begun on the day of `now`: items whose first run began that day. What the user's cap on changes a day counts. A fix of
 * finished work is an item of its own and no new change, and a review, a note or a retry is a later run of its item.
 */
function changesOn(root, first, isToday) {
  const kinds = new Map();
  const kindOf = key => {
    const [slug, id] = key.split(':');
    if (!kinds.has(slug)) kinds.set(slug, new Map(readItems(root, slug).map(item => [item.id, item.kind])));
    return kinds.get(slug).get(id);
  };
  let count = 0;
  for (const [key, time] of first) {
    if (!isToday(time)) continue;
    // A run that names no item counts as a change of its own.
    if (typeof key !== 'string' || kindOf(key) !== 'pr-fix') count += 1;
  }
  return count;
}

function hasHelperHold(list, now, isToday) {
  for (const event of list) {
    if (event.cleanupUnknown || event.childAdmissionHold) return true;
    const incomplete = event.incompleteEvents;
    if (incomplete) {
      for (const at of Object.values(incomplete)) {
        const ms = Date.parse(at);
        if (isToday(ms) || now - ms < HOUR_MS) return true;
      }
    } else if (event.usageIncomplete) {
      const ms = timeOf(event);
      if (isToday(ms) || now - ms < HOUR_MS) return true;
    }
  }
  return false;
}

/**
 * Where today stands. A running agent counts for what it has spent so far, and what it is still expected to spend is held for it.
 * `changes` is the new changes begun today, as the user's cap counts them, and `ran` every item that has had a run, so a row can tell whether it
 * would begin a new one.
 */
export function budgetFor(root, mode, now, running = []) {
  const limit = dailyLimit(mode, now);
  const events = tokenEventsFrozen(root);
  const { firstDoByKey, holdEvents } = summaryOf(events);
  const isToday = onDayOf(now);
  let todayTokens = 0;
  let todayCached = 0;
  let maxRuns = 0;
  let hourTokens = 0;
  const hour = [];
  for (const event of events) {
    const atMs = timeOf(event);
    if (isToday(atMs)) {
      todayTokens += event.tokens ?? 0;
      todayCached += event.cached ?? 0;
      if (event.level === 'max') maxRuns += 1;
    }
    if (now - atMs < HOUR_MS) {
      hour.push(event);
      hourTokens += event.tokens ?? 0;
    }
  }
  let spending = 0;
  let runningCached = 0;
  let reserved = 0;
  for (const run of running) {
    spending += run.tokens ?? 0;
    runningCached += run.cached ?? 0;
    reserved += Math.max(0, (run.estimate?.fresh ?? 0) - (run.meter?.tokens ?? run.tokens ?? 0)) + (run.childReserved ?? 0);
  }
  const firstRunAt = firstRuns(firstDoByKey, running, now);
  const ran = new Set();
  for (const key of firstRunAt.keys()) {
    if (typeof key === 'string') ran.add(key);
  }
  return {
    limit,
    used: todayTokens + spending,
    cached: todayCached + runningCached,
    maxRuns,
    changes: changesOn(root, firstRunAt, isToday),
    ran,
    hourShare: limit / HOURS_OF_WORK,
    hourUsed: hourTokens + spending,
    hourEvents: hour,
    reserved,
    helperHold: hasHelperHold(running, now, isToday) || hasHelperHold(holdEvents, now, isToday),
  };
}

export const fitsDay = ({ limit, used, reserved }, fresh) => fresh <= limit - used - reserved;

/** An empty hour takes any run, or a low limit could never start one. */
export const fitsHour = ({ hourShare, hourUsed, reserved }, fresh) => fresh <= hourShare - hourUsed - reserved || hourUsed + reserved === 0;

/** When enough of this hour's tokens have aged out for a run of `fresh` tokens to fit. */
export function hourFreesAt({ hourEvents, hourShare, hourUsed }, fresh, now) {
  let used = hourUsed;
  let at = now;
  for (const event of hourEvents.toSorted((left, right) => left.at.localeCompare(right.at))) {
    if (used + fresh <= hourShare) break;
    used -= event.tokens;
    at = Date.parse(event.at) + HOUR_MS;
  }
  return at;
}

export const dayLine = ({ used, limit }) => `Paused for today: ${tokenLabel(used)} of the ${tokenLabel(limit)} daily limit used. Resumes tomorrow.`;

export const hourShareOf = limit => limit / HOURS_OF_WORK;

/** A start counts while it is inside its priority's window. One for a priority with no budget never counts. */
const startTimeOf = start => (typeof start.atMs === 'number' ? start.atMs : Date.parse(start.at));
const stillCounts = now => start => {
  const withinMs = startBudgets[start.priority]?.withinMs ?? 0;
  return now - startTimeOf(start) < withinMs;
};

function spentWords(priority, { runs, period }) {
  const had = runs === 1 ? 'its run' : `its ${runs} runs`;
  return `${priority} has had ${had} ${period}`;
}

/** The priorities that have had all their runs inside their window at `now`, each with the words a row of theirs waits on. */
export function outOfStarts(starts, now) {
  const spent = {};
  for (const [priority, budget] of Object.entries(startBudgets)) {
    let had = 0;
    for (const start of starts) {
      if (start.priority === priority && now - startTimeOf(start) < budget.withinMs) had += 1;
    }
    if (had >= budget.runs) spent[priority] = spentWords(priority, budget);
  }
  return spent;
}

/** The starts that still count once this one is added, so the list is never longer than its windows. */
export function withStart(starts, priority, now) {
  const start = { at: new Date(now).toISOString(), priority };
  return [...starts, start].filter(stillCounts(now));
}

/** Always the limit that was really hit, with its real numbers. A daily figure alone reads as the day being gone. */
export function hourLine(budget, fresh, now) {
  const { used, limit, hourUsed, hourShare } = budget;
  const resumes = lookTime(hourFreesAt(budget, fresh, now), now);
  return `Paused for the hour: ${tokenLabel(hourUsed)} of the ${tokenLabel(hourShare)} hourly share used. Today ${tokenLabel(used)} of ${tokenLabel(limit)}. Resumes around ${resumes}.`;
}
