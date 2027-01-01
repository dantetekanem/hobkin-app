import { modelsView } from './models.mjs';
import { taskView } from './tasks.mjs';
import { autonomyView } from '../autonomy.mjs';
import { userDay } from '../desk.mjs';
import { AWAY_GAP_MS, localDay, readEvents } from '../events.mjs';
import { readMemories } from '../memories.mjs';
import { readMemoryUse } from '../memory-use.mjs';
import { OUTWARD_VERDICTS } from '../outward.mjs';

const DAY_MS = 86400000;
const MINUTE_MS = 60000;
const QUESTION_ENDS = ['answered', 'settled', 'handed', 'later', 'open'];
// The terminal's sheet says `escaped` for a question the user closed without an answer.
const SHEET_ENDS = { answered: 'answered', escaped: 'dismissed', expired: 'expired' };
const WHERE = ['away', 'on', 'unknown'];

const timeOf = ({ at }) => Date.parse(at);
const ofType = (events, ...types) => events.filter(event => types.includes(event.type));
const zeros = keys => Object.fromEntries(keys.map(key => [key, 0]));
const hours = () => Array.from({ length: 24 }, () => 0);
const pad = number => String(number).padStart(2, '0');
const clock = time => `${pad(new Date(time).getHours())}:${pad(new Date(time).getMinutes())}`;
// Presence counts by the user's day, which turns at 04:00 as the desk's does, so a night past midnight belongs to the day it started.
const presenceDay = time => userDay(time).date;

function tally(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Object.fromEntries(counts);
}

function median(values) {
  const sorted = values.filter(Number.isFinite).toSorted((left, right) => left - right);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const byDay = (rows, summary) => Object.fromEntries([...Map.groupBy(rows, ({ day }) => day)].map(([day, own]) => [day, summary(own)]));

/** The sightings that say something: each day's first, and each return after a gap. A second first on the same day after a short gap is neither. */
function sightings(events) {
  const daysWithFirst = new Set();
  return ofType(events, 'presence').filter(event => {
    const day = presenceDay(timeOf(event));
    const daysFirst = event.kind === 'first' && !daysWithFirst.has(day);
    if (daysFirst) daysWithFirst.add(day);
    return daysFirst || event.awayMs >= AWAY_GAP_MS;
  });
}

/**
 * Whether the user was away at a time: inside a gap a sighting closed, on between the earliest and the latest sighting otherwise, and
 * unknown outside them, since a gap still open has no sighting yet.
 */
function whereWasTheUser(seen) {
  const rawGaps = [];
  for (const event of seen) {
    if (Number.isFinite(event.awayMs)) {
      const back = timeOf(event);
      const left = back - event.awayMs;
      if (left < back) rawGaps.push([left, back]);
    }
  }
  rawGaps.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const gaps = [];
  for (const [left, back] of rawGaps) {
    const last = gaps[gaps.length - 1];
    if (last && left <= last[1]) {
      if (back > last[1]) last[1] = back;
    } else {
      gaps.push([left, back]);
    }
  }
  const from = seen.length ? timeOf(seen[0]) - (seen[0].awayMs ?? 0) : Infinity;
  const to = seen.length ? timeOf(seen.at(-1)) : -Infinity;
  return time => {
    let lo = 0;
    let hi = gaps.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [left, back] = gaps[mid];
      if (time < left) hi = mid - 1;
      else if (time >= back) lo = mid + 1;
      else return 'away';
    }
    return time >= from && time <= to ? 'on' : 'unknown';
  };
}

/** From each sighting to when the user left before the next one. The last stretch has no end yet, so it is not one. */
const stretchesOn = seen => seen.flatMap((event, index) => {
  const next = seen[index + 1];
  const left = next && Number.isFinite(next.awayMs) ? timeOf(next) - next.awayMs : NaN;
  return left > timeOf(event) ? [[timeOf(event), left]] : [];
});

/** A stretch cut at each local hour, so it can be added up by day and by hour. */
function* byHourOf([start, end]) {
  for (let time = start; time < end;) {
    const nextHour = new Date(time);
    nextHour.setMinutes(60, 0, 0);
    const until = Math.min(end, nextHour.getTime());
    yield { day: presenceDay(time), hour: new Date(time).getHours(), ms: until - time };
    time = until;
  }
}

