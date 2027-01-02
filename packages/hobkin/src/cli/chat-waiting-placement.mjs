import { realpathSync, statSync } from 'node:fs';
import { fingerprint } from './pool/profile-wire.mjs';
import { chatCheckoutIdentity, checkChatGrant, checkProjectCheckout } from './pool/chat.mjs';
import { projectOf, resolveRevision } from './pool/source.mjs';

// Additional native placements. Ordinary local Pi admission keeps its existing contract.
export function waitingPlacement(root, home, record, binding) {
  if (!record?.engine || record.mode === 'autoresearch') throw Error('Unsupported waiting mode.');
  const { compute, workspaceGrant, handoff, projectSessionTurn, engineSession, cwd } = record;
  const external = ['claude', 'antigravity'].includes(binding.harness);
  if (!compute && !workspaceGrant && !handoff && !projectSessionTurn && !external) {
    if (binding.harness !== 'pi') throw Error('Unsupported engine.');
    return null;
  }
  // Neither an empty workspace nor the other Mac's workspace folder has a local checkout.
  const path = compute?.workspace?.source === 'empty' || compute?.macHome ? null : realpathSync(cwd);
  const stat = path && statSync(path);
  if (stat && !stat.isDirectory()) throw Error('Checkout unavailable.');
  const folder = path ? [path, stat.dev, stat.ino] : null;
  if (compute || workspaceGrant) {
    if (compute?.nativeMac) {
      checkChatGrant(root, record);
      if (record.turns && (!engineSession || record.last?.status !== 'completed')) throw Error('Mac session unavailable.');
      if (!compute.macHome && !record.turns && resolveRevision(compute.project, 'HEAD') !== compute.revision) throw Error('Mac checkout changed.');
      return { identity: fingerprint([folder, compute, workspaceGrant, engineSession]), checkout: chatCheckoutIdentity(record),
        worker: compute.machine, placement: { engine: 'antigravity', worker: compute.machine.name, project: compute.project, revision: compute.revision } };
    }
    // Legacy ordinary worker chats have no sealed endpoint/project grant. Only the existing
    // worker composer can select them explicitly; do not infer permission from a pairing name.
    if (!compute?.machine?.endpointId || !compute.machine.projectId || !workspaceGrant || compute.subagentMachine
        || binding.harness !== 'pi' || (record.turns && (!engineSession || record.last?.status !== 'completed'))) throw Error('Worker grant unavailable.');
    checkChatGrant(root, record);
    if (compute.revision && !record.turns && resolveRevision(compute.project, 'HEAD') !== compute.revision) throw Error('Worker checkout changed.');
    const { machine, workspace, project, revision, relativeCwd } = compute;
    return { identity: fingerprint([folder, compute, workspaceGrant, engineSession]), checkout: chatCheckoutIdentity(record),
      worker: { name: machine.name, workerId: machine.workerId, pairingId: machine.pairingId, pairedAt: machine.pairedAt },
      placement: { engine: 'pi', worker: machine.name, workerId: machine.workerId, pairingId: machine.pairingId, pairedAt: machine.pairedAt,
        workspace: workspace?.name ?? null, source: workspace?.source ?? 'project', project, revision, relativeCwd } };
  }
  if (external && record.turns && !engineSession) throw Error('External session unavailable.');
  if (handoff && (!projectSessionTurn || !handoff.revision)) throw Error('Project grant unavailable.');
  const project = projectOf(cwd);
  const revision = project.git ? resolveRevision(project.key, 'HEAD') : null;
  // A handed-off project may have progressed since the approved move; bind this send to
  // the actual native checkout and its current revision, never restart the old handoff.
  if (handoff) checkProjectCheckout(root, home, path, revision);
  const session = projectSessionTurn && record.sessionFile && statSync(record.sessionFile);
  if (projectSessionTurn && (!handoff || !session?.isFile())) throw Error('Project session unavailable.');
  return { identity: fingerprint([folder, project, revision, binding, engineSession, record.sessionFile, session && [session.dev, session.ino], handoff, projectSessionTurn]),
    placement: { engine: binding.harness, checkout: path, project: project.key, revision } };
}
