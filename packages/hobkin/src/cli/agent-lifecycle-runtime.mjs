import { createHash, randomUUID } from 'node:crypto';
import { isTurnRunId } from './hobkin-ids.mjs';

const jobId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const durableId = /^[a-f0-9]{8}$/;
const printable = text => typeof text === 'string' && text.length <= 256 && !!text.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);
const incarnation = new WeakMap();
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const staleLifecycle = () => Error('The lifecycle target is no longer current.');

export function sameLifecycleAgent(held, current) {
  return !!held && !!current && ['id', 'kind', 'name', 'state', 'run', 'model', 'effort', 'generation', 'work', 'engine', 'remote'].every(key => held[key] === current[key]);
}

function dispatchGeneration(active) {
  if (!active) return null;
  if (!incarnation.has(active)) incarnation.set(active, randomUUID());
  return incarnation.get(active);
}

export const executionGeneration = (...handles) => digest(handles.map(dispatchGeneration));

// A turn number never goes backwards. A revision is also written by native End/Reopen and name/engine changes:
// in particular two ended states can have the same turn, clock, title and engine. No history or transcript is authority.
export function durableLifecycleAgent(record, binding, active, owner) {
  if (!record || typeof record.id !== 'string' || !durableId.test(record.id) || !printable(record.title) || !Number.isSafeInteger(record.turns) || record.turns < 0) return null;
  const { state, run, engine = {} } = record;
  if (!['working', 'waiting', 'ended'].includes(state) || (state === 'working' ? run !== `hobkin:${record.id}:${record.turns}` : run !== null)) return null;
  const { model, effort } = binding ?? {};
  return { id: `durable:${record.id}`, kind: 'durable', name: record.title, state, ...(run ? { run } : {}),
    ...(printable(model) ? { model } : {}), ...(printable(effort) ? { effort } : {}),
    engine: engine.kind === 'tier' ? 'pi' : engine.kind, ...(record.compute?.machine ? { remote: true } : {}), generation: digest([...(record.compute?.machine ? [dispatchGeneration(owner)] : []), record.id, record.createdAt, record.lifecycleRevision, record.turns, state, run, record.compute ?? null, record.workspaceGrant ?? null, dispatchGeneration(active), dispatchGeneration(active?.controller), dispatchGeneration(active?.transport), active?.lifecycleBindingRevision, engine.kind, engine.tier, engine.model, engine.effort]) };
}

