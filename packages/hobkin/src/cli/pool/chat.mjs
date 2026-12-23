import { randomUUID } from 'node:crypto';
import { bindMacTurn, checkMacGrant, checkMacTurn, macGrant } from '../native-mac/grant.mjs';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { turnRunId, turnSchedule } from '../hobkin-ids.mjs';
import { requestCancel, submitJob } from './coordinator.mjs';
import { isEnded, poolFolder, readJob, storedJob, writePrivate } from './jobs.mjs';
import { launchProjectSource } from './launch-placement.mjs';
import { coordinatorIdentity, pairedCoordinatorId, poolMachine } from './machines.mjs';
import { BOUND_CHAT_CALLER, advertises, chatTurnJobId, emptyScope, namedWorkspace } from './placement.mjs';
import { fingerprint, projectIdentity, wireJob } from './profile-wire.mjs';
import { CHAT, CHILD, MACHINE_NAME, SHA256, TEST_CHAT, UUID, WORKSPACE_CHAT, tokenHash, validModel, validWorkspaceName } from './protocol.mjs';
import { projectOf, resolveRevision } from './source.mjs';

const threadTurn = (compute, durableTurn) => durableTurn - (compute.move?.afterTurn ?? 0);
// Only a newly bound ordinary chat, or a named workspace, has a pinned project identity on its native grant.
const boundPlainChat = compute => !compute?.workspace && compute?.machine?.projectId !== undefined;

const inside = (parent, child) => {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('../') && !isAbsolute(path);
};

export const workspaceGrantOf = (root, cwd, compute) => fingerprint({ root, cwd, compute });

// A window confirms this real checkout root at its current HEAD, not a path/commit chosen by an agent.
export function checkProjectCheckout(root, home, cwd, revision) {
  const project = projectOf(cwd), data = realpathSync(root);
  if (!project.git || project.key !== cwd || inside(cwd, realpathSync(home)) || inside(cwd, data) || inside(data, cwd)
    || resolveRevision(cwd, 'HEAD') !== revision) throw Error('The approved project checkout or revision changed. Review it again.');
}

function checkTarget(root, target, project, capability, bindProject = false) {
  if (!MACHINE_NAME.test(target?.name ?? '') || !UUID.test(target?.workerId ?? '') || !SHA256.test(target?.pairingId ?? '') || typeof target.pairedAt !== 'string') throw Error('Choose the paired worker again.');
  const machine = poolMachine(root, target.name);
  if (!machine || machine.workerId !== target.workerId || machine.pairedAt !== target.pairedAt || machine.pairingId !== target.pairingId || machine.revokedAt) throw Error('That worker pairing changed or was revoked.');
  const named = namedWorkspace({ kind: capability });
  if (!advertises(machine.contact?.facts, capability)) throw Error(`The selected worker does not support ${capability}.`);
  const endpointId = named || bindProject || target.endpointId !== undefined ? fingerprint(machine.link) : null;
  if (target.endpointId !== undefined && target.endpointId !== endpointId) throw Error('The selected worker endpoint changed. Choose the pairing again.');
  return { name: target.name, workerId: target.workerId, pairedAt: target.pairedAt, pairingId: machine.pairingId,
    ...(endpointId ? { endpointId } : {}), ...(named || (capability === CHAT && bindProject) ? { projectId: projectIdentity(tokenHash(machine.token), project) } : {}) };
}

function workspaceKind(workspace) {
  if (workspace === undefined) return CHAT;
  if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace) || !validWorkspaceName(workspace.name)
    || !['empty', 'project'].includes(workspace.source) || typeof workspace.testing !== 'boolean'
    || Object.keys(workspace).length !== 3 || !['name', 'source', 'testing'].every(key => Object.hasOwn(workspace, key))) throw Error('Invalid worker workspace name, source or testing permission.');
  return workspace.testing ? TEST_CHAT : WORKSPACE_CHAT;
}

