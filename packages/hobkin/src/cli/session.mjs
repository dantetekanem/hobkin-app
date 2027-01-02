import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { loadPiSdk } from './pi-installation.mjs';
import { readLiveHomeLock } from './home-lock.mjs';
import { taskClassIn } from './autonomy.mjs';
import { loadConfig } from './config.mjs';
import { injectedLessons } from './learning/store.mjs';
import { recordSessionStart } from './session-log.mjs';
import { namedSpecialtyModel, namedTierModel } from './agent-choices/models.mjs';
import { antigravityLevels, assertPiEffort, assertTier, claudeLevels, claudeModels, piLevels, sessionSelection, tierBinding } from './tiers.mjs';

const MAX_TITLE_LENGTH = 20;
// Two or three is a job. More than that is a batch the user should see as a list first, and 26 sessions once started from a guess.
const MOST_SESSIONS_UNASKED = 3;
const SESSION_WINDOW_MS = 30 * 60000;

/** What `sessionName` makes, and so what a request or another command may name. */
export const SESSION_NAME = /^hobkin-[a-z0-9-]{1,20}-[0-9a-f]{4}$/;

const sessionName = title => {
  const words = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, MAX_TITLE_LENGTH).replace(/^-|-$/g, '');
  return `hobkin-${words || 'session'}-${randomBytes(2).toString('hex')}`;
};

export async function readBrief(input) {
  const pieces = [];
  for await (const piece of input) pieces.push(Buffer.from(piece));
  return Buffer.concat(pieces).toString('utf8');
}

// Pi gives each Bash call its own conversation file, even when a helper shares the parent's process.
function fromMain(root, env) {
  const file = env.PI_SESSION_FILE;
  if (!file || env.HOBKIN_OWNED_ROLE || dirname(file) !== join(root, 'sessions')) return false;
  return /^(?:main(?:-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})?|legacy-[\da-f]{64})\.jsonl$/i.test(basename(file));
}

const handoffs = root => join(root, 'runtime', 'handoffs');
const chatBoundary = `A job requested in Chat belongs to the session and its parent, not Work Mode. Never file or trigger executable Work items for it unless the user explicitly chose that route. Keep the original outcome and acceptance check; finish the authorized steps here. If unfinished, record the verified checkpoint, the next concrete step and the actual owner or wake that will continue it. A queue receipt or a plan is not completion unless that was the request.`;
const finishing = (report) => `\n\n## When you finish

${chatBoundary}

End in one of three ways: done with acceptance evidence; waiting on one real user-only decision, named exactly; or unfinished, with the checkpoint and next authorized step for your parent to resume. Do not turn unfinished work into an approval request or start a second owner. Respect explicit stops, scope and rate limits.

Write a short report of what you did to \`${report}\`, naming each branch and item, and make your last reply that report.
`;
// A kept session is a durable Hobkin, which does not end with a turn, so it stops and asks where a job would hand back.
const carryingOn = () => `\n\n## How you carry on

The main Hobkin started you for the user as a durable Hobkin. You do not end when a turn does: you keep this conversation, and only the user ends it.

When you need the user, say exactly what you need, a choice, a fact or a yes, and stop your turn there. The user answers here in your conversation, and you carry on from their answer.

${chatBoundary}
`;
const KEPT = "It starts as a durable Hobkin of its own in Hobkin's list, under the title you gave it. When a turn ends it stays and waits for the user, with no limit. The user talks to it there, and only the user ends it. Its conversation stays there: you hear only what it sends you with hobkin tell.";

// A brief can hold a whole conversation, and only a short line fits in the job's first message. One sent to another machine in
// the compute pool goes without the lessons learned about the user, which stay on this Mac with their memories (085-compute-pool).
function saveBrief(root, name, brief, ending, { lessons: withLessons = true } = {}) {
  const folder = handoffs(root);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `${name}.md`);
  const lessons = withLessons ? injectedLessons(root) : [];
  const learned = lessons.length ? `\n\n## Learned\n\n${lessons.join('\n')}\n` : '';
  writeFileSync(file, `${brief}${learned}${ending}`, { mode: 0o600 });
  return file;
}

/** Every session leaves its brief, so the folder already says how many started lately. */
function sessionsSince(root, time) {
  const folder = handoffs(root);
  if (!existsSync(folder)) return 0;
  const briefs = readdirSync(folder).filter(file => file.endsWith('.md') && !file.endsWith('.report.md'));
  return briefs.filter(file => statSync(join(folder, file)).mtimeMs >= time).length;
}

