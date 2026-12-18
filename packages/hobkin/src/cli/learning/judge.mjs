import { inconclusive, scheduleDefinition, stalled } from '../checks.mjs';
import { answeredUntil, indexHoldRuns } from '../holds.mjs';
import { lookStartupFailed, reportTriage } from '../reports.mjs';
import { doableKinds } from '../work/store.mjs';
import { clearedLookup } from './store.mjs';

const DAY_MS = 86400000;
// Long enough for a report to be opened, since a line in Chat is read first.
const READ_GRACE_MS = 3 * DAY_MS;
const PR_WAIT_MS = 14 * DAY_MS;
// A monthly check needs a season to show a pattern.
const EVIDENCE_MS = 120 * DAY_MS;

const stallOf = run => ({ is: reportTriage(run)?.level === 'blocked' ? 'blocked' : 'failed' });

/** Right or wrong comes from the outcome, and approved or not from what the user did next. Of a report, only its triage word is read. */
export function judgeRun(run, { read, asked, rejected, since }, now) {
  if (inconclusive(run)) return null;
  if (stalled(run)) return stallOf(run);
  if (rejected.has(run.id)) return { is: 'rejected' };
  if (asked.has(run.id)) return { is: 'used', by: 'asked' };
  if (run.trigger === 'manual') return { is: 'used', by: 'requested' };

  const level = reportTriage(run)?.level;
  if (level === 'nothing' || run.status === 'no_change') return { is: 'quiet' };
  if (read.has(run.id) || level === 'critical') return { is: 'used' };

  const finished = Date.parse(run.finishedAt);
  return finished >= since && now - finished >= READ_GRACE_MS ? { is: 'unread' } : null;
}

// Older receipts preserve evidence but not why the run stopped. Don't infer failure from a checkpoint alone.
function checkpointVerdict(checkpoint) {
  if (checkpoint?.record === 'unchanged') return 'unchanged';
  if (checkpoint?.record === 'waiting') return 'waiting';
  if (checkpoint?.proof && checkpoint.record !== 'missing') return 'checkpoint';
  return null;
}

// A work run's worth shows in what it filed.
const judgeLane = run => {
  if (inconclusive(run) || lookStartupFailed(run)) return null;
  const checkpoint = run.status === 'incomplete' && checkpointVerdict(run.result?.workCheckpoint);
  if (checkpoint) return { is: checkpoint };
  return stalled(run) ? stallOf(run) : { is: 'done' };
};

const REPEATED_FAILURE = 2;

/** An item's worth is where it ended up. Hobkin never merges, so a merge is the user's yes. */
export function judgeItem(item, pullRequest, now) {
  if (['open', 'doing'].includes(item.state)) {
    // Work copies checkpoint misses into attempts. They are not process failures.
    const checkpoint = item.workCheckpoint;
    if (checkpoint && item.attempts === checkpoint.misses && item.lastError === checkpoint.lastError) {
      const verdict = checkpointVerdict(checkpoint);
      if (verdict && verdict !== 'unchanged') return verdict;
    }
    if (item.attempts >= REPEATED_FAILURE) return 'stuck';
  }
  if (item.state === 'stuck') return 'stuck';
  if (item.state === 'declined') return 'closed';
  if (item.state === 'merged') return 'merged';
  // The survey moves a closed PR's item back to its branch, and the close is still something to learn from.
  if (item.state === 'branch' && item.closedPr) return 'closed';
  if (item.state !== 'pr') return null;
  if (pullRequest?.state === 'MERGED') return 'merged';
  if (pullRequest?.state === 'CLOSED') return 'closed';
  const waiting = pullRequest?.state === 'OPEN' && now - Date.parse(item.updatedAt ?? item.at) >= PR_WAIT_MS;
  return waiting ? 'unmerged' : null;
}

/** A project the user named was never proposed, so it says nothing about what discovery offers. */
export function judgeProject({ state, summary }) {
  if (!summary) return null;
  if (state === 'chosen') return 'taken';
  return ['skipped', 'dropped'].includes(state) ? 'skipped' : null;
}

const flatten = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const TURNED_DOWN = /\b(?:wrong|incorrect|useless|nonsense|false alarm|(?:is|just) noise|waste of|not (?:true|right|correct|useful|helpful|relevant)|stop (?:sending|reporting)|errado|incorreto|inutil|besteira|bobagem|nao (?:serve|ajuda|e isso|e verdade|faz sentido))\b/;
const NOT_TURNED_DOWN = /\b(?:not|never|nao|nothing) (?:wrong|incorrect|useless|errado|incorreto|inutil)\b/;

const rejectsPlain = plain => !plain.includes('?') && TURNED_DOWN.test(plain) && !NOT_TURNED_DOWN.test(plain);

/** Reads a reply about a report for one thing only, and keeps none of its words. A question is not an answer. */
export function rejectsReport(text) {
  return rejectsPlain(flatten(String(text ?? '')));
}

const BAD_WORK = /\b(?:terrible|terrivel|awful|horrible|horrivel|pessim[oa]|sucks|(?:doing|did) (?:so |very |really )?(?:bad|badly|poorly)|(?:bad|poor) (?:job|work)|(?:muito|ta|esta|tao) (?:ruim|mal)|mal feito)\b/;
const NOT_BAD_WORK = /\b(?:not|never|nao|nothing|nada)(?: (?:so|that|too|e|tao|muito))* (?:terrible|terrivel|awful|horrible|horrivel|bad|pessim[oa]|ruim|mal)\b/;

