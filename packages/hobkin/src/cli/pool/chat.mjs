import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { turnRunId, turnSchedule } from '../hobkin-ids.mjs';
import { requestCancel, submitJob } from './coordinator.mjs';
import { isEnded, poolFolder, storedJob, writePrivate } from './jobs.mjs';
import { coordinatorIdentity, poolMachines } from './machines.mjs';
import { advertises, chatTurnJobId, emptyScope, namedWorkspace } from './placement.mjs';
import { authenticatedReply, fingerprint, projectIdentity, signRequest, wireJob } from './profile-wire.mjs';
import { createLink } from './link.mjs';
import { CHAT, CHILD, EXISTING_WORKSPACE, MACHINE_NAME, REVISION, SHA256, TEST_CHAT, UUID, WORKSPACE_CHAT, safeRelative, tokenHash, validModel, validWorkspaceName } from './protocol.mjs';
import { projectOf, resolveRevision } from './source.mjs';

const inside = (parent, child) => {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('../') && !isAbsolute(path);
};

export const workspaceGrantOf = (root, cwd, compute) => fingerprint({ root, cwd, compute });

function checkTarget(root, target, project, capability, { emptyThread, source, machine = poolMachines(root)[target?.name] } = {}) {
  if (!MACHINE_NAME.test(target?.name ?? '') || !UUID.test(target?.workerId ?? '') || !SHA256.test(target?.pairingId ?? '') || typeof target.pairedAt !== 'string') throw Error('Choose the paired worker again.');
  if (!machine || machine.workerId !== target.workerId || machine.pairedAt !== target.pairedAt || machine.pairingId !== target.pairingId || machine.revokedAt) throw Error('That worker pairing changed or was revoked.');
  const named = namedWorkspace({ kind: capability });
  const noSource = named && UUID.test(emptyThread ?? '') && project === emptyScope(emptyThread);
  if (!noSource && !machine.projects?.includes(project)) throw Error('That worker is not allowed this project.');
  if (!advertises(machine.contact?.facts, capability)) throw Error(`The selected worker does not support ${capability}.`);
  if (source === 'existing' && !advertises(machine.contact?.facts, EXISTING_WORKSPACE)) throw Error('The selected worker does not support reusing project snapshots.');
  const endpointId = named && fingerprint(machine.link);
  const expectedEndpoint = target.endpointId ?? (target.link ? fingerprint(target.link) : undefined);
  if (named && expectedEndpoint !== undefined && expectedEndpoint !== endpointId) throw Error('The selected worker endpoint changed. Choose the pairing again.');
  return { name: target.name, workerId: target.workerId, pairedAt: target.pairedAt, pairingId: machine.pairingId,
    ...(named ? { endpointId, projectId: projectIdentity(tokenHash(machine.token), project) } : {}) };
}

function checkCurrentRevision(cwd, project, revision) {
  const checkout = projectOf(cwd);
  if (!checkout.git || checkout.key !== project || resolveRevision(project, 'HEAD') !== revision) throw Error('The selected project or commit changed. Choose the project again; nothing was sent.');
}

/** A current signed inventory answer, never a project grant or the old chat's files. No words or files leave here. */
export async function availableWorkspace(root, { machine, project, revision, testing }, { link = createLink() } = {}) {
  try {
    if (typeof testing !== 'boolean' || typeof revision !== 'string' || !REVISION.test(revision) || !isAbsolute(project)) return null;
    const kind = testing ? TEST_CHAT : WORKSPACE_CHAT;
    const current = poolMachines(root)[machine.name];
    const target = checkTarget(root, machine, project, kind, { source: 'existing', machine: current });
    checkCurrentRevision(project, project, revision);
    const data = realpathSync(root);
    if (inside(project, realpathSync(homedir())) || inside(project, data) || inside(data, project)) return null;
    const coordinator = coordinatorIdentity(root), key = tokenHash(current.token);
    const request = signRequest(key, { op: 'profile-probe', coordinator, workerId: target.workerId, kind, workspace: { projectId: target.projectId, revision } });
    const { ok, reply } = await link.call(current, request);
    if (!ok || !reply?.ok || !authenticatedReply(key, request, reply) || !validWorkspaceName(reply.workspaceName)) return null;
    checkTarget(root, target, project, kind, { source: 'existing' });
    checkCurrentRevision(project, project, revision);
    if (coordinatorIdentity(root).id !== coordinator.id) return null;
    return { name: reply.workspaceName, source: 'existing', testing };
  } catch { return null; }
}

function workspaceKind(workspace) {
  if (workspace === undefined) return CHAT;
  if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace) || !validWorkspaceName(workspace.name)
    || !['empty', 'existing', 'project'].includes(workspace.source) || typeof workspace.testing !== 'boolean'
    || Object.keys(workspace).length !== 3 || !['name', 'source', 'testing'].every(key => Object.hasOwn(workspace, key))) throw Error('Invalid worker workspace name, source or testing permission.');
  return workspace.testing ? TEST_CHAT : WORKSPACE_CHAT;
}