function assertNotABurst(root, now) {
  const started = sessionsSince(root, now - SESSION_WINDOW_MS);
  if (started < MOST_SESSIONS_UNASKED) return;
  throw Error(`${started} sessions started in the last 30 minutes. When the user's own words in chat asked for the work these sessions do, that ask is their yes: pass --approved and do not ask again. Otherwise show the user the exact list of what the next ones will do, ask with ask_question, and pass --approved only once they say yes to that list.`);
}

export const PIN_HOST_NEEDED = 'This home needs a host with per-job Claude Code support. Activate the updated host before dispatching.';
export const ENGINE_PIN_HOST_NEEDED = 'This home needs a host with Antigravity and durable engine pin support. Activate the updated host before dispatching.';
export const TIER_MODEL_HOST_NEEDED = 'Hobkin must be running to start a job on a model by name. If it is, restart it, or leave --model out to use the tier\'s own.';
export const EFFORT_HOST_NEEDED = 'This home needs a host with per-job effort override support. Activate the updated host before dispatching.';

/** Read-only check of host-owned external harness settings under client/ so Pi effort overrides reject external routes early. */
function externalRouteProblem(root, tierName, keep) {
  const checks = [
    { file: join(root, 'client', 'claude-code.json'), label: 'Claude Code' },
    { file: join(root, 'client', 'antigravity.json'), label: 'Antigravity' },
  ];
  for (const { file, label } of checks) {
    if (!existsSync(file)) continue;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const tierOverride = parsed.tiers && typeof parsed.tiers === 'object' ? parsed.tiers[tierName] : null;
    if (tierOverride && typeof tierOverride === 'object') {
      return `The ${tierName} tier is routed to ${label}; per-job Pi --effort overrides apply only to Pi tiers.`;
    }
    if (!keep && parsed.enabled === true && parsed.kinds?.sessions !== false) {
      return `Sessions are routed to ${label}; per-job Pi --effort overrides apply only to Pi sessions.`;
    }
  }
  return null;
}

/** Offline Pi catalog lookup for supported thinking levels of `provider/id`, or null when the model is not in the static catalog. */
async function piSupportedEfforts(modelReference, providerExtensions) {
  const slash = typeof modelReference === 'string' ? modelReference.indexOf('/') : -1;
  if (slash < 1 || slash === modelReference.length - 1) return null;
  try {
    const [{ getSupportedThinkingLevels }, { ModelRuntime }] = await Promise.all([
      import('@earendil-works/pi-ai'),
      loadPiSdk(),
    ]);
    const runtime = await ModelRuntime.create({ allowModelNetwork: false });
    if (providerExtensions && Object.keys(providerExtensions).length) {
      const { loadProviderExtensions } = await import('./provider-extensions.mjs');
      await loadProviderExtensions(runtime, providerExtensions);
    }
    const target = runtime.getModel(modelReference.slice(0, slash), modelReference.slice(slash + 1));
    return target ? getSupportedThinkingLevels(target) : null;
  } catch {
    return null;
  }
}

async function assertTierEffortSupported(root, tier, effort, keep, supportedEfforts) {
  const effectiveTier = tier ?? 'mid';
  const external = externalRouteProblem(root, effectiveTier, keep);
  if (external) throw Error(external);
  if (!existsSync(join(root, 'config.json'))) return;
  let config;
  try {
    config = loadConfig(root);
  } catch {
    return;
  }
  const { model } = tierBinding(config, effectiveTier);
  if (!model || config.launcher) return;
  const levels = supportedEfforts ? await supportedEfforts(model) : await piSupportedEfforts(model, config.providerExtensions);
  if (Array.isArray(levels) && !levels.includes(effort)) {
    throw Error(`The ${effectiveTier} tier (${model}) does not support effort "${effort}". Supported levels: ${levels.join(', ')}.`);
  }
}

/** The tier's model an agent named. The tier's own one is the plain tier job, so it needs no pin. */
function tierModel(root, tier, name) {
  const home = readLiveHomeLock(join(root, 'runtime'))?.teamsHome;
  if (!home) throw Error(TIER_MODEL_HOST_NEEDED);
  const { engine, model, effort, own, name: short } = namedTierModel({ root, home, tier, name });
  return { name: short, ...(own ? {} : { selection: sessionSelection({ engine, model, effort }) }) };
}

/** The tier is metadata only. Pin even a specialty's first model so a tier change cannot replace it. */
function specialtyModel(root, specialty, name) {
  const home = readLiveHomeLock(join(root, 'runtime'))?.teamsHome;
  if (!home) throw Error('Hobkin must be running with Teams settings to use --specialty.');
  const { engine, model, effort, name: short } = namedSpecialtyModel({ home, specialty, name });
  const tier = specialty === 'lead' ? 'max' : specialty === 'research' ? 'mid' : 'high';
  return { name: short, tier, selection: sessionSelection({ engine, model, effort }) };
}