/** `rejectsReport` for any message, with the words people use for the work itself. Nothing it reads is kept. */
export function saysBadWork(text) {
  const plain = flatten(String(text ?? ''));
  return rejectsPlain(plain) || (!plain.includes('?') && BAD_WORK.test(plain) && !NOT_BAD_WORK.test(plain));
}

const judged = (id, at, verdict, usd) => (verdict ? [{ run: id, at, ...verdict, ...(usd > 0 ? { usd } : {}) }] : []);

function checkEvidence(schedule, { runsBySchedule, signals, ignoredSchedules, now }) {
  const definition = scheduleDefinition(schedule);
  const own = (runsBySchedule.get(schedule.id) ?? []).filter(run => !run.work && (!run.definition || run.definition === definition));
  return {
    scope: schedule.id,
    title: schedule.title,
    definition,
    ignored: ignoredSchedules.has(schedule.id),
    verdicts: own.flatMap(run => judged(run.id, run.finishedAt, judgeRun(run, signals, now), run.cost?.usd)),
  };
}

// An update can write anything into an item, so a kind names a lesson only if it is one Hobkin knows.
function projectEvidence({ slug, name }, { runsBySchedule, itemsOf, pullRequests, now }) {
  const subjects = Map.groupBy(itemsOf(slug).filter(({ kind }) => doableKinds.includes(kind)), ({ key, kind }) => (key?.startsWith('idea:') ? 'ideas' : kind));
  const lanes = ['look', 'do'].map(lane => {
    const scope = `work.${slug}.${lane}`;
    return {
      scope,
      title: `${name} ${lane}`,
      verdicts: (runsBySchedule.get(scope) ?? []).flatMap(run => judged(run.id, run.finishedAt, judgeLane(run))),
    };
  });
  const filed = [...subjects].map(([subject, items]) => ({
    scope: `work.${slug}.${subject}`,
    title: `${name} ${subject}`,
    verdicts: items.flatMap(item => {
      const is = judgeItem(item, pullRequests[item.pr], now);
      return judged(item.id, item.updatedAt ?? item.at, is && { is });
    }),
  }));
  return [...lanes, ...filed];
}

function discoveryEvidence({ runsBySchedule, projects }) {
  const looks = (runsBySchedule.get('work.discover') ?? []).flatMap(run => judged(run.id, run.finishedAt, judgeLane(run)));
  const answers = projects.flatMap(project => {
    const is = judgeProject(project);
    return judged(project.slug, project.at, is && { is });
  });
  return { scope: 'work.discover', title: 'Finding projects', verdicts: [...looks, ...answers] };
}

/** Precomputes schedule and hold-turn indexes once for repeated `stillOpen` calls. */
export function indexStillOpen(schedules, runs) {
  const schedulesById = new Map();
  for (const schedule of schedules) {
    if (!schedulesById.has(schedule.id)) schedulesById.set(schedule.id, schedule);
  }
  return { schedulesById, holdIndex: indexHoldRuns(runs) };
}

/** What a subject can still be asked about. Only a check can be held, and its plan speaks for everything up to it. */
export function stillOpen(subject, schedules, runs, index = null) {
  const schedule = index ? index.schedulesById.get(subject.scope) : schedules.find(({ id }) => id === subject.scope);
  if (!schedule) return subject;

  const answered = answeredUntil(schedule, runs, index?.holdIndex ?? null);
  const kept = subject.verdicts.filter(({ at }) => Date.parse(at) > answered);
  return kept.length === subject.verdicts.length ? subject : { ...subject, verdicts: kept };
}

/** Every verdict the evidence supports, by what it is about. All of it already exists, so gathering it spends nothing. */
export function gatherEvidence({ schedules, clears, ...sources }) {
  const { projects, now, runs, attention = [] } = sources;
  const runsBySchedule = new Map();
  for (const run of runs) {
    if (run.scheduleId === undefined) continue;
    let list = runsBySchedule.get(run.scheduleId);
    if (!list) runsBySchedule.set(run.scheduleId, list = []);
    list.push(run);
  }
  const ignoredSchedules = new Set();
  for (const item of attention) {
    if (item.ignored) ignoredSchedules.add(item.scheduleId);
  }
  const indexedSources = { ...sources, runsBySchedule, ignoredSchedules };
  const taken = projects.filter(project => project.state === 'chosen');
  const subjects = [
    ...schedules.map(schedule => checkEvidence(schedule, indexedSources)),
    discoveryEvidence(indexedSources),
    ...taken.flatMap(project => projectEvidence(project, indexedSources)),
  ];
  const clearedFor = clearedLookup(clears);
  return subjects.map(subject => {
    const floor = clearedFor(subject.scope);
    const earliest = now - EVIDENCE_MS;
    return {
      ...subject,
      verdicts: subject.verdicts.filter(({ at }) => {
        const atMs = Date.parse(at);
        return atMs >= earliest && atMs > floor;
      }),
    };
  });
}
