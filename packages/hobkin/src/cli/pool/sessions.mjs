import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadConfig } from '../config.mjs';
import { recordSessionEnd } from '../session-log.mjs';
import { tierBinding } from '../tiers.mjs';
import { MACHINE_NAME, MOST_BRIEF_BYTES, TOOL } from './protocol.mjs';

/**
 * Ordinary delegation to the compute pool (085-compute-pool): a session handed to another machine the user paired.
 * It starts as `hobkin session` starts any session, with its brief and its start in the session log, and its end lands
 * where a local session's does, so the conversation that asked hears of it the same way. Only the job differs: it is a
 * pool job the coordinator places and sends, never a session request, so a hobkin that predates the pool can never pick
 * it up and run it here instead.
 */

/** What a worker's agent is told about its end. It cannot reach this Mac's files, so its last reply is its report. */
export const poolFinishing = () => `\n\n## When you finish

You run on a machine in the user's compute pool, not on their Mac. Your last reply is your report: hobkin carries it back to the conversation that asked, so start it with the point. If you changed files, leave the changes uncommitted in your workspace. They return to the user as a patch, and nothing applies or publishes it for them.
`;

/** The model and effort the session's tier names on this Mac, which the worker uses unless its own setting says otherwise. */
function binding(root, tier) {
  try {
    const { model, effort } = tierBinding(loadConfig(root), tier);
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  } catch {
    // A home with no readable configuration sends no model, and the worker runs its own default.
    return {};
  }
}

/** Where `--machine` sends a session: a paired machine by name, or `any` for the first eligible one. */
export const pinOf = machine => (machine === 'any' ? null : machine);

/**
 * What a pool session's start needs settled before anything about it is recorded: a machine name, the tools, a brief
 * short enough to reach the agent there, and the revision resolved to its commit, so what is sent never moves with the
 * checkout. Throws with the words to show.
 */
export async function checkPoolSession({ cwd, machine, needs = [], revision, brief = '' }) {
  if (machine !== 'any' && !MACHINE_NAME.test(machine ?? '')) throw Error('--machine takes the name of a paired machine, or any.');
  const bytes = Buffer.byteLength(`${brief}${poolFinishing()}`);
  if (bytes > MOST_BRIEF_BYTES) {
    throw Error(`A brief sent to another machine reaches its agent as one command-line argument, so it must stay under ${MOST_BRIEF_BYTES / 1024} KB, and this one is ${Math.ceil(bytes / 1024)} KB. Commit the long part to the project and send that revision, or shorten it.`);
  }
  const wrong = needs.find(tool => !TOOL.test(tool));
  if (wrong !== undefined) throw Error(`--needs takes tool names such as git or cargo, separated by commas; ${JSON.stringify(wrong)} is not one.`);
  const { projectOf, resolveRevision, uncommittedIn } = await import('./source.mjs');
  const project = projectOf(cwd);
  if (!revision) return { revision: null, stays: [] };
  if (!project.git) throw Error(`--revision needs a git checkout, and ${cwd} is not in one.`);
  return { revision: resolveRevision(project.top, revision), stays: uncommittedIn(project.top) };
}

/**
 * Creates the pool job for a session whose start was just recorded, from what `checkPoolSession` settled. Nothing
 * leaves this Mac here: the coordinator sends it on its tick. A job refused at once, as for a machine that is not
 * paired, ends the session now with the refusal as its report.
 */
export async function startPoolSession({ root, name, title, report, brief, cwd, tier, machine, needs = [], checked, now = Date.now() }) {
  const { submitJob } = await import('./coordinator.mjs');
  const { revision: sha, stays } = checked;
  const { job } = submitJob(root, {
    title, briefFile: brief, pin: pinOf(machine), tools: needs, cwd, revision: sha, tier, ...binding(root, tier),
    caller: { kind: 'session', name, report, brief },
  }, { now, onEnd: refused => endPoolSession(root, refused, now) });
  return {
    name, report, job: job.id, state: job.state,
    machine: machine === 'any' ? 'any available machine' : machine,
    ...(job.reason ? { reason: job.reason } : {}),
    ...(sha ? { revision: sha } : {}),
    ...(stays.length ? { stays: `${stays.length} uncommitted ${stays.length === 1 ? 'file stays' : 'files stay'} on this Mac: the machine gets ${sha.slice(0, 12)} only.` } : {}),
    watch: 'hobkin pool job <id>, and its report comes back to this conversation when it ends',
  };
}

const OUTCOME = { finished: 'completed', failed: 'failed', cancelled: 'interrupted', interrupted: 'interrupted', refused: 'failed' };

/** The report a pool session leaves: the agent's own report first, since Chat shows its first lines, then where it ran. */
export function poolReport(job) {
  const where = job.machine ? ` on ${job.machine}` : '';
  const lines = [];
  if (job.state === 'refused') lines.push(`Not sent: ${job.reason ?? 'the compute pool refused this job.'} Nothing left this Mac.`);
  // A job with no cancel was taken back from a machine's line before it started (086-work-while-asleep), and says why.
  else if (job.state === 'cancelled' && !job.cancel && job.reason) lines.push(job.reason);
  else if (job.state === 'cancelled') lines.push(`Stopped${where} at the user's request${job.cancel?.state === 'confirmed' ? ', and the machine confirmed the stop' : ''}.`);
  else if (job.state === 'interrupted') lines.push(`The machine${where ? ` (${job.machine})` : ''} stopped before this job ended. It was not run again.`);
  const text = job.result?.text?.trim();
  if (text) lines.push(text);
  if (job.state === 'failed') lines.push(`It failed${where}: ${job.result?.error?.trim() || job.reason || 'the worker gave no reason.'}`);
  const facts = [`Pool job ${job.id}${where}, ${job.state}${job.executions ? `, ${job.executions === 1 ? 'one execution' : `${job.executions} executions`}` : ''}.`];
  if (job.revision) facts.push(`Input revision ${job.revision}.`);
  if (job.patch?.file) {
    const files = job.patch.files?.length ?? 0;
    facts.push(`Patch against ${job.patch.base ?? job.revision}: ${job.patch.file} (${files} ${files === 1 ? 'file' : 'files'}). Nothing applied it.`);
  }
  return `${lines.join('\n\n') || 'The job ended without a report.'}\n\n---\n${facts.join(' ')}\n`;
}

/**
 * Ends the session a pool job ran for, once the job has ended: its report, unless one is already there, and its end in
 * the session log, which is what Chat and the main agent read. Calling it again for the same job adds an end that changes
 * nothing anyone was told.
 */
export function endPoolSession(root, job, now = Date.now()) {
  const caller = job?.caller;
  if (caller?.kind !== 'session' || typeof caller.report !== 'string') return;
  if (!existsSync(caller.report)) {
    mkdirSync(dirname(caller.report), { recursive: true, mode: 0o700 });
    writeFileSync(caller.report, poolReport(job), { mode: 0o600 });
  }
  recordSessionEnd({ name: caller.name, report: caller.report, outcome: OUTCOME[job.state] ?? 'failed' }, now);
}