export function chatGrant(root, { cwd, machine, subagentMachine, mode, images, workspace, engine }, binding, homePath = homedir(), seal = false) {
  if (!machine && !subagentMachine) throw Error('Choose a worker for this launch.');
  if (machine && subagentMachine) throw Error('An external chat cannot launch external subagents. Choose a local parent for external subagents.');
  if (binding.harness === 'antigravity' && machine) {
    // Only an explicit Home selection skips the local Git grant. A bad checkout never changes the destination.
    const source = cwd === '~' ? null : launchProjectSource(root, homePath, cwd);
    return macGrant(root, { cwd, machine, subagentMachine, mode, images, workspace, engine }, source);
  }
  if (binding.harness !== 'pi' || mode || images?.length) throw Error('External compute supports text-only Pi conversations, without Autoresearch.');
  const kind = workspaceKind(workspace);
  if (workspace && !machine) throw Error('A named worker workspace needs an external chat destination.');
  if (!validModel(binding.model, binding.effort)) throw Error('The worker profile does not support that Pi model or effort.');
  const thread = machine ? randomUUID() : null;
  if (workspace?.source === 'empty') {
    if (cwd !== homePath) throw Error('An empty worker workspace takes no Mac folder.');
    const project = emptyScope(thread);
    return { coordinator: coordinatorIdentity(root).id, project, revision: null, relativeCwd: '.', binding,
      machine: checkTarget(root, machine, project, kind), thread, workspace: { ...workspace } };
  }
  if (workspace && (!isAbsolute(cwd) || realpathSync(cwd) === realpathSync(homePath))) throw Error('A seeded worker workspace requires a project checkout, never Home.');
  const source = launchProjectSource(root, homePath, cwd);
  return { coordinator: coordinatorIdentity(root).id, ...source, binding,
    ...(workspace ? { workspace: { ...workspace } } : {}),
    ...(machine ? { machine: checkTarget(root, machine, source.project, kind, seal), thread } : {}),
    ...(subagentMachine ? { subagentMachine: checkTarget(root, subagentMachine, source.project, CHILD, seal) } : {}) };
}

export function checkChatGrant(root, record, { grantVerified = false } = {}) {
  const { cwd, compute, workspaceGrant } = record;
  if (compute.nativeMac) return checkMacGrant(root, record);
  const { project, revision, machine, subagentMachine, relativeCwd, workspace, thread } = compute;
  if (!compute.coordinator || pairedCoordinatorId(root) !== compute.coordinator) throw Error('The coordinator for this compute grant changed.');
  const kind = workspaceKind(workspace);
  if ((workspace || workspaceGrant || boundPlainChat(compute)) && (!machine || subagentMachine || (!grantVerified && workspaceGrant !== workspaceGrantOf(root, cwd, compute)))) throw Error('The original worker workspace grant changed. Start a new conversation.');
  if (workspace?.source === 'empty') {
    if (!UUID.test(thread) || project !== emptyScope(thread) || revision !== null || relativeCwd !== '.') throw Error('The empty workspace scope changed.');
    checkTarget(root, machine, project, kind);
    return;
  }
  if (projectOf(cwd).key !== project || (relative(project, realpathSync(cwd)) || '.') !== relativeCwd || resolveRevision(project, revision) !== revision) throw Error('The authorized checkout or revision is unavailable.');
  checkTarget(root, machine ?? subagentMachine, project, machine ? kind : CHILD);
}

export function checkRemoteWords(text, images) {
  if (images?.length) throw Error('External chats accept text only, not images.');
  if (text?.trimStart().startsWith('/')) throw Error('External chat does not support slash commands.');
}

// For a confirmed waiting send, pin the actual local checkout independently of the
// persisted worker grant. Empty workspaces intentionally have no local checkout.
export function chatCheckoutIdentity(record) {
  if (record.compute.workspace?.source === 'empty' || record.compute.macHome) return fingerprint(null);
  const path = realpathSync(record.cwd), stat = statSync(path);
  if (!stat.isDirectory()) throw Error('The approved checkout is unavailable.');
  return fingerprint([path, stat.dev, stat.ino]);
}
function checkChatCheckout(record, run) {
  if (run.chatCheckoutIdentity !== undefined && run.chatCheckoutIdentity !== chatCheckoutIdentity(record)) throw Error('The approved checkout changed. Nothing was sent.');
}

