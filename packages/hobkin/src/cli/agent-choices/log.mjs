import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileVersion } from '../file-version.mjs';

/**
 * What became of the models agents chose: one short line for each job that ended, in the folder and the format
 * pi-extended-teams keeps its own in (`src/choice/history.ts`), so what one learns the other is told. A line holds no
 * prompt, answer, file, folder, project or job name. It stays on this Mac and is never sent anywhere.
 */
const DEAD_MS = 10000;
const DEAD_RUNS = 2;
const TEST_AFTER_MS = 6 * 3600000;
const LAST_JOBS = 20;
const ENOUGH_JOBS = 8;
const GAP = 0.2;
const MOST_LESSONS = 3;

const month = at => new Date(at).toISOString().slice(0, 7);
const isJob = value => value.type === 'job' && ['tier', 'model'].every(key => typeof value[key] === 'string')
  && ['startedAt', 'endedAt'].every(key => typeof value[key] === 'number') && ['finished', 'failed', 'stopped'].includes(value.ended);

export class ChoiceLog {
  constructor(folder) {
    this.folder = folder;
    this.kept = null;
  }

  file(at) { return join(this.folder, `${month(at)}.jsonl`); }

  append(value, at) {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    // One small write to a file opened for appending, so hobkin and several Pi sessions can share it.
    appendFileSync(this.file(at), `${JSON.stringify(value)}\n`, { mode: 0o600 });
  }

  add(job) { this.append({ type: 'job', ...job }, job.endedAt); }
  replaced(id, at) { this.append({ type: 'replaced', id, at }, at); }

  /** This month's jobs and the last one's, oldest first. */
  jobs(now) {
    const previous = new Date(now);
    previous.setUTCDate(0);
    const files = [this.file(previous.getTime()), this.file(now)];
    const key = files.map(file => `${file}:${fileVersion(file)}`).join('|');
    if (this.kept?.key === key) return this.kept.jobs;
    const jobs = new Map();
    const replaced = new Set();
    for (const file of files) for (const line of this.lines(file)) {
      if (typeof line?.id !== 'string') continue;
      if (line.type === 'replaced') replaced.add(line.id);
      else if (isJob(line)) jobs.set(line.id, line);
    }
    this.kept = { key, jobs: [...jobs.values()].map(job => ({ ...job, replaced: replaced.has(job.id) })).sort((a, b) => a.endedAt - b.endedAt) };
    return this.kept.jobs;
  }

  lines(file) {
    try {
      return readFileSync(file, 'utf8').split('\n').map(line => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      });
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
}

const neverStarted = job => job.ended === 'failed' && job.endedAt - job.startedAt <= DEAD_MS;
const worked = job => job.ended === 'finished' && !job.replaced;
// The user's own stop says nothing about the choice, unless the job was then done again.
const counts = job => job.ended !== 'stopped' || job.replaced;
const title = word => word[0].toUpperCase() + word.slice(1);

function ago(ms) {
  const hours = ms / 3600000;
  if (hours < 1) return 'under an hour';
  return hours < 48 ? `${Math.round(hours)} h` : `${Math.round(hours / 24)} days`;
}

/** What the main agent reads before it chooses: nothing unless something is wrong. `jobs` are oldest first. */
export function lessons(jobs, now, nameOf) {
  const found = [];
  const dead = new Set();
  const counted = jobs.filter(counts);
  for (const [model, runs] of Map.groupBy(counted, job => job.model)) {
    // Only an agent that finished clears it. One that fails after minutes proves nothing.
    const fails = runs.slice(runs.findLastIndex(job => job.ended === 'finished') + 1).filter(neverStarted).length;
    if (fails < DEAD_RUNS) continue;
    dead.add(model);
    const since = now - runs.at(-1).endedAt;
    const test = since >= TEST_AFTER_MS;
    found.push({ key: `${test ? 'test' : 'skip'}:${model}`, text: `${title(nameOf(model))} failed to start ${fails} times in a row (last ${ago(since)} ago). ${test ? 'Before you use it again, test it with one agent.' : 'Skip it for now.'}` });
  }
  for (const [tier, runs] of Map.groupBy(counted.filter(job => !dead.has(job.model) && !neverStarted(job)), job => job.tier)) {
    const scores = [...Map.groupBy(runs, job => job.model)].flatMap(([model, all]) => {
      const last = all.slice(-LAST_JOBS);
      return last.length < ENOUGH_JOBS ? [] : [{ model, of: last.length, good: last.filter(worked).length }];
    }).sort((a, b) => b.good / b.of - a.good / a.of);
    const best = scores[0];
    const worst = scores.at(-1);
    if (!best || best.good / best.of - worst.good / worst.of < GAP) continue;
    found.push({ key: `score:${tier}:${scores.map(score => score.model).join('>')}`, text: `${title(tier)}: ${scores.map((score, index) => `${title(nameOf(score.model))} ${index ? '' : 'worked first time in '}${score.good} of ${score.of}`).join(', ')}.` });
  }
  return found.slice(0, MOST_LESSONS);
}
