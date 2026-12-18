import { readFileSync } from 'node:fs';
import { commitOf, recordEvidence, treeOf } from '../work/evidence.mjs';
import { paths, readProject } from '../work/store.mjs';
import { createLink } from './link.mjs';
import { coordinatorIdentity, readMachines } from './machines.mjs';
import { CHECK_NAME, CHECK_PROJECT, MOST_CHECK_WALL_MS, PROTOCOL, REVISION, WORKER_ENDED, newJobId } from './protocol.mjs';
import { makeBundle } from './source.mjs';

/**
 * `hobkin pool check` (098-check-evidence): one of a paired machine's own named checks, run there once on one commit of a
 * project, in that machine's isolated runner, and its pass or fail kept in the project's ledger as `pool` evidence for the
 * commit's tree. Only the check's name and the commit travel, the commit as a git bundle. The worker refuses a name it does
 * not keep, and runs nothing when its isolated runner is missing.
 *
 * What comes back is kept only when it is that check's answer for that commit and its tree as this Mac computes it, with an
 * exit code. A check that was refused, never sent, stopped, lost, timed out or answered for anything else keeps nothing.
 */

// How long the Mac keeps asking a machine it cannot hear before it says the check was lost.
export const PATIENCE_MS = 120_000;
// How often it asks how the check is doing.
export const CHECK_POLL_MS = 1000;
// How long past the check's own limit a job may take to check out its code and end, before the Mac stops waiting for it.
const END_MARGIN_MS = 5 * 60_000;
const MOST_REASON_CHARS = 2000;

const sleep = (ms, signal) => new Promise(resolve => {
  if (signal?.aborted) return resolve();
  const done = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
});

const ended = job => WORKER_ENDED.includes(job?.state);
const wholeExit = code => Number.isInteger(code) && code >= 0 && code <= 255;

/**
 * Runs `request` (`{ machine, project, check, revision }`) and resolves its answer, which `hobkin pool check` prints:
 * `state` is `finished` when the check ran to an exit code, and otherwise `refused`, `unreachable`, `failed`, `timed-out`,
 * `mismatch`, `cancelled` or `lost`, with its `reason`. `kept` is the ledger's new record, or null. `signal` stops it: the
 * worker is asked to stop the check, and nothing is kept.
 */