// Job IDs and even harness IDs survive a wait/resume. Only the currently admitted dispatch object owns this controller.
export function jobLifecycleAgent(app, active) {
  const request = active?.request;
  if (!active?.admitted || active.finished || active.turnEnded || active.forceRequested || active.transportClosed || !active.controller?.signal || active.controller.signal.aborted
    || !request || typeof request.id !== 'string' || !jobId.test(request.id) || !['background', 'repair'].includes(request.kind) || request.hobkin || isTurnRunId(request.id)
    || !printable(request.title ?? request.id) || app.runtime.active.get(request.id) !== active || !app.runner.jobs.has(request.id)) return null;
  const owner = request.work && workOwner(app, request);
  const generation = digest([dispatchGeneration(active), dispatchGeneration(active.controller), dispatchGeneration(active.transport), request.harnessId, dispatchGeneration(owner), active.lifecycleBindingRevision]);
  // Use only the published native binding (not the originally requested model). The transaction checks the committed run.
  const row = app.snapshot?.runs?.find?.(row => row.id === request.id && row.harnessId === request.harnessId && row.state === 'running');
  const binding = active.lifecycleBinding ?? row;
  return { id: `job:${request.id}`, kind: 'job', name: request.title ?? request.id, run: request.id,
    state: app.runner.idle.has(request.id) ? 'idle' : 'running', generation, work: Boolean(request.work), engine: request.harness ?? 'pi',
    ...(printable(binding?.model) ? { model: binding.model } : {}), ...(printable(binding?.effort) ? { effort: binding.effort } : {}) };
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

export function futureOnlyBinding(intent) {
  const { agent, action, value } = intent;
  return value === 'default' && ((['claude', 'antigravity'].includes(agent.engine) && action === 'change-effort') || agent.engine === 'antigravity' && action === 'change-model');
}

export function bindingMatches(engine, field, value, held) {
  if (held[field] === value) return true;
  if (field !== 'model') return false;
  return engine === 'claude' && held.model === `claude-code/${value}` || engine === 'antigravity' && held.model === `antigravity/${value}`;
}

export function supportsJobBinding(app, intent, active) {
  return ['change-model', 'change-effort'].includes(intent.action) && intent.scope === 'current-run' && !futureOnlyBinding(intent)
    && !!active?.request.harnessId && !active.bindingChanging && typeof active.transport?.changeBinding === 'function'
    && typeof app.runtime.changeExactRun === 'function' && ['running', 'idle'].includes(intent.agent.state)
    && printable(intent.agent.model) && printable(intent.agent.effort) && sameLifecycleAgent(intent.agent, jobLifecycleAgent(app, active));
}

export async function changeLifecycleJob(app, intent, guard) {
  const active = app.runtime.active.get(intent.agent.run);
  if (!app.supportsLifecycle(intent)) throw staleLifecycle();
  const field = intent.action === 'change-model' ? 'model' : 'effort';
  const pending = app.runtime.changeExactRun(intent.agent.run, active, { [field]: intent.value }, run => {
    if (run.model !== intent.agent.model || run.effort !== intent.agent.effort || !app.supportsLifecycle(intent)) throw staleLifecycle();
    if (guard() !== undefined) throw staleLifecycle();
  });
  const held = await pending;
  if (!bindingMatches(intent.agent.engine, field, intent.value, held)) throw Error('Live binding is unconfirmed.');
  return { message: `Current run is on ${held.model} at ${held.effort}.` };
}

// Main and run controls name the native current-turn capability, not an agent's title or saved conversation.
export function mainLifecycleAgent(app) {
  const runtime = app.runtime, session = runtime.main, turn = runtime.mainTurn;
  if (!session) return null;
  const running = turn && turn.session === session && runtime.stopControls().targets.some(row => row.kind === 'main' && row.runId === turn.id && row.canStop);
  const model = session.model?.provider && session.model?.id ? `${session.model.provider}/${session.model.id}` : null;
  return { id: 'main:main', kind: 'main', name: 'the main hobkin', state: running ? 'working' : 'waiting', ...(running ? { run: turn.id } : {}),
    engine: 'pi', ...(printable(model) ? { model } : {}), ...(printable(session.thinkingLevel) ? { effort: session.thinkingLevel } : {}),
    generation: digest([dispatchGeneration(session), dispatchGeneration(turn), dispatchGeneration(runtime.active.get(turn?.id)?.controller)]) };
}

export function lifecycleTurnTarget(app, intent) {
  const mode = intent.action === 'end' && intent.agent.kind === 'job' ? 'force' : intent.action;
  if (intent.scope !== 'current-run' || !['stop', 'force'].includes(mode) || !intent.agent.run
    || mode === 'stop' && intent.value !== 'for-now' || mode === 'force' && intent.value !== undefined) return null;
  const kind = intent.agent.kind === 'main' ? 'main' : 'run';
  const target = app.runtime.stopControls().targets.find(row => row.kind === kind && row.runId === intent.agent.run && row.agentId === undefined);
  if (!target?.generation || !(mode === 'force' ? target.canForce : target.canStop)) return null;
  if (kind === 'main') {
    if (!sameLifecycleAgent(intent.agent, mainLifecycleAgent(app))) return null;
  } else {
    const active = app.runtime.active.get(intent.agent.run);
    if (!active?.transport || mode === 'force' && typeof active.transport.force !== 'function' || active.transportClosed || active.forceRequested || active.controller.signal.aborted || active.finished || active.turnEnded) return null;
    if (intent.agent.kind === 'job') {
      if (!sameLifecycleAgent(intent.agent, jobLifecycleAgent(app, active)) || active.request.work && !workOwner(app, active.request)) return null;
    } else {
      const record = app.hobkins.records[intent.agent.id.slice('durable:'.length)];
      if (!record || record.compute || record.workspaceGrant || !sameLifecycleAgent(intent.agent, app.hobkins.lifecycleAgent(record))) return null;
    }
  }
  return { kind, runId: target.runId, mode, ...(target.generation ? { generation: target.generation } : {}) };
}

export async function stopLifecycleTurn(app, intent, guard) {
  const target = lifecycleTurnTarget(app, intent);
  if (!target || guard() !== undefined) throw staleLifecycle();
  // No await or generic command dispatch between the generation guard and captured native call.
  const receipt = await app.stopExecution({ ...target, attemptId: randomUUID(), ...(intent.agent.work ? { how: 'for-now' } : {}) });
  if (receipt.stop.status !== 'confirmed' || target.mode === 'force' && (receipt.closure.status !== 'confirmed' || receipt.descendants.status !== 'confirmed')) throw Error('Current-turn stop outcome is unconfirmed.');
  return { message: target.mode === 'force' ? 'Current turn force-stopped.' : 'Current turn stopped.' };
}
