import { realpathSync } from 'node:fs';
import { macWorkspaceLabel } from '../native-mac/agent.mjs';
import { macAt } from '../native-mac/registry.mjs';
import { macBinding } from '../native-mac/grant.mjs';
import { isAbsolute, relative } from 'node:path';
import { storedJobs } from './jobs.mjs';
import { pairedCoordinatorId, poolMachine } from './machines.mjs';
import { advertises, emptyScope, occupied } from './placement.mjs';
import { fingerprint, projectIdentity } from './profile-wire.mjs';
import { CHAT, CHILD, MACHINE_NAME, SHA256, TEST_CHAT, UUID, WORKSPACE_CHAT, safeRelative, tokenHash } from './protocol.mjs';
import { projectOf, resolveRevision } from './source.mjs';

const contains = (parent, child) => {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('../') && !isAbsolute(path);
};

/** Only the current committed Git checkout; never Home, Git metadata or the runtime's own data. */
export function launchProjectSource(root, home, cwd) {
  const project = projectOf(cwd), data = realpathSync(root);
  if (!project.git || contains(project.key, realpathSync(home)) || contains(project.key, data) || contains(data, project.key)) {
    throw Error('External compute requires a committed project checkout, never Home or the Hobkin data folder.');
  }
  const relativeCwd = relative(project.key, realpathSync(cwd)) || '.';
  if (!safeRelative(relativeCwd)) throw Error('Choose a project folder outside Git metadata.');
  return { project: project.key, revision: resolveRevision(project.top, 'HEAD'), relativeCwd };
}

const sameTarget = (a, b) => a && b ? ['name', 'workerId', 'pairedAt', 'pairingId'].every(key => a[key] === b[key]) : a === b;
const same = (a, b) => a === b || fingerprint(a ?? null) === fingerprint(b ?? null);

function pairedAtDestination(root, target) {
  if (!MACHINE_NAME.test(target?.name ?? '') || !UUID.test(target.workerId) || !SHA256.test(target.pairingId)) return null;
  const machine = poolMachine(root, target.name);
  const coordinator = pairedCoordinatorId(root);
  if (!coordinator || !machine?.link || machine.revokedAt || !sameTarget(machine, target)) return null;
  const endpointId = fingerprint(machine.link);
  return { machine, coordinator, endpointId, pin: fingerprint({ coordinator, endpointId }) };
}

/** Only for the trusted host's preview version. Neither the endpoint nor this private pin goes into discovery/command JSON. */
export function launchPlacementPin(root, target) {
  try { return macAt(root, target)?.pairingId ?? pairedAtDestination(root, target)?.pin ?? null; } catch { return null; }
}

/**
 * Synchronous final native check, called inside the durable mutation, NOT before waiting for it. The detached plan
 * and host-owned liveness check are private call arguments, never accepted by a public command or saved as authority.
 * Admission commits the usual immutable native compute grant. Existing worker recovery and cancellation still own it.
 */
export function checkLaunchPlacement(root, home, args, compute, binding, guard) {
  const plan = guard?.plan;
  const refuse = () => { throw Error('The approved launch or its placement changed. Review it again.'); };
  if (!plan || typeof guard.assertCurrent !== 'function' || guard.assertCurrent() !== undefined) refuse();
  if (plan.cwd !== realpathSync(args.cwd) || plan.title !== args.title || plan.firstMessage !== (args.text === undefined ? 'wait' : 'send')
    || !sameTarget(plan.machine, args.machine) || !sameTarget(plan.subagentMachine, args.subagentMachine) || !same(plan.workspace, args.workspace)) refuse();
  const effective = binding?.harness === 'pi' ? { kind: 'pi', model: binding.model, effort: binding.effort } : args.engine;
  if (binding?.harness !== plan.engine?.kind || !same(effective, plan.engine)) refuse();
  const target = plan.machine ?? plan.subagentMachine;
  if (!target) {
    if (compute || plan.workspace || plan.grant !== 'none' || plan.project !== undefined || plan.revision !== undefined || guard.placementPin !== undefined) refuse();
    return;
  }
  if (compute?.nativeMac) {
    const mac = macAt(root, target);
    if (!mac || guard.placementPin !== mac.pairingId || !plan.machine || plan.subagentMachine || plan.workspace
      || !sameTarget(plan.machine, compute.machine) || !same(macBinding(effective), compute.binding)) refuse();
    if (compute.macHome) {
      if (args.cwd !== home || plan.grant !== 'none' || plan.project !== undefined || plan.revision !== undefined
        || compute.project !== macWorkspaceLabel(process.env, mac.workspace) || compute.revision !== null || compute.relativeCwd !== '.' || compute.checkout !== null) refuse();
    } else {
      const source = launchProjectSource(root, home, args.cwd);
      if (plan.grant !== 'project' || plan.project !== source.project || plan.revision !== source.revision
        || !Object.keys(source).every(key => source[key] === compute[key])) refuse();
    }
    return;
  }
  if (!compute || binding.harness !== 'pi' || !same(binding, compute.binding) || !sameTarget(plan.machine, compute.machine)
    || !sameTarget(plan.subagentMachine, compute.subagentMachine) || !same(plan.workspace, compute.workspace) || (plan.machine && plan.subagentMachine)) refuse();
  const paired = pairedAtDestination(root, target);
  if (!paired || paired.pin !== guard.placementPin || paired.coordinator !== compute.coordinator
    || paired.endpointId !== (compute.machine ?? compute.subagentMachine).endpointId) refuse();
  const { machine } = paired;
  if (compute.machine && compute.machine.projectId !== projectIdentity(tokenHash(machine.token), compute.project)) refuse();
  const role = plan.subagentMachine ? CHILD : !plan.workspace ? CHAT : plan.workspace.testing ? TEST_CHAT : WORKSPACE_CHAT;
  if (machine.contact?.reachable !== true || !advertises(machine.contact.facts, role)
    || !Number.isSafeInteger(machine.slots) || machine.slots <= occupied(machine.name, storedJobs(root))) refuse();
  if (plan.workspace?.source === 'empty') {
    if (!plan.machine || args.cwd !== home || plan.grant !== 'none' || plan.project !== undefined || plan.revision !== undefined
      || !UUID.test(compute.thread) || compute.project !== emptyScope(compute.thread) || compute.revision !== null || compute.relativeCwd !== '.') refuse();
  } else {
    const source = launchProjectSource(root, home, args.cwd);
    if (plan.grant !== 'project' || source.project !== plan.project || source.revision !== plan.revision
      || !Object.keys(source).every(key => source[key] === compute[key])) refuse();
  }
}