// The thread pointer, user words and pool id commit together. No local agent is admitted or warmed.
export function admitChatTurn(state, record, asked, at, noteId, confirmedCheckout) {
  const { binding, thread } = record.compute;
  const turn = record.turns;
  state.runs[record.run] = { id: record.run, kind: 'background', scheduleId: turnSchedule(record.id), title: record.title,
    cwd: record.cwd, ...binding, hobkin: { id: record.id, turn, asked, ...(noteId ? { noteId } : {}) },
    ...(record.workspaceGrant ? { workspaceGrant: record.workspaceGrant } : {}),
    ...(confirmedCheckout ? { chatCheckoutIdentity: confirmedCheckout } : {}),
    poolChatJob: chatTurnJobId(thread, threadTurn(record.compute, turn)), status: 'running', cost: null, startedAt: at };
  if (record.compute.nativeMac) bindMacTurn(state, record, state.runs[record.run]);
}

function profileOf(compute, durableTurn) {
  const { thread, relativeCwd, workspace } = compute;
  return { kind: workspaceKind(workspace), thread, turn: threadTurn(compute, durableTurn), relativeCwd,
    ...(workspace ? { workspaceName: workspace.name, source: workspace.source } : {}) };
}

const workspaceSpecs = new WeakMap(); // An ordinary pool submission cannot request a named workspace by passing fields.
export const windowWorkspaceSpec = (root, spec) => workspaceSpecs.get(spec) === root;
const briefFor = (root, { thread, turn }) => join(poolFolder(root), 'chat', thread, `${turn}.txt`);

function checkWorkspaceTurn(root, record, run, { grantVerified = false } = {}) {
  const move = record?.compute?.move;
  if (move && (record.handoff?.run !== turnRunId(record.id, move.afterTurn + 1) || record.handoff.intent !== move.intent
    || (run?.hobkin?.turn === move.afterTurn + 1 && fingerprint(run.hobkin.asked) !== move.taskHash))) throw Error('The window project approval or its task changed. Nothing was sent.');
  if ((!record?.compute?.workspace && !boundPlainChat(record?.compute)) || !record.workspaceGrant || run?.workspaceGrant !== record.workspaceGrant || (!grantVerified && workspaceGrantOf(root, record.cwd, record.compute) !== record.workspaceGrant)
    || run.model !== record.compute.binding.model || run.effort !== record.compute.binding.effort || run.harness !== 'pi'
    || !record.compute.machine || record.compute.subagentMachine || run.hobkin?.from || run.hobkin?.id !== record.id || run.hobkin.turn !== record.turns
    || run.id !== turnRunId(record.id, record.turns) || run.id !== record.run || run.poolChatJob !== chatTurnJobId(record.compute.thread, threadTurn(record.compute, record.turns))) {
    throw Error('The window no longer owns this granted conversation turn. Nothing was sent.');
  }
}

