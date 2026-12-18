import { existsSync } from 'node:fs';
import { costHistory, estimateRun, fitsDay, fitsHour, hourShareOf, outOfStarts, startBudgets } from './budget.mjs';
import { lookTime } from './chat.mjs';
import {
  beginsAChange, canStart, countsAgainst, discoveryEntry, goalLookEntry, ideasEntry, ideasWanted, lensEntry, MAX_RUNS_A_DAY, MAX_RUNS_AT_ONCE, newWorkByItself, retryAt, signalsEntry, skipsTheHour,
  startBudgetWait, startGap, startsNewWork, waitsOnItsProject, watchRule, workOf,
} from './plan.mjs';
import { readSignals } from './signals.mjs';
import { holdsProject } from './ship.mjs';
import { chosenProjects, dailyLimit, grades, hasWorkToShow, isGoal, isWorkHourOpen, lookEveryHours, paths, readDiscovery, readState, tokenEventsFrozen } from './store.mjs';

export const FORECAST_HOURS = 8;
const MINUTE_MS = 60000;
const HOUR_MS = 60 * MINUTE_MS;
const RECENT_RUNS = 12;
const ENOUGH_RUNS = 3;
// How long a run takes before three like it have been timed. Over 157 real runs measured on 2026-11-03, the middle item took about 10 minutes and the middle look about 4. Discovery had no measure.
const firstGuessMs = { do: 10 * MINUTE_MS, discover: 15 * MINUTE_MS, look: 4 * MINUTE_MS };

const runKind = ({ lane, kind }) => (lane === 'do' ? 'do' : kind);
const gradeRank = grade => grades.indexOf(grade);
const middleOf = values => values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)];
const byRank = (left, right) => left.rank - right.rank || left.at - right.at;
const nextMidnight = time => new Date(time).setHours(24, 0, 0, 0);
const counted = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The middle of the last few runs of each kind. The token record a run leaves as it ends says when it began, and every reader has that file already.
 * The runtime's own records hold both times too, but only an open owner can read them, and the event log is too big to read on every tick.
 */
function runLengths(root) {
  const byKind = new Map();
  for (const run of tokenEventsFrozen(root)) {
    if (!run.startedAt) continue;
    let list = byKind.get(run.kind);
    if (!list) {
      list = [];
      byKind.set(run.kind, list);
    }
    list.push(run);
  }
  const cache = new Map();
  return kind => {
    if (cache.has(kind)) return cache.get(kind);
    const list = byKind.get(kind);
    let length;
    if (list && list.length >= ENOUGH_RUNS) {
      const recent = list.slice(-RECENT_RUNS).map(({ at, startedAt }) => Date.parse(at) - Date.parse(startedAt));
      length = middleOf(recent);
    } else {
      length = firstGuessMs[kind] ?? firstGuessMs.look;
    }
    cache.set(kind, length);
    return length;
  };
}

// The first minute in the window a rule holds. Each one only grows truer with time, so halving the window finds it in a few asks.
function firstDue(rule, from, to) {
  if (!rule(to)) return null;
  if (rule(from)) return from;

  let early = from;
  let late = to;
  while (late - early > MINUTE_MS) {
    const middle = early + Math.ceil((late - early) / 2 / MINUTE_MS) * MINUTE_MS;
    if (rule(middle)) late = middle;
    else early = middle;
  }
  return late;
}

/** The looks that come due later in the window, by the plan's own rules. One due now is in the plan already, and the look after it comes from the playing. */
function lookRules(root, { mode, budget }, projects, running) {
  const discovery = mode.folder ? readDiscovery(root) : null;
  const hasWork = mode.folder ? hasWorkToShow(root) : false;
  const rules = [now => discoveryEntry({ root, mode, now, running, discovery, hasWork })[0]];
  for (const project of projects) {
    const state = readState(root, project.slug);
    const studied = existsSync(paths(root, project.slug).project);
    // A goal has the one look of its own, once its study is done.
    if (isGoal(project)) {
      if (studied) rules.push(now => goalLookEntry(project, state, now, false));
      continue;
    }
    const signals = readSignals(root, project.slug);
    rules.push(watchRule(project, state, root, false, signals));
    if (!studied) continue;

    const wanted = ideasWanted(root, project.slug, budget);
    rules.push(now => lensEntry(project, state, now, false));
    if (wanted) rules.push(now => ideasEntry(project, state, { root, now, budget, wanted }));
    rules.push(now => signalsEntry(project, state, { root, now, signals }, false));
  }

  return rules;
}

function laterLooks(rules, entries, start, end) {
  const known = new Set(entries.map(({ key }) => key));
  return rules.flatMap(rule => {
    const at = firstDue(rule, start, end - MINUTE_MS);
    const entry = at === null ? null : rule(at);
    return entry && !known.has(entry.key) ? [{ entry, at }] : [];
  });
}