export function chatGrant(root, { cwd, machine, subagentMachine, mode, images, workspace }, binding, homePath = homedir()) {
  if (!machine && !subagentMachine) throw Error('Choose a worker for this launch.');
  if (machine && subagentMachine) throw Error('An external chat cannot launch external subagents. Choose a local parent for external subagents.');
  if (binding.harness !== 'pi' || mode || images?.length) throw Error('External compute supports text-only Pi conversations, without Autoresearch.');
  const kind = workspaceKind(workspace);
  if (workspace && !machine) throw Error('A named worker workspace needs an external chat destination.');
  if (!validModel(binding.model, binding.effort)) throw Error('The worker profile does not support that Pi model or effort.');
  const thread = machine ? randomUUID() : null;
  if (workspace?.source === 'empty') {
    if (cwd !== homePath) throw Error('An empty worker workspace takes no Mac folder.');
    const project = emptyScope(thread);
    return { coordinator: coordinatorIdentity(root).id, project, revision: null, relativeCwd: '.', binding,
      machine: checkTarget(root, machine, project, kind, { emptyThread: thread }), thread, workspace: { ...workspace } };
  }
  const home = realpathSync(homePath), data = realpathSync(root);
  if (workspace && (!isAbsolute(cwd) || realpathSync(cwd) === home)) throw Error('A seeded worker workspace requires a project checkout, never Home.');
  const project = projectOf(cwd);
  if (!project.git || inside(project.key, home) || inside(project.key, data) || inside(data, project.key)) throw Error('External compute requires a committed project checkout, never Home or the Hobkin data folder.');
  const relativeCwd = relative(project.key, realpathSync(cwd)) || '.';
  if (!safeRelative(relativeCwd)) throw Error('Choose a project folder outside Git metadata.');
  const revision = resolveRevision(project.top, 'HEAD');
  return { coordinator: coordinatorIdentity(root).id, project: project.key, revision, relativeCwd, binding,
    ...(workspace ? { workspace: { ...workspace } } : {}),
    ...(machine ? { machine: checkTarget(root, machine, project.key, kind, { source: workspace?.source }), thread } : {}),
    ...(subagentMachine ? { subagentMachine: checkTarget(root, subagentMachine, project.key, CHILD) } : {}) };
}

export function checkChatGrant(root, { cwd, compute, workspaceGrant }) {
  const { project, revision, machine, subagentMachine, relativeCwd, workspace, thread } = compute;
  if (coordinatorIdentity(root).id !== compute.coordinator) throw Error('The coordinator for this compute grant changed.');
  const kind = workspaceKind(workspace);
  if ((workspace || workspaceGrant) && (!workspace || !machine || subagentMachine || workspaceGrant !== workspaceGrantOf(root, cwd, compute))) throw Error('The original worker workspace grant changed. Start a new conversation.');
  if (workspace?.source === 'empty') {
    if (!UUID.test(thread) || project !== emptyScope(thread) || revision !== null || relativeCwd !== '.') throw Error('The empty workspace scope changed.');
    checkTarget(root, machine, project, kind, { emptyThread: thread });
    return;
  }
  if (projectOf(cwd).key !== project || (relative(project, realpathSync(cwd)) || '.') !== relativeCwd || resolveRevision(project, revision) !== revision) throw Error('The authorized checkout or revision is unavailable.');
  checkTarget(root, machine ?? subagentMachine, project, machine ? kind : CHILD, { source: workspace?.source });
}

export function checkRemoteWords(text, images) {
  if (images?.length) throw Error('External chats accept text only, not images.');
  if (text?.trimStart().startsWith('/')) throw Error('External chat does not support slash commands.');
}

// The thread pointer, user words and pool id commit together. No local agent is admitted or warmed.
export function admitChatTurn(state, record, asked, at, noteId) {
  const { binding, thread } = record.compute;
  const turn = record.turns;
  state.runs[record.run] = { id: record.run, kind: 'background', scheduleId: turnSchedule(record.id), title: record.title,
    cwd: record.cwd, ...binding, hobkin: { id: record.id, turn, asked, ...(noteId ? { noteId } : {}) },
    ...(record.workspaceGrant ? { workspaceGrant: record.workspaceGrant } : {}),
    poolChatJob: chatTurnJobId(thread, turn), status: 'running', cost: null, startedAt: at };
}

function profileOf({ thread, relativeCwd, workspace }, turn) {
  return { kind: workspaceKind(workspace), thread, turn, relativeCwd,
    ...(workspace ? { workspaceName: workspace.name, source: workspace.source } : {}) };
}

const workspaceSpecs = new WeakMap(); // An ordinary pool submission cannot request a named workspace by passing fields.
export const windowWorkspaceSpec = (root, spec) => workspaceSpecs.get(spec) === root;
const briefFor = (root, { thread, turn }) => join(poolFolder(root), 'chat', thread, `${turn}.txt`);