// What a filed question is about: its key, and its kind when a standing rule could have settled it (decisions.mjs).
const topicsOf = ({ topic, kindTopic }) => [topic, kindTopic].filter(Boolean);

/**
 * When each topic was first answered, by the user or by its default, among the questions filed in these events. A question filed on a topic
 * after that is a repeat: a filed one is one no rule settled, since a rule files nothing.
 */
function firstAnswers(events) {
  const topicsById = new Map(ofType(events, 'decision_filed').map(event => [event.id, topicsOf(event)]));
  const first = new Map();
  for (const event of ofType(events, 'decision_answered', 'decision_defaulted')) {
    const answeredAt = timeOf(event);
    for (const topic of topicsById.get(event.id) ?? []) {
      first.set(topic, Math.min(first.get(topic) ?? Infinity, answeredAt));
    }
  }
  return first;
}

function questions(events) {
  const byType = new Map();
  for (const event of events) {
    let list = byType.get(event.type);
    if (!list) byType.set(event.type, list = []);
    list.push(event);
  }
  const typeOf = type => byType.get(type) ?? [];
  const presenceEvents = typeOf('presence');
  const daysWithFirst = new Set();
  const seen = presenceEvents.filter(event => {
    const day = presenceDay(timeOf(event));
    const daysFirst = event.kind === 'first' && !daysWithFirst.has(day);
    if (daysFirst) daysWithFirst.add(day);
    return daysFirst || event.awayMs >= AWAY_GAP_MS;
  });
  const where = whereWasTheUser(seen);
  const decisionAnswered = typeOf('decision_answered');
  const decisionDefaulted = typeOf('decision_defaulted');
  const decisionFiled = typeOf('decision_filed');
  const answered = new Map(decisionAnswered.map(event => [event.id, event]));
  // Settled without the user's word: by evidence of it done, or by its pick at its deadline.
  const settled = new Set();
  for (const event of typeOf('action_settled')) settled.add(event.id);
  for (const event of decisionDefaulted) settled.add(event.id);
  const handed = new Set(typeOf('action_handed').map(({ id }) => id));
  const topicsById = new Map(decisionFiled.map(event => [event.id, topicsOf(event)]));
  const answeredFirst = new Map();
  for (const list of [decisionAnswered, decisionDefaulted]) {
    for (const event of list) {
      const answeredAt = timeOf(event);
      for (const topic of topicsById.get(event.id) ?? []) {
        answeredFirst.set(topic, Math.min(answeredFirst.get(topic) ?? Infinity, answeredAt));
      }
    }
  }
  // A question the main agent asked in Chat is filed only when the user puts it off, so one still open is waiting for later.
  const endOf = ({ id, source }) => {
    if (answered.has(id)) return 'answered';
    if (settled.has(id)) return 'settled';
    if (handed.has(id)) return 'handed';
    return source === 'chat' ? 'later' : 'open';
  };
  const asked = decisionFiled.map(event => {
    const atMs = timeOf(event);
    return {
      day: localDay(event.at),
      source: event.source ?? 'unknown',
      ended: endOf(event),
      where: where(atMs),
      ms: answered.get(event.id)?.ms,
      repeat: topicsOf(event).some(topic => answeredFirst.get(topic) < atMs),
    };
  });
  const summary = own => ({
    asked: own.length,
    bySource: tally(own.map(({ source }) => source)),
    ended: { ...zeros(QUESTION_ENDS), ...tally(own.map(({ ended }) => ended)) },
    whileAway: { ...zeros(WHERE), ...tally(own.map(({ where }) => where)) },
    repeats: own.filter(({ repeat }) => repeat).length,
  });
  const sheetEnds = typeOf('question_ended');
  // Answered with nothing filed: from an answer of the last 30 days, or by a standing rule (decisions.mjs).
  const recalled = typeOf('decision_recalled');
  const byRule = recalled.filter(({ by }) => by === 'rule').length;

  return {
    ...summary(asked),
    medianAnswerMs: median(asked.map(({ ms }) => ms)),
    notAsked: { earlierAnswer: recalled.length - byRule, standingRule: byRule },
    byDay: byDay(asked, summary),
    sheet: {
      shown: typeOf('question_shown').length,
      ended: { ...zeros(Object.values(SHEET_ENDS)), ...tally(sheetEnds.flatMap(({ how }) => (Object.hasOwn(SHEET_ENDS, how) ? [SHEET_ENDS[how]] : []))) },
      medianAnswerMs: median(sheetEnds.filter(({ how }) => how === 'answered').map(({ ms }) => ms)),
    },
  };
}

