import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { JOB_ENDED, JOB_ID } from './protocol.mjs';

/**
 * The Mac's record of its compute pool (085-compute-pool), under `runtime/pool` in the hobkin home: one file a job,
 * `jobs/<id>.json`, written whole by rename so a reader never sees half of one, with the patch a job brought back beside
 * it. A job that ended and was told to whoever asked moves to `jobs/done/`, so the tick, which runs every second, reads
 * only the jobs still under way. A cancel asked for from another process waits in `cancel/<id>.json` until the tick
 * takes it, so a job that was sent is only ever rewritten by the tick, which holds the pool's lock.
 */

export const poolFolder = root => join(root, 'runtime', 'pool');
const jobsFolder = root => join(poolFolder(root), 'jobs');
const doneFolder = root => join(jobsFolder(root), 'done');
const cancelFolder = root => join(poolFolder(root), 'cancel');
const jobFile = (root, id) => join(jobsFolder(root), `${id}.json`);
const doneFile = (root, id) => join(doneFolder(root), `${id}.json`);
export const patchFile = (root, id) => join(jobsFolder(root), `${id}.patch`);
const cancelFile = (root, id) => join(cancelFolder(root), `${id}.json`);

export const isEnded = job => JOB_ENDED.includes(job?.state);
export const stamp = now => new Date(now).toISOString();

/** Whole or not at all, readable only by this user, in a folder only this user opens. */
export function writePrivate(file, data) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** A JSON file, or null when there is none. */
export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** A job's record. One that ended and was told goes to `done/`: written there first, so it is never missing. */
export function writeJob(root, job) {
  const data = `${JSON.stringify(job, null, 2)}\n`;
  if (isEnded(job) && job.toldAt) {
    writePrivate(doneFile(root, job.id), data);
    rmSync(jobFile(root, job.id), { force: true });
  } else writePrivate(jobFile(root, job.id), data);
  return job;
}

/** A job as the tick last wrote it, under way or done, or null when there is no such job. */
export const storedJob = (root, id) => (JOB_ID.test(id ?? '') ? readJson(jobFile(root, id)) ?? readJson(doneFile(root, id)) : null);

/** The cancel another process asked for and the tick has not taken yet, or null. */
export const askedCancel = (root, id) => (JOB_ID.test(id ?? '') ? readJson(cancelFile(root, id)) : null);

/** A job as a person should see it: a cancel that waits for the tick already shows as pending. Null when there is none. */
export function readJob(root, id) {
  const job = storedJob(root, id);
  if (!job) return null;
  const asked = job.cancel ? null : askedCancel(root, id);
  return asked ? { ...job, cancel: { state: 'pending', requestedAt: asked.requestedAt } } : job;
}

function jobsIn(folder) {
  if (!existsSync(folder)) return [];
  const jobs = [];
  for (const file of readdirSync(folder)) {
    const id = file.endsWith('.json') ? file.slice(0, -5) : '';
    if (!JOB_ID.test(id)) continue;
    try {
      const job = readJson(join(folder, file));
      if (job?.id === id) jobs.push(job);
    } catch {
      // Left out until it reads again: one bad record never stops the pool.
    }
  }
  return jobs;
}

const oldestFirst = jobs => jobs.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id));

/** The jobs under way, or ended and not told yet, oldest first, as the tick wrote them. */
export const storedJobs = root => oldestFirst(jobsIn(jobsFolder(root)));

/** Every job, done ones too, as a person should see it, oldest first. */
export function readJobs(root) {
  const active = storedJobs(root);
  const seen = new Set(active.map(job => job.id));
  const cancels = askedCancels(root);
  return oldestFirst([...active, ...jobsIn(doneFolder(root)).filter(job => !seen.has(job.id))])
    .map(job => (!job.cancel && cancels[job.id]
      ? { ...job, cancel: { state: 'pending', requestedAt: cancels[job.id].requestedAt } }
      : job));
}

function hasJobFiles(folder) {
  if (!existsSync(folder)) return false;
  for (const file of readdirSync(folder)) {
    if (file.endsWith('.json') && JOB_ID.test(file.slice(0, -5))) return true;
  }
  return false;
}

/** Whether `jobs/` or `cancel/` currently holds any job file for the tick to inspect. */
export const hasPendingPoolWork = root => hasJobFiles(jobsFolder(root)) || hasJobFiles(cancelFolder(root));

/** Asks for a job to stop. Only the tick acts on it, so this never races the tick that may be sending the same job. */
export function askCancel(root, id, now) {
  writePrivate(cancelFile(root, id), `${JSON.stringify({ id, requestedAt: stamp(now) })}\n`);
}

/** The cancels waiting for the tick, by job id. */
export function askedCancels(root) {
  const folder = cancelFolder(root);
  if (!existsSync(folder)) return {};
  const asked = {};
  for (const file of readdirSync(folder)) {
    const id = file.endsWith('.json') ? file.slice(0, -5) : '';
    if (!JOB_ID.test(id)) continue;
    try {
      const request = askedCancel(root, id);
      if (request) asked[id] = request;
    } catch {
      // A request that does not read is asked again by whoever wanted it.
    }
  }
  return asked;
}

export const forgetCancel = (root, id) => rmSync(cancelFile(root, id), { force: true });