/**
 * Why a row cannot start this minute, or null when it can. A priority that has had its runs holds its rows whatever the hour has left. The user's
 * hours and cap on changes a day hold what would start by itself, as the plan's own wait does (`workloadWait`).
 */
function refused(row, { mode, busy, day, hour, spent, open, cap, ran }) {
  if (!open && newWorkByItself(row)) return 'hours';
  const maxRunning = busy.filter(run => run.level === 'max').length;
  const maxFull = row.level === 'max' && (maxRunning >= MAX_RUNS_AT_ONCE || day.maxRuns >= MAX_RUNS_A_DAY);
  const projectBusy = waitsOnItsProject(row, busy.filter(run => run.slug === row.slug));
  if (maxFull || projectBusy) return 'pace';
  if (!fitsDay(day, row.estimate.fresh)) return 'day';
  if (cap !== null && day.changes >= cap && newWorkByItself(row) && beginsAChange(row, ran)) return 'cap';
  if (startBudgetWait({ mode, spent }, row)) return 'priority';
  if (skipsTheHour(row) || fitsHour(hour, row.estimate.fresh)) return null;
  return 'hour';
}

const spentInTheHourTo = (spends, at) => spends
  .filter(spend => spend.at > at - HOUR_MS && spend.at <= at)
  .reduce((sum, spend) => sum + spend.fresh, 0);

// What held the most minutes back. A tie goes to the agents' pace, then the hour, then the pace by priority, then the user's hours and their cap.
const mostHeld = held => ['pace', 'hour', 'priority', 'hours', 'cap'].reduce((most, kind) => (held[kind] > held[most] ? kind : most));

/**
 * A minute at a time, as the owner's ticks go: the top row that can start does, while an agent is free, the gap between starts has passed and the budget allows it.
 * A row that starts by itself spends its priority's runs, and a run had long enough ago gives its place back, inside the window too.
 */
function play({ plan: { mode, budget, agents, workload }, queue, from, start, end, snapshotAt = null, running, lengthOf, nextLook }) {
  const active = running.map(run => ({
    ...run,
    until: Math.max(start + MINUTE_MS, (Date.parse(run.startedAt) || start) + lengthOf(run.kind ?? run.lane)),
  }));
  // What the last hour spent, and what each running agent is expected to spend in all, as the plan counts them.
  const spends = [
    ...budget.hourEvents.map(({ at, tokens }) => ({ at: Date.parse(at), fresh: tokens })),
    ...running.map(run => ({ at: start, fresh: Math.max(run.tokens ?? 0, run.estimate?.fresh ?? 0) })),
  ];
  let day = {
    limit: budget.limit,
    used: budget.used + budget.reserved,
    reserved: 0,
    maxRuns: budget.maxRuns + running.filter(run => run.level === 'max').length,
    // New changes begun today, running ones among them, as the plan counts them for the cap.
    changes: budget.changes ?? 0,
  };
  // Every item that has had a run: a later run of one begins no new change.
  const ran = new Set(budget.ran ?? []);
  // A plan made before the workload existed holds nothing by it.
  const { hours = null, changesADay: cap = null } = workload ?? {};
  // The budget is today's, so a stop that ends after midnight starts the next day with all of it.
  let midnight = nextMidnight(from);
  let lastStart = -Infinity;
  let counted = mode.countedStarts.map(({ at, priority }) => ({ atMs: Date.parse(at), priority }));
  let why = null;
  const held = { hour: 0, pace: 0, priority: 0, hours: 0, cap: 0 };
  const started = [];
  let earlySnapshot = null;
  const takeSnapshot = boundary => {
    const left = queue.some(row => row.at <= boundary - HOUR_MS);
    const limit = !left ? null : (why === 'day' ? 'day' : mostHeld(held));
    return { started: started.slice(), limit };
  };

  for (let at = start; at < end; at += MINUTE_MS) {
    if (snapshotAt !== null && earlySnapshot === null && at >= snapshotAt) {
      earlySnapshot = takeSnapshot(snapshotAt);
    }
    if (at >= midnight) {
      day = { limit: dailyLimit(mode, at), used: 0, reserved: 0, maxRuns: 0, changes: 0 };
      midnight = nextMidnight(at);
    }
    const due = queue.filter(row => row.at <= at);
    if (!due.length) continue;

    const busy = active.filter(run => run.until > at);
    const hour = { hourShare: hourShareOf(day.limit), hourUsed: spentInTheHourTo(spends, at), reserved: 0 };
    const limits = { mode, busy, day, hour, spent: outOfStarts(counted, at), open: isWorkHourOpen(hours, at), cap, ran };
    const paced = busy.length >= agents || at - lastStart < startGap(mode, busy);
    let next = null;
    let firstRefusal = null;
    if (!paced) {
      for (let i = 0; i < due.length; i += 1) {
        const reason = refused(due[i], limits);
        if (!reason) {
          next = due[i];
          break;
        }
        if (i === 0) firstRefusal = reason;
      }
    }
    if (!next) {
      why = paced ? 'pace' : firstRefusal;
      held[why] = (held[why] ?? 0) + 1;
      continue;
    }

    queue.splice(queue.indexOf(next), 1);
    const change = beginsAChange(next, ran);
    started.push({ ...next, startedAt: at, change });
    if (next.lane === 'do' && next.item) ran.add(`${next.slug}:${next.item.id}`);
    lastStart = at;
    const priority = countsAgainst(next);
    if (priority) {
      counted.push({ atMs: at, priority });
      counted = counted.filter(entry => at - entry.atMs < (startBudgets[entry.priority]?.withinMs ?? 0));
    }
    day.used += next.estimate.fresh;
    if (next.level === 'max') day.maxRuns += 1;
    if (change) day.changes += 1;
    spends.push({ at, fresh: next.estimate.fresh });
    active.push({ slug: next.slug, lane: next.lane, level: next.level, ...(next.lane === 'do' ? workOf(next) : {}), until: at + lengthOf(runKind(next)) });

    const look = nextLook(next, at);
    if (look) {
      queue.push(look);
      queue.sort(byRank);
    }
  }

  const finalSnapshot = takeSnapshot(end);
  return snapshotAt !== null
    ? { atBoundary: earlySnapshot ?? finalSnapshot, started }
    : { atBoundary: finalSnapshot, started };
}