const DESK_LEVELS = ['P0', 'P1', 'P2', 'P3'];

/**
 * What the desk did (075): the items it held for a digest or a pause, or only logged, the ones it let reach Chat on their own, which are
 * its interruptions, and the digests with the items they carried.
 */
function desk(events) {
  let held = 0;
  let interruptionsCount = 0;
  let digestsCount = 0;
  let digestedCount = 0;
  const heldByLevel = zeros(DESK_LEVELS);
  const interruptionsByLevel = zeros(DESK_LEVELS);
  const days = new Map();
  const bucketOf = at => {
    const day = localDay(at);
    let bucket = days.get(day);
    if (!bucket) {
      bucket = { held: 0, interruptions: 0, digests: 0, digested: 0 };
      days.set(day, bucket);
    }
    return bucket;
  };
  for (const event of events) {
    if (event.type === 'desk_held') {
      held += 1;
      heldByLevel[event.level] = (heldByLevel[event.level] ?? 0) + 1;
      bucketOf(event.at).held += 1;
    } else if (event.type === 'desk_posted') {
      interruptionsCount += 1;
      interruptionsByLevel[event.level] = (interruptionsByLevel[event.level] ?? 0) + 1;
      bucketOf(event.at).interruptions += 1;
    } else if (event.type === 'digest_posted') {
      const items = Number.isFinite(event.items) ? event.items : 0;
      digestsCount += 1;
      digestedCount += items;
      const bucket = bucketOf(event.at);
      bucket.digests += 1;
      bucket.digested += items;
    }
  }
  const sortedDays = [...days.keys()].toSorted();
  return {
    held,
    heldByLevel,
    interruptions: interruptionsCount,
    interruptionsByLevel,
    digests: digestsCount,
    digested: digestedCount,
    byDay: Object.fromEntries(sortedDays.map(day => [day, days.get(day)])),
  };
}

function interruptions(events) {
  const notices = ofType(events, 'notice_posted').map(event => ({
    day: localDay(event.at),
    hour: new Date(timeOf(event)).getHours(),
    source: event.source ?? 'unknown',
    tone: event.tone ?? 'none',
  }));
  // A digest is one notice that carries many items, so every other notice is a line outside the digests.
  const digests = own => own.filter(({ source }) => source === 'digest').length;
  const summary = own => ({
    notices: own.length,
    bySource: tally(own.map(({ source }) => source)),
    byTone: tally(own.map(({ tone }) => tone)),
    digests: digests(own),
    outsideDigests: own.length - digests(own),
  });
  const byHour = hours();
  for (const { hour } of notices) byHour[hour] += 1;
  return { ...summary(notices), byDay: byDay(notices, summary), byHour, desk: desk(events) };
}

function presence(events) {
  const seen = sightings(events);
  const days = {};
  const dayOf = day => (days[day] ??= { firstOn: null, returns: [], onMs: 0 });
  for (const event of seen) {
    const day = dayOf(presenceDay(timeOf(event)));
    const moment = { at: event.at, local: clock(timeOf(event)), ...(Number.isFinite(event.awayMs) ? { awayMs: event.awayMs } : {}) };
    if (event.kind === 'first' && !day.firstOn) day.firstOn = moment;
    else day.returns.push(moment);
  }
  const onByHour = hours();
  for (const stretch of stretchesOn(seen)) {
    for (const { day, hour, ms } of byHourOf(stretch)) {
      dayOf(day).onMs += ms;
      onByHour[hour] += ms;
    }
  }
  return { byDay: days, minutesOnByHour: onByHour.map(ms => Math.round(ms / MINUTE_MS)), onSince: seen.at(-1)?.at ?? null };
}

/**
 * Which shared memories agents recalled or had in their index, from the local memory-use file, and the shared ones nobody
 * used in that time, leaving out one past its day. A private memory is left out, as everywhere outside the main chat and
 * durable Hobkins (057).
 */