function checkWorkspaceTurn(root, record, run) {
  if (!record?.compute?.workspace || !record.workspaceGrant || run?.workspaceGrant !== record.workspaceGrant || workspaceGrantOf(root, record.cwd, record.compute) !== record.workspaceGrant
    || run.model !== record.compute.binding.model || run.effort !== record.compute.binding.effort || run.harness !== 'pi'
    || !record.compute.machine || record.compute.subagentMachine || run.hobkin?.from || run.hobkin?.id !== record.id || run.hobkin.turn !== record.turns
    || run.id !== turnRunId(record.id, record.turns) || run.id !== record.run || run.poolChatJob !== chatTurnJobId(record.compute.thread, record.turns)) {
    throw Error('The window no longer owns this named workspace turn. Nothing was sent.');
  }
}

function checkPrior(root, record, run, profile, prior) {
  const { machine, project, revision } = record.compute;
  const sameOwner = prior.caller?.kind === 'chat' && prior.caller.run === run.id && prior.id === run.poolChatJob;
  const sameTurn = prior.profile && fingerprint(prior.profile) === fingerprint(profile);
  const sameWorker = prior.expectedWorkerId === machine.workerId && prior.expectedPairedAt === machine.pairedAt && prior.pairingId === machine.pairingId && prior.coordinatorId === record.compute.coordinator && prior.pin === machine.name;
  const receipt = prior.profileReceipt;
  const actualWorker = prior.state !== 'finished' || (prior.machine === machine.name && prior.workerId === machine.workerId
    && receipt?.workerId === machine.workerId && receipt.fingerprint === prior.fingerprint && UUID.test(receipt.sessionId)
    && (!record.engineSession || receipt.sessionId === record.engineSession));
  const localPath = profile.source === 'empty' ? null : project;
  const sameInput = !record.workspaceGrant || (prior.cwd === localPath && prior.top === localPath && prior.briefFile === briefFor(root, profile)
    && prior.endpointId === machine.endpointId && prior.projectId === machine.projectId && Array.isArray(prior.tools) && !prior.tools.length
    && prior.fingerprint === fingerprint(wireJob(prior, run.hobkin.asked)));
  if (!sameOwner || !sameTurn || !sameWorker || !actualWorker || !sameInput || prior.project !== project || prior.revision !== revision || prior.model !== run.model || prior.effort !== run.effort) throw Error('The stored job does not match this chat turn; its outcome is unknown. Nothing was run again.');
}

/** The live window's committed run and words must authorize this exact transfer, including after a restart. */
export function checkWorkspaceDispatch(root, job, state) {
  const run = state.runs[job.caller?.run], record = state.hobkins?.[run?.hobkin?.id];
  checkWorkspaceTurn(root, record, run);
  if (record.state !== 'working' || run.status !== 'running' || run.poolChatStopping) throw Error('This window turn is no longer accepting dispatch.');
  checkPrior(root, record, run, profileOf(record.compute, record.turns), job);
  if (record.turns === 1 && job.revision && (record.autoTurn || job.profile.source === 'existing')) checkCurrentRevision(record.cwd, job.project, job.revision);
  return run.poolChatSubmitted ? 'allow' : 'wait';
}

export function chatJob(root, record, run) {
  const { machine, project, revision } = record.compute;
  const profile = profileOf(record.compute, run.hobkin.turn);
  if (record.compute.workspace || record.workspaceGrant || run.workspaceGrant) checkWorkspaceTurn(root, record, run);
  const id = run.poolChatJob;
  const prior = storedJob(root, id);
  if (prior) {
    checkPrior(root, record, run, profile, prior);
    return prior;
  }
  if (run.poolChatSubmitted) throw Error('The pool receipt is missing; the worker outcome is unknown. Nothing was run again.');
  if (run.poolChatStopping) return { state: 'cancelled', cancel: { state: 'confirmed' }, reason: 'Stopped before submission.' };
  checkChatGrant(root, record);
  const briefFile = briefFor(root, profile);
  writePrivate(briefFile, run.hobkin.asked);
  const spec = { id, title: 'Conversation turn', pin: machine.name, expectedWorkerId: machine.workerId, expectedPairedAt: machine.pairedAt,
    expectedPairingId: machine.pairingId, expectedProject: project, profile, briefFile, cwd: profile.source === 'empty' ? null : project,
    revision, model: run.model, effort: run.effort, caller: { kind: 'chat', run: run.id } };
  if (record.workspaceGrant) workspaceSpecs.set(spec, root);
  return submitJob(root, spec).job;
}

export function stopChat(root, record, run) {
  run.poolChatStopping = true;
  const job = chatJob(root, record, run);
  if (!isEnded(job)) requestCancel(root, job.id);
}

export function chatResult(job) {
  if (!isEnded(job)) return null;
  if (job.state === 'finished') return { status: 'completed', text: job.result?.text ?? '', sessionId: job.profileReceipt.sessionId, cost: null };
  return { status: job.state === 'cancelled' && job.cancel?.state === 'confirmed' ? 'interrupted' : 'failed',
    error: job.result?.error || job.reason || `The worker turn ${job.state}.`, text: job.result?.text ?? '', cost: null };
}