function checkPrior(root, record, run, profile, prior) {
  const { machine, project, revision } = record.compute;
  const sameOwner = prior.caller?.kind === (boundPlainChat(record.compute) ? BOUND_CHAT_CALLER : 'chat') && prior.caller.run === run.id && prior.id === run.poolChatJob;
  const sameTurn = prior.profile && fingerprint(prior.profile) === fingerprint(profile);
  const sameWorker = prior.expectedWorkerId === machine.workerId && prior.expectedPairedAt === machine.pairedAt && prior.pairingId === machine.pairingId && prior.coordinatorId === record.compute.coordinator
    && (!machine.endpointId || prior.endpointId === machine.endpointId) && prior.pin === machine.name;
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

// Moving a worker chat spends a completed empty-workspace turn, not a cached copy of its worker selector.
export function checkEmptyChatSource(root, record, run) {
  if (record.compute.workspace?.source !== 'empty' || !record.workspaceGrant || run.workspaceGrant !== record.workspaceGrant
    || !record.engineSession || run.result.sessionId !== record.engineSession) throw Error('The original empty workspace grant or session is unavailable.');
  checkChatGrant(root, record);
  const profile = profileOf(record.compute, run.hobkin.turn);
  const job = storedJob(root, chatTurnJobId(profile.thread, profile.turn));
  if (job?.state !== 'finished' || job.result?.text !== run.result.text) throw Error('The proposing worker turn has no matching completed receipt.');
  checkPrior(root, record, run, profile, job);
}

/** The live window's committed run and words must authorize this exact transfer, including after a restart. */
export function checkWorkspaceDispatch(root, job, state) {
  const run = state.runs[job.caller?.run], record = state.hobkins?.[run?.hobkin?.id];
  checkWorkspaceTurn(root, record, run);
  checkChatGrant(root, record, { grantVerified: true });
  checkChatCheckout(record, run);
  if (record.state !== 'working' || run.status !== 'running' || run.poolChatStopping) throw Error('This window turn is no longer accepting dispatch.');
  if (record.handoff?.run === run.id && resolveRevision(record.cwd, 'HEAD') !== record.compute.revision) throw Error('The approved project revision changed before transfer.');
  checkPrior(root, record, run, profileOf(record.compute, record.turns), job);
  return run.poolChatSubmitted ? 'allow' : 'wait';
}

export function chatJob(root, record, run) {
  const { machine, project, revision } = record.compute;
  const profile = profileOf(record.compute, run.hobkin.turn);
  if (record.compute.workspace || boundPlainChat(record.compute) || record.workspaceGrant || run.workspaceGrant) checkWorkspaceTurn(root, record, run);
  checkChatCheckout(record, run);
  const id = run.poolChatJob;
  const prior = storedJob(root, id);
  if (prior) {
    checkPrior(root, record, run, profile, prior);
    return prior;
  }
  if (run.poolChatSubmitted) throw Error('The pool receipt is missing; the worker outcome is unknown. Nothing was run again.');
  if (run.poolChatStopping) return { state: 'cancelled', cancel: { state: 'confirmed' }, reason: 'Stopped before submission.' };
  checkChatGrant(root, record);
  if (record.workspaceGrant && profile.turn === 1 && profile.source !== 'empty' && resolveRevision(project, 'HEAD') !== revision) throw Error('The approved project revision changed before submission.');
  const briefFile = briefFor(root, profile);
  writePrivate(briefFile, run.hobkin.asked);
  const spec = { id, title: 'Conversation turn', pin: machine.name, expectedWorkerId: machine.workerId, expectedPairedAt: machine.pairedAt,
    expectedPairingId: machine.pairingId, expectedEndpointId: machine.endpointId, expectedCoordinatorId: record.compute.coordinator,
    expectedProject: project, profile, briefFile, cwd: profile.source === 'empty' ? null : project,
    revision, model: run.model, effort: run.effort, caller: { kind: boundPlainChat(record.compute) ? BOUND_CHAT_CALLER : 'chat', run: run.id } };
  if (record.workspaceGrant) workspaceSpecs.set(spec, root);
  return submitJob(root, spec).job;
}

// Compare committed chat ownership and the persisted queue receipt before asking the native pool to cancel.
// Never recreate a submitted job, redirect it to a replacement pairing, or ask twice.
export function checkChatStop(root, record, run) {
  if (record.compute.nativeMac) {
    checkMacTurn(record, run, run.macTurn);
    if (run.poolChatStopping || run.macSettling) throw Error('This Mac turn is already stopping or finished.');
    return;
  }
  checkChatGrant(root, record);
  if (!record.compute.machine || record.state !== 'working' || run?.status !== 'running' || run.id !== record.run
    || run.id !== turnRunId(record.id, record.turns) || run.hobkin?.id !== record.id || run.hobkin.turn !== record.turns
    || run.cwd !== record.cwd || run.model !== record.compute.binding.model || run.effort !== record.compute.binding.effort
    || run.harness !== 'pi' || run.poolChatStopping) throw Error('That external turn is no longer working.');
  const profile = profileOf(record.compute, record.turns);
  if (run.poolChatJob !== chatTurnJobId(profile.thread, profile.turn)) throw Error('That external turn changed its pool job.');
  if (record.workspaceGrant || run.workspaceGrant || record.compute.workspace || boundPlainChat(record.compute)) checkWorkspaceTurn(root, record, run, { grantVerified: Boolean(record.workspaceGrant) });
  const job = readJob(root, run.poolChatJob);
  if (job) {
    checkPrior(root, record, run, profile, job);
    if (job.machine && job.machine !== record.compute.machine.name || job.workerId && job.workerId !== record.compute.machine.workerId) throw Error('The assigned worker changed.');
    if (job.cancel || isEnded(job)) throw Error('That worker turn already has an outcome or cancellation request.');
  } else if (run.poolChatSubmitted) throw Error('The worker receipt is missing.');
}

export function stopChat(root, record, run) {
  if (record.compute.nativeMac) {
    checkChatStop(root, record, run);
    run.poolChatStopping = true;
    return;
  }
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