/** Read-only discovery for the same home the command would dispatch to. */
export function sessionHelp(root) {
  const runtimeDir = join(root, 'runtime');
  const holder = readLiveHomeLock(runtimeDir);
  const effortStatus = holder?.sessionEffortOverrides === true
    ? 'This host supports per-job Pi effort overrides.'
    : holder
      ? EFFORT_HOST_NEEDED
      : 'Per-job Pi effort overrides require an updated host when dispatched.';
  const claudePinStatus = holder && (holder.claudeSessionPins === true || holder.sessionEnginePins === true)
    ? 'This host supports pinned jobs. Claude Code installation and account access are not verified here.'
    : PIN_HOST_NEEDED;
  const enginePinStatus = holder?.sessionEnginePins === true
    ? 'This host supports Antigravity and durable (--keep) engine pins. CLI installation and account access are not verified here.'
    : ENGINE_PIN_HOST_NEEDED;
  return `Usage: hobkin session [--tier fast|mid|high|max] [--model name] [--effort ${piLevels.join('|')}] [--home directory] [--title name] [--cwd directory] [--approved] < brief.md
  hobkin session --specialty <slug> [--model name] [--keep | --wake] [--home directory] [--title name] [--cwd directory] [--approved] < brief.md
  --specialty  in specialists mode, use a local role instead of --tier. See \`hobkin tiers models\` for roles and short names. Uses the role's first model and effort unless you name another of its models. No --engine, --effort or --machine.
  --effort  override only this local Pi job's effort (also with --keep; no --machine); uses the selected tier's Pi model without changing saved tiers, other agents or the current chat; unsupported levels fail without fallback
  --model  one of the tier's or specialty's models by its short name, as \`hobkin tiers models\` lists them with what is left of each subscription; the first when left out (no --machine or --effort)
  --replaces name  the earlier job this one does again because it did not do the work, so the next choice knows
  --wake  give the main chat a turn with the job's report
  --keep  start a durable conversation instead of a one-off job (no --wake); follows tier overrides (Antigravity / Claude Code), the specialty selection or explicit --engine
  --machine name|any [--needs tool,...] [--revision rev]  send a tier job to a paired worker
  --engine claude --model ${claudeModels.join('|')} --effort ${claudeLevels.join('|')} [--keep]
    Pin one local job or durable conversation to Claude Code (all three flags required; no --machine). Host permissions and global tiers stay unchanged.
  --engine antigravity [--model default|slug] [--effort ${antigravityLevels.join('|')}] [--keep]
    Pin one local job or durable conversation to Antigravity CLI (model and effort default to settings; no --machine). Global tiers stay unchanged.
  ${effortStatus}
  ${claudePinStatus}
  ${enginePinStatus}
`;
}

