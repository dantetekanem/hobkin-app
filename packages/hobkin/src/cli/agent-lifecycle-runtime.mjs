import { createHash, randomUUID } from 'node:crypto';
import { isTurnRunId } from './hobkin-ids.mjs';

const jobId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const durableId = /^[a-f0-9]{8}$/;
const printable = text => typeof text === 'string' && text.length <= 256 && !!text.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);
const incarnation = new WeakMap();
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const staleLifecycle = () => Error('The lifecycle target is no longer current.');

export function sameLifecycleAgent(held, current) {
  return !!held && !!current && ['id', 'kind', 'name', 'state', 'run', 'model', 'effort', 'generation', 'work'].every(key => held[key] === current[key]);
}

function dispatchGeneration(active) {
  if (!active) return null;
  if (!incarnation.has(active)) incarnation.set(active, randomUUID());
  return incarnation.get(active);
}

// A turn number never goes backwards. A revision is also written by native End/Reopen and name/engine changes:
// in particular two ended states can have the same turn, clock, title and engine. No history or transcript is authority.
export function durableLifecycleAgent(record, binding, active) {
  if (!record || typeof record.id !== 'string' || !durableId.test(record.id) || !printable(record.title) || !Number.isSafeInteger(record.turns) || record.turns < 0) return null;
  const { state, run, engine = {} } = record;
  if (!['working', 'waiting', 'ended'].includes(state) || (state === 'working' ? run !== `hobkin:${record.id}:${record.turns}` : run !== null)) return null;
  const { model, effort } = binding ?? {};
  return { id: `durable:${record.id}`, kind: 'durable', name: record.title, state, ...(run ? { run } : {}),
    ...(printable(model) ? { model } : {}), ...(printable(effort) ? { effort } : {}),
    generation: digest([record.id, record.createdAt, record.lifecycleRevision, record.turns, state, run, dispatchGeneration(active), dispatchGeneration(active?.controller), engine.kind, engine.tier, engine.model, engine.effort]) };
}

// Job IDs and even harness IDs survive a wait/resume. Only the currently admitted dispatch object owns this controller.
export function jobLifecycleAgent(app, active) {
  const request = active?.request;
  if (!active?.admitted || active.finished || active.turnEnded || active.forceRequested || active.transportClosed || !active.controller?.signal || active.controller.signal.aborted
    || !request || typeof request.id !== 'string' || !jobId.test(request.id) || !['background', 'repair'].includes(request.kind) || request.hobkin || isTurnRunId(request.id)
    || !printable(request.title ?? request.id) || app.runtime.active.get(request.id) !== active || !app.runner.jobs.has(request.id)) return null;
  const owner = request.work && workOwner(app, request);
  const generation = digest([dispatchGeneration(active), dispatchGeneration(active.controller), request.harnessId, dispatchGeneration(owner)]);
  // Do not report the originally requested model as the currently applied live binding.
  return { id: `job:${request.id}`, kind: 'job', name: request.title ?? request.id, run: request.id,
    state: app.runner.idle.has(request.id) ? 'idle' : 'running', generation, work: Boolean(request.work) };
}

function workOwner(app, { id, harnessId, work }) {
  const matches = app.director?.running?.().filter(entry => entry.id === id) ?? [];
  if (matches.length !== 1) return null;
  const [entry] = matches;
  return harnessId && entry.harnessId === harnessId && !entry.leaving && !entry.cleanupUnknown
    && ['slug', 'item', 'lane', 'planKey'].every(key => work[key] === entry[key]) ? entry : null;
}

export function supportsJobStop(app, intent, active) {
  if (!active?.request.harnessId || typeof app.runtime.cancelExactRun !== 'function' || intent.action !== 'stop' || intent.scope !== 'current-run'
    || !sameLifecycleAgent(intent.agent, jobLifecycleAgent(app, active))) return false;
  if (!active.request.work) return intent.value === 'for-now';
  const owner = workOwner(app, active.request);
  return !!owner && typeof app.director.stopFromScreen === 'function' && (intent.value === 'for-now' || intent.value === 'not-approved' && !!owner.item);
}

// Work's decline flag must not be set while the stop is still queued: Work could finish before cancellation ran.
// Enter the existing Work stop transition *inside* the exact run's transaction, returning its own stop receipt to it.
export async function stopLifecycleJob(app, intent, guard, wait) {
  const id = intent.agent.run;
  const active = app.runtime.active.get(id);
  if (!app.supportsLifecycle(intent)) throw staleLifecycle();
  const work = active.request.work, decline = intent.value === 'not-approved';
  const reason = work ? decline ? 'Not approved.' : 'Stopped for now.' : 'Stopped from the agent view.';
  let workReceipt;
  const stopped = app.runtime.cancelExactRun(id, active, { source: 'user', reason }, current => {
    if (current.hobkin || current.poolChatJob || Boolean(current.work) !== Boolean(work)
      || work && !['slug', 'item', 'lane', 'planKey'].every(key => current.work[key] === work[key])
      || !app.supportsLifecycle(intent)) throw staleLifecycle();
    if (guard() !== undefined) throw staleLifecycle();
    if (work) {
      let accepted = false;
      workReceipt = app.director.stopFromScreen(id, decline ? 'decline' : 'for-now', (target, stop) => {
        if (target !== id || stop.source !== 'user' || stop.reason !== reason) throw staleLifecycle();
        accepted = true;
        return Promise.resolve().then(() => stopped);
      });
      workReceipt.catch(() => {});
      if (!accepted) throw staleLifecycle();
    }
  });
  if (await wait(stopped) !== true) throw Error('Stop outcome is unconfirmed.');
  await workReceipt;
  return {};
}