export async function runPoolCheck(root, { machine: name, project: slug, check, revision }, {
  link = createLink(), now = Date.now, pollMs = CHECK_POLL_MS, patienceMs = PATIENCE_MS, signal,
} = {}) {
  const facts = { machine: name, project: slug, check, commit: null, tree: null, job: null };
  const answer = (state, { reason, ...more } = {}) => ({
    state, ...facts, outcome: 'unknown', exitCode: null, cut: false, output: '', durationMs: null, kept: null,
    ...more, ...(reason ? { reason: String(reason).slice(0, MOST_REASON_CHARS) } : {}),
  });
  const refused = (code, reason) => answer('refused', { code, reason });

  // Everything this Mac can tell by itself is told before anything is sent.
  if (typeof check !== 'string' || !CHECK_NAME.test(check)) {
    return refused('bad-check', `${JSON.stringify(String(check ?? ''))} is no check name. A check is asked for by the name its machine keeps it under, such as test, and never by a command. Nothing was sent.`);
  }
  if (typeof revision !== 'string' || !REVISION.test(revision)) {
    return refused('bad-revision', `${JSON.stringify(String(revision ?? ''))} is no whole commit id. Give all 40 (or 64) lowercase hex digits of one commit. Nothing was sent.`);
  }
  const machines = readMachines(root);
  const machine = Object.hasOwn(machines, name) ? machines[name] : null;
  if (!machine) return refused('unknown-machine', `No machine named ${name} is paired with this hobkin. hobkin pool lists them. Nothing was sent.`);
  if (machine.revokedAt) return refused('revoked', `${name} was revoked, so it gets nothing new. Nothing was sent.`);
  const project = typeof slug === 'string' && CHECK_PROJECT.test(slug) ? readProject(root, slug) : null;
  if (!project) return refused('unknown-project', `hobkin knows no project named ${slug}. Nothing was sent.`);
  const top = project.path ?? paths(root, project.slug).clone;
  const commit = commitOf(top, revision);
  const tree = commit === revision ? treeOf(top, revision) : null;
  if (!tree) return refused('unknown-commit', `${revision} is no commit of ${slug} in ${top}. Nothing was sent.`);
  Object.assign(facts, { commit, tree });

  const call = async (header, source = null) => {
    try {
      return await link.call(machine, { v: PROTOCOL, ...header }, source);
    } catch (error) {
      return { ok: false, unreachable: true, message: error.message };
    }
  };
  const coordinator = { id: coordinatorIdentity(root).id, token: machine.token };
  // Every reply from a worker names it, so a different machine at the same address is told apart before anything it says counts.
  const stranger = reply => Boolean(reply?.worker) && reply.worker.id !== machine.workerId;
  const strangerAnswer = reply => refused('other-worker', `A different worker answers for ${name} (${reply.worker.id ?? 'with no id'}), not the one paired as ${name}. If it was reinstalled, remove it and pair it again. Nothing was kept.`);
  const workerRefused = reply => (stranger(reply) ? strangerAnswer(reply) : refused(reply.code ?? 'failed', `${name} refused: ${reply.message}`));
  const lost = words => answer('lost', { reason: `${words} Whether the check ran there is unknown, so nothing was kept. hobkin pool check can run it again.` });
  const notSent = () => answer('cancelled', { reason: 'Stopped on this Mac before anything was sent.' });

  if (signal?.aborted) return notSent();
  const hello = await call({ op: 'hello', coordinator: { id: coordinator.id } });
  if (!hello.ok) return answer('unreachable', { reason: `${name} could not be reached: ${hello.message} Nothing was sent.` });
  if (stranger(hello.reply)) return strangerAnswer(hello.reply);
  if (!hello.reply.ok) return workerRefused(hello.reply);
  if (!hello.reply.paired) return refused('unpaired', `${name}'s worker no longer knows this hobkin, since it was reset or unpaired. Remove it and pair it again. Nothing was sent.`);
  if (signal?.aborted) return notSent();

  let bundle;
  try {
    bundle = await makeBundle({ top, revision });
  } catch (error) {
    return answer('failed', { code: 'no-bundle', reason: `${revision} could not be bundled for ${name}: ${error.message} Nothing was sent.` });
  }
  const jobId = newJobId();
  facts.job = jobId;
  let sent;
  try {
    const slots = Number.isSafeInteger(machine.slots) && machine.slots > 0 ? machine.slots : 1;
    sent = await call({ op: 'check', coordinator, slots, job: { id: jobId, project: slug, check, revision }, source: { bytes: bundle.bytes, sha256: bundle.sha256 } },
      bundle.buffer ?? readFileSync(bundle.file));
  } finally {
    bundle.cleanup();
  }

  /** One request about the job, asked again while the machine cannot be heard, until `quiet.since` is older than patience: the reply, or null. */
  const ask = async (op, quiet = { since: Date.now() }) => {
    for (;;) {
      const heard = await call({ op, coordinator, jobId });
      if (heard.ok) return heard.reply;
      if (Date.now() - quiet.since >= patienceMs) return null;
      await sleep(pollMs);
    }
  };

  let receipt = null;
  if (sent.ok) {
    if (stranger(sent.reply)) return strangerAnswer(sent.reply);
    if (!sent.reply.ok) {
      if (sent.reply.code === 'bad-request' && /^Unknown op: check\b/.test(sent.reply.message ?? '')) {
        return refused('old-worker', `${name}'s worker is from before named checks, so nothing ran there. Update it with hobkin pool update ${name}, then ask again.`);
      }
      return workerRefused(sent.reply);
    }
    receipt = sent.reply.receipt ?? null;
  } else {
    // The answer was lost on the way: the same id says whether the worker took the check.
    const found = await ask('status');
    if (!found) return lost(`${name} stopped answering before it said whether it took check ${jobId}.`);
    if (!found.ok && !stranger(found) && found.code === 'unknown-job') {
      return answer('unreachable', { reason: `The check never reached ${name}: ${sent.message} Nothing ran there.` });
    }
    if (stranger(found) || !found.ok) return workerRefused(found);
  }

  /** The stop the user asked for: the worker stops the check and removes its container, and nothing is kept, whatever it answers. */
  const stop = async () => {
    const quiet = { since: Date.now() };
    let reply = await ask('cancel', quiet);
    while (reply?.ok && !stranger(reply) && !ended(reply.job) && Date.now() - quiet.since < patienceMs) {
      await sleep(pollMs);
      reply = await ask('status', quiet);
    }
    if (reply?.ok && !stranger(reply) && ended(reply.job)) {
      return answer('cancelled', { reason: `Stopped on this Mac. ${name} stopped check ${jobId}, and nothing was kept.` });
    }
    return lost(`Stopped on this Mac, but ${name} did not say that check ${jobId} ended.`);
  };

  // Follow it to its end, and never longer than its own limit and the time to set it up.
  const limit = Number.isSafeInteger(receipt?.check?.timeoutMs) ? Math.min(receipt.check.timeoutMs, MOST_CHECK_WALL_MS) : MOST_CHECK_WALL_MS;
  const giveUpAt = Date.now() + limit + END_MARGIN_MS;
  let job;
  for (let quiet = Date.now(); ; await sleep(pollMs, signal)) {
    if (signal?.aborted) return stop();
    if (Date.now() >= giveUpAt) return lost(`${name} still had not ended check ${jobId} well past its limit.`);
    const heard = await call({ op: 'status', coordinator, jobId });
    if (!heard.ok) {
      if (Date.now() - quiet >= patienceMs) return lost(`Contact with ${name} was lost while check ${jobId} ran there.`);
      continue;
    }
    quiet = Date.now();
    if (stranger(heard.reply)) return strangerAnswer(heard.reply);
    if (!heard.reply.ok) return heard.reply.code === 'unknown-job' ? lost(`${name} no longer knows check ${jobId}.`) : workerRefused(heard.reply);
    job = heard.reply.job;
    if (ended(job)) break;
  }

  const read = await ask('result');
  if (!read) return lost(`${name} ended check ${jobId}, then stopped answering before it said how.`);
  if (stranger(read) || !read.ok) return workerRefused(read);
  const result = read.result ?? {};
  const state = read.job?.state ?? job.state;
  const ran = result.check && typeof result.check === 'object' ? result.check : null;

  // What the worker says it ran must be this check, on this commit, on the tree this Mac computes for it.
  if (state === 'cancelled') return answer('cancelled', { reason: `${name} stopped check ${jobId} before it ended. Nothing was kept.` });
  if (ran && (ran.project !== slug || ran.name !== check || ran.commit !== commit)) {
    return answer('mismatch', { reason: `${name} answered for ${ran.name} of ${ran.project} at ${ran.commit}, not for ${check} of ${slug} at ${commit}, so nothing was kept.` });
  }
  if (ran && ran.tree !== tree) {
    return answer('mismatch', { reason: `${name} ran the check on tree ${ran.tree}, but commit ${commit} has tree ${tree} on this Mac, so nothing was kept.` });
  }
  if (ran?.timedOut === true) return answer('timed-out', { reason: `${result.error ?? `The check ran out of its time on ${name}.`} Nothing was kept.` });
  if (state !== 'finished') return answer('failed', { reason: `${name} could not run the check: ${result.error ?? 'it gave no reason.'}` });
  if (!ran) return answer('mismatch', { reason: `${name} ended the check with no answer, so nothing was kept.` });
  if (!wholeExit(ran.exitCode)) return answer('mismatch', { reason: `${name}'s answer has no exit code from 0 to 255, so it is no result. Nothing was kept.` });

  const outcome = ran.exitCode === 0 ? 'passed' : 'failed';
  const durationMs = Number.isSafeInteger(ran.durationMs) && ran.durationMs >= 0 ? ran.durationMs : null;
  const kept = recordEvidence(root, slug, { check: `suite:${check}`, tree, outcome, source: 'pool', head: commit, by: name, ...(durationMs === null ? {} : { durationMs }) }, now());
  return answer('finished', { outcome, exitCode: ran.exitCode, cut: ran.cut === true, output: typeof ran.output === 'string' ? ran.output : '', durationMs, kept });
}