/** The running Hobkin starts the session as a job of its own. The request is renamed into place, so it is never read half written. */
function requestJob(root, request) {
  const folder = join(root, 'runtime', 'session-requests');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // An older host taking over after the capability check ignores .pin, .keep-pin and .effort; it can never run them as default tier jobs.
  const extension = request.selection ? (request.keep ? 'keep-pin' : 'pin') : request.effort ? 'effort' : 'json';
  const file = join(folder, `${request.name}.${extension}`);
  writeFileSync(`${file}.tmp`, JSON.stringify(request), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/**
 * Hands massive work to a full Pi session the user can watch. Nothing waits for it: the running Hobkin takes the request and
 * runs it as one of its background jobs (`session-jobs.mjs`), shown in its agents list. With `keep` it starts instead as a
 * durable Hobkin (`hobkins.mjs`) that waits for the user when a turn ends, and the command's `note` says so. `wake` gives the
 * main agent a turn as soon as the session ends, so it can carry on without checking for the report on a timer. `tier` names
 * the model the work needs (`tiers.mjs`); a session with none is ordinary work. `effort` overrides only this local Pi job's
 * thinking level using the selected tier's model without modifying persistent tiers. `model` is one of the tier's or specialty's
 * models by its short name (`agent-choices/models.mjs`), and `replaces` the earlier job this one does again. `machine` sends it to a machine in the
 * user's compute pool instead (`pool/sessions.mjs`, 085-compute-pool): a paired one by name, or `any`, with the tools
 * it `needs` there and, with `revision`, the checkout's code at that commit. Without it nothing here changes.
 */
export async function startSession({ root, title = 'session', cwd = process.cwd(), brief, keep = false, wake = false, approved = false, tier, specialty, model, replaces, effort, selection, now = Date.now(), env = process.env, machine, needs, revision, supportedEfforts }) {
  if (!brief.trim()) throw Error('A session needs a brief: pipe in what to do, what is known and what finished looks like.');
  if (specialty !== undefined && [tier, effort, selection, machine].some(value => value !== undefined)) {
    throw Error('--specialty takes an optional --model, not --tier, --effort, --engine or --machine.');
  }
  if (tier !== undefined) assertTier(tier);
  if (keep && wake) throw Error('--wake is for work handed off to end with a report, and --keep is for a conversation the user carries on in, so leave one of them out.');
  const pooled = machine !== undefined;
  if (pooled && keep) throw Error('--keep starts a durable Hobkin on this Mac, and --machine sends a session that ends with its report to another machine, so leave one of them out.');
  if (!pooled && (needs?.length || revision)) throw Error('--needs and --revision say what a session sent to another machine needs, so they go with --machine.');
  if (effort !== undefined && selection !== undefined) throw Error('Use either --effort for a local Pi tier job or --engine claude/antigravity.');
  if (selection?.engine === 'pi') throw Error('A job of its own engine is --engine claude or --engine antigravity. A model on Pi is one of its tier\'s: --tier with --model.');
  if (specialty === undefined && model !== undefined && (tier === undefined || effort !== undefined || selection !== undefined || pooled)) throw Error('--model names one of the tier\'s models, so it goes with --tier and without --effort, --engine or --machine.');
  if (replaces !== undefined && !SESSION_NAME.test(replaces)) throw Error('--replaces takes the name of an earlier job, as this command gave it.');
  const chosen = specialty !== undefined ? specialtyModel(root, specialty, model)
    : model === undefined ? undefined : tierModel(root, tier, model);
  if (chosen?.tier) tier = chosen.tier;
  const pin = chosen ? chosen.selection : selection === undefined ? undefined : sessionSelection(selection);
  const effortOverride = effort === undefined ? undefined : assertPiEffort(effort);
  if (pin && pooled) throw Error('A per-job engine is for local jobs or durable conversations only; it cannot go with --machine.');
  if (effortOverride && pooled) throw Error('--effort overrides the tier\'s effort for local Pi jobs only; it cannot go with --machine.');
  const runtimeDir = join(root, 'runtime');
  const holder = pin || effortOverride ? readLiveHomeLock(runtimeDir) : null;
  if (pin) {
    const needsEnginePins = pin.engine !== 'claude' || keep;
    if (needsEnginePins && holder?.sessionEnginePins !== true) throw Error(ENGINE_PIN_HOST_NEEDED);
    if (!needsEnginePins && !(holder && (holder.claudeSessionPins === true || holder.sessionEnginePins === true))) throw Error(PIN_HOST_NEEDED);
  }
  if (effortOverride && holder && holder.sessionEffortOverrides !== true) throw Error(EFFORT_HOST_NEEDED);
  if (effortOverride) await assertTierEffortSupported(root, tier, effortOverride, keep, supportedEfforts);
  if (!approved) assertNotABurst(root, now);
  const taskClass = taskClassIn(brief);
  const name = sessionName(title);
  // A kept one writes none, but a start that fails leaves why here.
  const report = join(handoffs(root), `${name}.report.md`);
  const folder = resolve(cwd);
  const pool = pooled ? await import('./pool/sessions.mjs') : null;
  const checked = pooled ? await pool.checkPoolSession({ cwd: folder, machine, needs, revision, brief }) : null;
  const file = saveBrief(root, name, brief, keep ? carryingOn() : pooled ? pool.poolFinishing() : finishing(report), { lessons: !pooled });
  recordSessionStart(root, { name, title, report, brief: file, cwd: folder, tier, wake, taskClass, selection: pin, ...(effortOverride ? { requestedEffort: effortOverride } : {}) }, now);
  if (pooled) return pool.startPoolSession({ root, name, title, report, brief: file, cwd: folder, tier, machine, needs, checked, now });
  requestJob(root, {
    name, title, cwd: folder, wake, ...(pin ? { selection: pin } : {}),
    ...(effortOverride ? { effort: effortOverride } : {}),
    ...(!keep && fromMain(root, env) ? { fromSidebar: true } : {}),
    ...(keep ? { keep } : {}), ...(tier ? { tier } : {}), ...(replaces ? { replaces } : {}),
  });
  const watch = "Hobkin's agents list, where it shows within a second while Hobkin runs";
  const requested = { ...(specialty ? { specialty } : {}), ...(chosen ? { model: chosen.name } : {}), ...(effortOverride ? { requestedEffort: effortOverride } : {}) };
  return keep ? { name, watch, note: KEPT, ...requested } : { name, report, watch, ...requested };
}