// Turning work mode on ends a pause by hand, so with it off only a limit that ends by itself holds anything.
function stopThatHolds(pause, mode) {
  if (['usage', 'chosen'].includes(pause?.kind)) return pause;
  return pause?.kind === 'hand' && mode.enabled ? pause : null;
}

/** The first minute anything can start: now, when the stop ends, or never in this window for a stop with no end. */
function firstStart(stop, until, from, end) {
  if (!stop) return from;
  if (!until) return end;
  return Math.max(from, Math.ceil(until / MINUTE_MS) * MINUTE_MS);
}

/** What holds the number down, the strongest first. */
function holdOf(stop, limit, shippingHolds, mode) {
  if (stop) return stop.kind;
  if (limit) return limit;
  if (shippingHolds) return 'ship';
  return mode.autoPick ? null : 'picks';
}

/** One line, the same in the Work tab, the reply to start and the status. It counts as if the mode were on, and the status says whether it is. */
function forecastLine({ jobs, grades: byGrade, agents, limit, until }, now) {
  // A time says only today or tomorrow, so one past the window goes unsaid.
  const when = until && Date.parse(until) - now <= FORECAST_HOURS * HOUR_MS ? ` until ${lookTime(until, now)}` : '';
  // Shipping first has a line of its own wherever this one shows, so it adds no sentence here.
  const why = {
    hand: 'Paused by hand until hobkin work resume.',
    usage: `Paused by a usage limit${when}.`,
    chosen: `Paused to protect the subscription${when}, as you chose.`,
    day: 'The daily budget caps it.',
    hour: 'The hourly share caps it.',
    priority: 'The pace by priority caps it.',
    pace: 'More is due than fits.',
    picks: 'Auto-pick is off, so only picks and work on finished branches start.',
    hours: 'Work hours hold it.',
    cap: 'The cap on changes a day holds it.',
  }[limit];
  const counts = [
    `about ${counted(jobs, 'job')}`,
    ...grades.filter(grade => byGrade[grade]).map(grade => `${byGrade[grade]} ${grade}`),
    `${counted(agents, 'agent')} at a time`,
  ];
  const nothing = limit ? 'nothing starts' : 'nothing is due';
  const said = jobs ? counts.join(' · ') : nothing;
  return [`Next ${FORECAST_HOURS}h: ${said}.`, why].filter(Boolean).join(' ');
}

/**
 * About how many runs work mode starts in the next 8 hours, by grade, and what holds the number down. Pure code over what is on disk, so it spends no tokens.
 * It plays the plan forward: what is ready and what comes due goes to the agents in queue order, inside the budget and every stop.
 * The outlook plays the same way to midnight: about how many more new changes begin today, as the cap counts them, and when the next one starts in what it saw.
 */
