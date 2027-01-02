import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { turnRunId } from '../hobkin-ids.mjs';
import { chatTurnJobId } from '../pool/placement.mjs';
import { fingerprint } from '../pool/profile-wire.mjs';
import { UUID } from '../pool/protocol.mjs';
import { macWorkspaceLabel } from './agent.mjs';
import { macAt, targetOfMac } from './registry.mjs';

export function macBinding(engine) {
  if (engine?.kind !== 'antigravity' || typeof engine.model !== 'string' || !/^gemini-[a-z0-9][a-z0-9._-]{0,120}$/.test(engine.model)
    || !['default', 'none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(engine.effort ?? 'default')) throw Error('Choose an explicit Gemini model for the native Mac.');
  return { harness: 'antigravity', model: engine.model, effort: engine.effort ?? 'default' };
}
function checkout(cwd) {
  const path = realpathSync(cwd), s = statSync(path);
  if (!s.isDirectory()) throw Error('The Mac assignment needs a project folder.');
  return fingerprint([path, s.dev, s.ino]);
}
export function macGrant(root, args, source) {
  const mac = macAt(root, args.machine);
  const home = args.cwd === '~';
  if (!mac || args.workspace !== undefined || args.mode || args.subagentMachine || args.images?.length
    || (home ? source !== null : !/^[a-f0-9]{40}$/.test(source?.revision))) {
    throw Error('Choose a registered native Mac and either Home or a committed Git project.');
  }
  const scope = home ? { macHome: true, project: macWorkspaceLabel(process.env, mac.workspace), revision: null, relativeCwd: '.', checkout: null }
    : { ...source, checkout: checkout(args.cwd) };
  return { nativeMac: true, ...scope, thread: randomUUID(), binding: macBinding(args.engine), machine: targetOfMac(mac) };
}
export function checkMacGrant(root, record) {
  const { compute, cwd, engine, workspaceGrant } = record;
  const mac = macAt(root, compute.machine);
  if (!mac || !UUID.test(compute.thread) || compute.subagentMachine || compute.workspace || record.mode
    || (compute.macHome === true
      ? compute.project !== macWorkspaceLabel(process.env, mac.workspace) || compute.revision !== null || compute.relativeCwd !== '.' || compute.checkout !== null
      : compute.macHome !== undefined || !/^[a-f0-9]{40}$/.test(compute.revision) || compute.checkout !== checkout(cwd))
    || fingerprint(macBinding(engine)) !== fingerprint(compute.binding)
    || workspaceGrant !== fingerprint({ root, cwd, compute })) throw Error('The native Mac, project or launch approval changed. Start a new conversation.');
  return mac;
}
export const macTurnKey = (record, run) => fingerprint([record.workspaceGrant, record.id, record.turns, record.engineSession, run.id, run.hobkin.asked]);
export function bindMacTurn(state, record, run) {
  if (Object.values(state.hobkins).some(other => other.id !== record.id && other.compute?.nativeMac && other.run
    && other.compute.machine.pairingId === record.compute.machine.pairingId)) throw Error('That Mac is busy.');
  run.macTurn = macTurnKey(record, run);
}
export function checkMacTurn(record, run, expectedKey) {
  const { compute, turns } = record;
  if (record.state !== 'working' || !compute?.nativeMac || run?.status !== 'running' || record.run !== run.id
    || run.id !== turnRunId(record.id, turns) || run.hobkin?.id !== record.id || run.hobkin.turn !== turns || run.hobkin.from
    || run.poolChatJob !== chatTurnJobId(compute.thread, turns) || run.workspaceGrant !== record.workspaceGrant
    || run.cwd !== record.cwd || run.harness !== 'antigravity' || run.model !== compute.binding.model || run.effort !== compute.binding.effort
    || !Number.isSafeInteger(turns) || turns < 1 || (turns === 1 ? record.engineSession !== null : !UUID.test(record.engineSession))
    || !run.macTurn || run.macTurn !== expectedKey || run.macTurn !== macTurnKey(record, run)) throw Error('The approved native Mac turn changed.');
}
