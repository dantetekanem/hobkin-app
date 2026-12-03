import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { turnSchedule } from '../hobkin-ids.mjs';
import { requestCancel, submitJob } from './coordinator.mjs';
import { isEnded, poolFolder, storedJob, writePrivate } from './jobs.mjs';
import { coordinatorIdentity, poolMachines } from './machines.mjs';
import { CHAT, CHILD, safeRelative, validModel } from './profile-wire.mjs';
import { MACHINE_NAME, SHA256, UUID, sha256 } from './protocol.mjs';
import { projectOf, resolveRevision } from './source.mjs';

const inside = (parent, child) => {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('../') && !isAbsolute(path);
};

function checkTarget(root, target, project, capability) {
  if (!MACHINE_NAME.test(target?.name ?? '') || !UUID.test(target?.workerId ?? '') || !SHA256.test(target?.pairingId ?? '') || typeof target.pairedAt !== 'string') throw Error('Choose the paired worker again.');
  const machine = poolMachines(root)[target.name];
  if (!machine || machine.workerId !== target.workerId || machine.pairedAt !== target.pairedAt || machine.pairingId !== target.pairingId || machine.revokedAt) throw Error('That worker pairing changed or was revoked.');
  if (!machine.projects?.includes(project)) throw Error('That worker is not allowed this project.');
  if (!machine.contact?.facts?.capabilities?.includes(capability)) throw Error(`The selected worker does not support ${capability}.`);
  return { name: target.name, workerId: target.workerId, pairedAt: target.pairedAt, pairingId: machine.pairingId };
}

export function chatGrant(root, { cwd, machine, subagentMachine, mode, images }, binding) {
  if (!machine && !subagentMachine) throw Error('Choose a worker for this launch.');
  if (machine && subagentMachine) throw Error('An external chat cannot launch external subagents. Choose a local parent for external subagents.');
  if (binding.harness !== 'pi' || mode || images?.length) throw Error('External compute supports text-only Pi conversations, without Autoresearch.');
  const project = projectOf(cwd);
  const home = realpathSync(homedir()), data = realpathSync(root);
  if (!project.git || inside(project.key, home) || inside(project.key, data) || inside(data, project.key)) throw Error('External compute requires a committed project checkout, never Home or the Hobkin data folder.');
  const relativeCwd = relative(project.key, realpathSync(cwd)) || '.';
  if (!safeRelative(relativeCwd)) throw Error('Choose a project folder outside Git metadata.');
  if (!validModel(binding.model, binding.effort)) throw Error('The worker profile does not support that Pi model or effort.');
  const revision = resolveRevision(project.top, 'HEAD');
  return { coordinator: coordinatorIdentity(root).id, project: project.key, revision, relativeCwd, binding,
    ...(machine ? { machine: checkTarget(root, machine, project.key, CHAT), thread: randomUUID() } : {}),
    ...(subagentMachine ? { subagentMachine: checkTarget(root, subagentMachine, project.key, CHILD) } : {}) };
}

export function checkChatGrant(root, { cwd, compute }) {
  const { project, revision, machine, subagentMachine, relativeCwd } = compute;
  if (coordinatorIdentity(root).id !== compute.coordinator) throw Error('The coordinator for this compute grant changed.');
  if (projectOf(cwd).key !== project || (relative(project, realpathSync(cwd)) || '.') !== relativeCwd || resolveRevision(project, revision) !== revision) throw Error('The authorized checkout or revision is unavailable.');
  checkTarget(root, machine ?? subagentMachine, project, machine ? CHAT : CHILD);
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
    poolChatJob: `job-${sha256(`${thread}:${turn}`).slice(0,12)}`, status: 'running', cost: null, startedAt: at };
}

export function chatJob(root, record, run) {
  const { machine, project, revision, relativeCwd, thread } = record.compute;
  const id = run.poolChatJob;
  const prior = storedJob(root, id);
  if (prior) {
    const sameOwner = prior.caller?.kind === 'chat' && prior.caller.run === run.id && prior.id === id;
    const sameTurn = prior.profile?.kind === CHAT && prior.profile.thread === thread && prior.profile.turn === run.hobkin.turn && prior.profile.relativeCwd === relativeCwd;
    const sameWorker = prior.expectedWorkerId === machine.workerId && prior.expectedPairedAt === machine.pairedAt && prior.pairingId === machine.pairingId && prior.coordinatorId === record.compute.coordinator && prior.pin === machine.name;
    const receipt = prior.profileReceipt;
    const actualWorker = prior.state !== 'finished' || (prior.machine === machine.name && prior.workerId === machine.workerId
      && receipt?.workerId === machine.workerId && receipt.fingerprint === prior.fingerprint && UUID.test(receipt.sessionId)
      && (!record.engineSession || receipt.sessionId === record.engineSession));
    if (!sameOwner || !sameTurn || !sameWorker || !actualWorker || prior.project !== project || prior.revision !== revision || prior.model !== run.model || prior.effort !== run.effort) throw Error('The stored job does not match this chat turn; its outcome is unknown. Nothing was run again.');
    return prior;
  }
  if (run.poolChatSubmitted) throw Error('The pool receipt is missing; the worker outcome is unknown. Nothing was run again.');
  if (run.poolChatStopping) return { state: 'cancelled', cancel: { state: 'confirmed' }, reason: 'Stopped before submission.' };
  checkChatGrant(root, record);
  const briefFile = join(poolFolder(root), 'chat', thread, `${run.hobkin.turn}.txt`);
  writePrivate(briefFile, run.hobkin.asked);
  return submitJob(root, { id, title:'Conversation turn', pin: machine.name, expectedWorkerId: machine.workerId, expectedPairedAt: machine.pairedAt,
    expectedPairingId: machine.pairingId, expectedProject: project,
    profile: {kind: CHAT, thread, turn: run.hobkin.turn, relativeCwd}, briefFile, cwd: project,
    revision, model: run.model, effort: run.effort, caller: { kind: 'chat', run: run.id } }).job;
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