export function forecastAndOutlook(root, plan, { now = Date.now(), running = [] } = {}) {
  const { mode, pause, entries, agents, shipFirst: shipping } = plan;
  const from = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const end = from + FORECAST_HOURS * HOUR_MS;
  const midnight = nextMidnight(from);
  const stop = stopThatHolds(pause, mode);
  const until = stop?.until ? new Date(stop.until).getTime() : null;

  const ready = entries.filter(row => canStart(mode, row) && !row.paused);
  const heldAtStart = shipping.holding && entries.some(row => row.held && !row.paused && canStart(mode, { ...row, held: false }));
  const history = costHistory(root);
  const estimates = new Map();
  const estimateOf = (kind, level) => {
    const key = `${kind}\0${level}`;
    if (!estimates.has(key)) estimates.set(key, estimateRun(history, { kind, level }));
    return estimates.get(key);
  };
  const projects = new Map(chosenProjects(root).filter(({ paused }) => !paused).map(project => [project.slug, project]));
  const skippedSet = new Set(mode.queueSkipped);
  // What comes due later goes behind the user's picks and what is ready at its grade, the first due first.
  const rankOf = grade => ready.findLastIndex(row => row.picked || gradeRank(row.grade) <= gradeRank(grade)) + 0.5;
  const job = (entry, at) => ({
    ...entry,
    at,
    rank: rankOf(entry.grade),
    estimate: estimateOf(runKind(entry), entry.level),
  });
  const lengthOf = runLengths(root);
  const horizon = Math.max(end, midnight);
  const start = firstStart(stop, until, from, horizon);
  let shippingHolds = heldAtStart;
  const wanted = (entry, due) => {
    if (!mode.autoPick || skippedSet.has(entry.key)) return false;
    if (!holdsProject(shipping, entry.slug) || !startsNewWork(entry)) return true;
    if (due < end) shippingHolds = true;
    return false;
  };
  // A look stamps its time as it starts, so the next on its project comes due a full pace later. A first study has a look straight after it.
  const nextLook = ({ slug, kind }, at) => {
    const project = projects.get(slug);
    if (!project || !['study', 'look'].includes(kind)) return null;
    const due = at + (kind === 'look' ? lookEveryHours(project) * HOUR_MS : 0);
    const entry = lensEntry(project, {}, due, false);
    return due < horizon && wanted(entry, due) ? job(entry, due) : null;
  };
  const nothingStarts = start >= horizon;
  const readyJobs = nothingStarts ? [] : ready.map((row, rank) => ({ ...row, rank, at: Math.max(start, retryAt(row) ?? start) }));
  const comingJobs = nothingStarts ? [] : laterLooks(lookRules(root, plan, projects.values(), running), entries, start, horizon)
    .filter(({ entry, at }) => wanted(entry, at))
    .map(({ entry, at }) => job(entry, at));
  const queue = [...readyJobs, ...comingJobs].toSorted(byRank);
  const played = play({
    plan,
    queue,
    from,
    start,
    end: horizon,
    snapshotAt: midnight > end ? end : null,
    running,
    lengthOf,
    nextLook,
  });
  const { started, limit } = start >= end ? { started: [], limit: null } : played.atBoundary;
  const toMidnight = midnight <= end ? started : played.started;
  const changes = toMidnight.filter(row => row.change);

  const forecast = {
    hours: FORECAST_HOURS,
    jobs: started.length,
    grades: Object.fromEntries(grades.map(grade => [grade, started.filter(row => row.grade === grade).length])),
    agents,
    limit: holdOf(stop, limit, shippingHolds, mode),
    until: until === null ? null : new Date(until).toISOString(),
  };
  const outlook = {
    startedToday: plan.budget.changes ?? 0,
    moreToday: changes.filter(row => row.startedAt < midnight).length,
    nextAt: changes.length ? new Date(Math.max(now, changes[0].startedAt)).toISOString() : null,
  };
  return { forecast: { ...forecast, line: forecastLine(forecast, now) }, outlook };
}

export const forecastWork = (root, plan, options) => forecastAndOutlook(root, plan, options).forecast;

// The dashboard asks for its status every second, and the forecast plays the window a minute at a time, so within a minute only what it counts can change it.
const lastForecasts = new Map();

/** The forecast and the outlook for a caller that asks often: worked out again with each new minute, or as soon as the mode, the queue or what is running changes. */
export function lookAheadEachMinute(root, plan, { now = Date.now(), running = [] } = {}) {
  const key = JSON.stringify([
    Math.floor(now / MINUTE_MS),
    plan.mode,
    plan.pause,
    plan.shipFirst.heldProjects,
    plan.agents,
    plan.entries.map(({ key: row, grade, waiting, held }) => [row, grade, waiting, held]),
    running.map(({ id, startedAt }) => [id, startedAt]),
  ]);
  const last = lastForecasts.get(root);
  if (last?.key === key) return last.ahead;

  const ahead = forecastAndOutlook(root, plan, { now, running });
  lastForecasts.set(root, { key, ahead });
  return ahead;
}

export const forecastEachMinute = (root, plan, options) => lookAheadEachMinute(root, plan, options).forecast;
