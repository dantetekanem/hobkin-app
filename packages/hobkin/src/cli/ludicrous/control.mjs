import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprint } from '../pool/profile-wire.mjs';
import { MACHINE_NAME, REVISION } from '../pool/protocol.mjs';
import { tierBinding } from '../tiers.mjs';
import { PLAN_FILE, readPlan } from './areas.mjs';
import { assertControlRun, checkoutTip, controlGit, need, originOf, planBranch, projectCheckout, realRecord, refuse, requireClean } from './control-checkout.mjs';
import { planView } from './planning.mjs';
import { assertGrant, grantPacketWorker, inspectPacketGrant, packetDestination, packetWorkers } from './remote-packets.mjs';
import { checkPlanDisk, PHASES, planRun, readRun, TIERS, underWay } from './run.mjs';

// Only the installed host/producer holds these. A serialized or reconstituted pin has no authority.
const pins = new WeakMap();
const slugId = /^[a-z0-9][a-z0-9-]{0,59}$/;
const runId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;
const choice = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value) && !Object.hasOwn(Object.prototype, value);
const words = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.replace(/[\n\t]/g, ''));
const targetOf = grant => grant ? Object.fromEntries(['name', 'workerId', 'pairedAt', 'pairingId'].map(key => [key, grant[key]])) : null;

function currentRun(root) {
  if (!realRecord(root, 'ludicrous', 'current.json')) return null;
  const id = JSON.parse(readFileSync(join(root, 'ludicrous', 'current.json'), 'utf8')).run;
  need(typeof id === 'string' && runId.test(id) && realRecord(root, 'ludicrous', id, 'run.json'), 'unavailable');
  const run = readRun(root, id);
  need(run?.id === id && slugId.test(run.slug) && PHASES.includes(run.phase), 'unavailable');
  return run;
}

function requestOf(asked) {
  const { action, machine } = asked;
  const keys = { plan: ['slug', 'tier', 'idea', 'machine'], go: ['runId', 'answers', 'machine'], resume: ['runId', 'answers', 'machine'], stop: ['runId'] };
  need(Object.hasOwn(keys, action) && Object.keys(asked).every(k => k === 'action' || keys[action].includes(k)), 'invalid');
  need(machine === undefined || typeof machine === 'string' && MACHINE_NAME.test(machine), 'invalid');
  if (action === 'plan') need(typeof asked.slug === 'string' && slugId.test(asked.slug) && TIERS.includes(asked.tier) && words(asked.idea, 16384), 'invalid');
  else need(typeof asked.runId === 'string' && runId.test(asked.runId), 'invalid');
  if (asked.answers !== undefined) need(asked.answers && Object.getPrototypeOf(asked.answers) === Object.prototype && Object.keys(asked.answers).length <= 128, 'invalid');
  return structuredClone(asked);
}

/** Use only a committed, valid plan. In particular ignored/symlinked JSON and duplicate question/option IDs do not authorize a choice. */
function choices(folder, head, previous, supplied = {}) {
  need(controlGit(folder, 'ls-tree', head, '--', PLAN_FILE).startsWith('100644 blob '), 'unavailable');
  const committed = JSON.parse(controlGit(folder, 'show', `${head}:${PLAN_FILE}`));
  const rawPlan = readPlan(folder);
  need(fingerprint(committed) === fingerprint(rawPlan), 'unavailable');
  const plan = planView(folder, rawPlan);
  need(plan && plan.questions.length <= 128, 'unavailable');
  const offered = new Map();
  for (const question of plan.questions) {
    need(choice(question.id) && !offered.has(question.id) && words(question.question, 16384) && (question.why === null || words(question.why, 16384)), 'unavailable');
    need(question.options.length && question.options.length <= 64, 'unavailable');
    const options = new Set();
    question.options = question.options.map(({ id, label }) => {
      need(choice(id) && !options.has(id) && words(label, 16384), 'unavailable');
      options.add(id);
      return { id, label };
    });
    need(options.has(question.pick), 'unavailable');
    offered.set(question.id, options);
  }
  need(previous && Object.getPrototypeOf(previous) === Object.prototype, 'unavailable');
  const answers = { ...previous, ...supplied };
  for (const [id, answer] of Object.entries(answers)) need(offered.get(id)?.has(answer), 'invalid');
  return { plan, rawPlan, answers };
}

const modelBindings = (settings, tiers) => Object.fromEntries(tiers.map(tier => {
  const { model, effort } = tierBinding(settings, tier);
  need(words(model, 256) && words(effort, 40), 'unavailable');
  return [tier, { model, effort }];
}));

export function controlBinding(run, settings, tier) {
  if (!run.control) return tierBinding(settings, tier);
  const bound = run.control.bindings?.[tier];
  need(bound && run.control.launcher === fingerprint(settings.launcher ?? null));
  return bound;
}