function memory(_events, { root, since, now, sharedMemories }) {
  const shared = Array.isArray(sharedMemories) ? sharedMemories : readMemories(root, { private: false, now }).memories;
  const names = new Set(shared.map(({ name }) => name));
  const days = Math.max(1, Math.round((now - since) / DAY_MS));
  const used = readMemoryUse(root, { days, now }).filter(({ name }) => names.has(name));

  const usedNames = new Set(used.map(({ name }) => name));
  const unused = shared
    .filter(({ name, past }) => !past && !usedNames.has(name))
    .map(({ name, kind }) => ({ name, kind }));
  return { used, unused };
}

/** Outward calls agents made (`outward-guard-extension.mjs`), per day by kind, verdict and run, and the kinds a guard would have blocked. */
function outward(events) {
  const attempts = ofType(events, 'outward_attempt').map(event => ({
    day: localDay(event.at),
    kind: event.kind ?? 'unknown',
    verdict: event.verdict ?? 'unknown',
    run: event.run ?? 'unknown',
  }));
  const summary = own => ({
    attempts: own.length,
    byKind: tally(own.map(({ kind }) => kind)),
    byVerdict: { ...zeros(OUTWARD_VERDICTS), ...tally(own.map(({ verdict }) => verdict)) },
    byRun: tally(own.map(({ run }) => run)),
    wouldBlock: tally(own.filter(({ verdict }) => verdict === 'would-block').map(({ kind }) => kind)),
  });
  return { ...summary(attempts), byDay: byDay(attempts, summary) };
}

/**
 * The views `hobkin telemetry <view>` prints, each with its line for `hobkin telemetry help`. A view gets the events since `since`, oldest
 * first, with `{ root, since, now }`, and returns facts only. A new view is one more entry here.
 */
export const TELEMETRY_VIEWS = {
  models: { line: 'dispatches by model and effort, observed responses, median and p90 latency, and accepted window messages by source', view: modelsView },
  tasks: { line: 'work items updated in the window, time from filing to closure, and success rate among evidenced outcomes only', view: taskView },
  questions: { line: 'questions filed per day by source, how each ended, the median time to answer, whether the user was away when each came, repeats, and those answered without asking', view: questions },
  interruptions: { line: 'Chat notices per day by source and tone, how many were digests and how many came outside them, how many came in each local hour, and what the desk held, let through and digested by level', view: interruptions },
  presence: { line: 'when the user was first on each day, each return after 15 minutes or more away, and the minutes on in each local hour', view: presence },
  memory: { line: 'which shared memories agents recalled or had in their index, and the ones nobody used', view: memory, needsEvents: false },
  autonomy: { line: 'each task class\'s level, clean streak, overrides, undos, and median review minutes, from the local ledger', view: (_events, { root }) => autonomyView(root), needsEvents: false },
  outward: { line: 'outward calls agents made per day by kind, verdict and run, and the kinds a guard would have blocked. Nothing is blocked yet', view: outward },
};

const NAMES = [...Object.keys(TELEMETRY_VIEWS), 'help'];
export const VIEW_USAGE = `Usage: hobkin telemetry [--days n] | hobkin telemetry <${NAMES.join(' | ')}> [--days n] | hobkin telemetry upload [on | off | status]`;

export function telemetryHelp(defaultDays) {
  const width = Math.max(...NAMES.map(name => name.length)) + 2;
  const lines = [...Object.entries(TELEMETRY_VIEWS).map(([name, { line }]) => [name, line]), ['help', 'this list']];
  const usage = `Usage: hobkin telemetry <view> [--days n]. Each view prints JSON from this machine's events, ${defaultDays} days by default. Facts and memory names only, never their text.\nSharing is off by default. Hobkin saves telemetry locally for you. Run hobkin telemetry for a summary.`;
  return `${usage}\n${lines.map(([name, line]) => `  ${name.padEnd(width)}${line}`).join('\n')}\n`;
}

export function telemetryView(root, name, { days, now = Date.now(), events: preloadedEvents, sharedMemories } = {}) {
  if (!Object.hasOwn(TELEMETRY_VIEWS, name)) throw Error(VIEW_USAGE);
  const spec = TELEMETRY_VIEWS[name];
  const since = now - days * DAY_MS;
  // A task updated this week can have runs in earlier months.
  const events = spec.needsEvents === false
    ? []
    : (Array.isArray(preloadedEvents) ? preloadedEvents : readEvents(root, { since: name === 'tasks' ? 0 : since }));
  const facts = spec.view(events, { root, since, now, sharedMemories });
  return { view: name, days, since: new Date(since).toISOString(), ...facts };
}