function observe(conductor, asked) {
  const { root } = conductor, { action } = asked;
  need(realRecord(root, 'work', 'projects.jsonl'), 'unavailable');
  const current = currentRun(root);
  const planning = action === 'plan';
  if (planning) need(!underWay(current), 'busy');
  else need(current?.id === asked.runId);
  const slug = planning ? asked.slug : current.slug;
  const retry = planning && current?.slug === slug && current.phase === 'stopped' && current.planned === false;
  const run = planning && !retry ? null : current;
  const source = projectCheckout(root, slug, { withTip: true }), { folder, project, tip } = source;
  const held = project.ludicrous?.run;
  need(run ? held === run.id || retry && !held : !held, 'unavailable');
  const origin = originOf(folder);
  const observed = { source, tip, origin };
  const idea = planning ? asked.idea.trim() : run.idea, tier = planning ? asked.tier : run.tier;
  need(words(idea, 16384) && TIERS.includes(tier), 'unavailable');
  if (run) {
    need(realpathSync(run.folder) === folder && run.branch === tip.branch && run.remote === origin.remote && REVISION.test(run.baseCommit)
      && typeof run.planned === 'boolean' && typeof run.approved === 'boolean' && typeof run.base === 'string');
    controlGit(folder, 'merge-base', '--is-ancestor', run.baseCommit, tip.head);
    assertControlRun(root, run, { retryPlan: retry, observed });
    if (run.workerGrant) assertGrant(root, run, { observed });
  }
  if (action !== 'stop') requireClean(source);
  let answers = {}, plan = null, rawPlan = null, destination = null;
  const build = action === 'go' || action === 'resume';
  if (planning) {
    if (retry) need(!run.approved && !run.workerGrant && idea === run.idea && tier === run.tier);
    checkPlanDisk(conductor.measure({ folder }));
    if (asked.machine) destination = packetDestination(root, asked.machine); // advice only; never stored as a worker grant
  } else if (build) {
    need(run.planned && (action === 'go' ? run.phase === 'plan-ready' && !run.approved && !run.workerGrant : run.phase === 'stopped'));
    need(!packetWorkers(root, run).length, 'busy');
    if (!run.approved) need(!Object.keys(run.answers ?? {}).length && !run.workerGrant);
    ({ plan, rawPlan, answers } = choices(folder, tip.head, run.answers, asked.answers));
    const previous = run.workerGrant, name = asked.machine ?? previous?.name;
    // Recovery is not an invitation to retarget a previously approved build. A lost pairing can never turn it local.
    if (action === 'resume' && run.approved) need((name ?? null) === (previous?.name ?? null));
    if (name) {
      destination = packetDestination(root, name);
      if (previous) need(fingerprint(targetOf(previous)) === fingerprint(destination.target) && previous.endpointId === destination.endpointId);
      inspectPacketGrant(root, run.id, destination.target, { run, plan: rawPlan, project: folder, endpointId: destination.endpointId, activeChecked: true });
    }
  } else {
    need(['planning', 'plan-ready', 'building', 'waiting'].includes(run.phase));
    if (run.workerGrant) destination = { target: targetOf(run.workerGrant), endpointId: run.workerGrant.endpointId }; // no reachability needed to request cancellation
  }
  const { base, baseCommit, branch } = run ?? planBranch(folder, slug, tip.branch);
  const approved = run?.approved === true;
  const settings = conductor.settings();
  const stage = build || !planning && approved ? 'build' : 'plan';
  const bindings = action === 'stop' && run.control ? run.control.bindings : modelBindings(settings, stage === 'plan' ? ['max'] : ['fast', 'mid', 'high', 'max']);
  const launcher = action === 'stop' && run.control ? run.control.launcher : fingerprint(settings.launcher ?? null);
  const control = { version: 1, stage, source: source.identity, destination: origin.destination, revision: planning && !retry ? baseCommit : tip.head, bindings, launcher };
  const display = { action, runId: run?.id ?? null, phase: run?.phase ?? null, slug, idea, tier, approved, folder, branch, head: tip.head, base, baseCommit,
    hasRemote: origin.remote !== null, workerMachine: destination?.target ?? null, plan, answers, bindings };
  // Even when a fresh plan has no run ID yet, replacing a prior run or the actual checkout while consent is pending invalidates it.
  const signature = fingerprint({ display, control, active: current && [current.id, current.phase, current.planned, current.approved, current.startedAt, current.stoppedAt,
    current.step, current.control?.generation, current.workerGrant, current.answers], held, checkedOut: tip.branch, endpoint: destination?.endpointId });
  return { signature, display, control, folder, base, baseCommit, branch, remote: origin.remote };
}

export function previewControl(conductor, request) {
  try {
    const asked = requestOf(request), { signature, display } = observe(conductor, asked);
    const pin = Object.freeze({});
    pins.set(pin, { conductor, asked, signature });
    return { pin, display: structuredClone(display) };
  } catch (error) { refuse(['stale', 'invalid', 'busy'].includes(error?.code) ? error.code : 'unavailable'); }
}

export async function commitControl(conductor, pin, assertOwner) {
  const kept = pins.get(pin);
  need(kept?.conductor === conductor && typeof assertOwner === 'function');
  pins.delete(pin); // denial, disconnect, failure or competing commit cannot reuse this answer/approval
  const { asked } = kept;
  let entered = false;
  const admit = () => {
    const observed = observe(conductor, asked);
    need(observed.signature === kept.signature);
    need(assertOwner() === undefined); // final synchronous host/home/epoch/signal check, inside the conductor's ordinary command queue
    observed.control.generation = randomUUID();
    entered = true;
    return observed;
  };
  try {
    let run;
    if (asked.action === 'plan') {
      run = await planRun(conductor.root, asked, { now: conductor.now(), measure: conductor.measure, authorize: admit });
      conductor.onChange();
    } else {
      const { display, control } = admit();
      if (asked.action === 'stop') run = await conductor.stopRun(control);
      else {
        const workerGrant = display.workerMachine ? grantPacketWorker(conductor.root, asked.runId, display.workerMachine) : null;
        run = conductor.approve(display.answers, workerGrant, control);
      }
    }
    return { runId: run.id, slug: run.slug, phase: run.phase };
  } catch { refuse(entered ? 'unconfirmed' : 'stale'); }
}
