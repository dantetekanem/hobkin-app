import { staleChat } from './chat-send-native.mjs';
import { ConferenceBridge } from './conference-bridge.mjs';
import { RestrictedSessions, enforceHold, releaseHold, withIntegrationReturn } from './restricted-sessions.mjs';
import { waitingPlacement } from './chat-waiting-placement.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { experimentCheckout, experimentRequest } from './experiment-handoff.mjs';
import { autoresearchMissing as checkAutoresearch } from './pi-extensions.mjs';
import { presidentialBrief } from './presidential-brief.mjs';
import { canvasSkill, closeCanvas } from './canvas.mjs';
import { loadConfig, nativeBrowserEnabled } from './config.mjs';
import { applyBrowserPrompt } from './browser-prompt.mjs';
import { bindingChange, closeKept, keptCommands } from './harnesses.mjs';
import { piSelection } from './astra-persistent-extension.mjs';
import { turnRunId, turnSchedule } from './hobkin-ids.mjs';
import { armQuota, claimQuota, pruneAgentQuota, QUOTA_NOTICE, QUOTA_PROMPT, sameQuotaContext } from './quota-resume.mjs';
import { answerTell, takeTellRequests, TELL_MAX, TOO_LONG, TURN_HOME, TURN_TOKEN, turnToken } from './hobkin-tell.mjs';
import { controlWait, MAX_MESSAGE_BYTES } from './runtime.mjs';
import { durableLifecycleAgent, sameLifecycleAgent, staleLifecycle, bindingMatches, futureOnlyBinding } from './agent-lifecycle-runtime.mjs';
import { admitChatTurn, chatGrant, chatJob, chatResult, checkChatGrant, checkChatStop, checkEmptyChatSource, checkProjectCheckout, checkRemoteWords, checkWorkspaceDispatch, stopChat, workspaceGrantOf } from './pool/chat.mjs';
import { checkLaunchPlacement } from './pool/launch-placement.mjs';
import { dispatchMac } from './native-mac/dispatch.mjs';
import { fingerprint } from './pool/profile-wire.mjs';
import { messagesBrief } from './wake.mjs';
import { imagesProblem } from './paste-image.mjs';
import { durableImages, sessionName } from './hobkin-images.mjs';
import { copyJson, readVersioned } from './file-version.mjs';
import { efforts, validateBinding } from './schedules.mjs';
import { tierBinding, tierNames } from './tiers.mjs';
import { turnFrom } from './turn-metrics.mjs';
import { directionsSection, readDirections } from './directions.mjs';
import { MAIN_INDEX_BYTES, memorySnapshot } from './memories.mjs';
import { formatMemoryTreeSummary } from './memory-tree.mjs';
import { memoryHandler } from './memory-tools.mjs';
import { answerMemoryRequest, MEMORY_REQUESTS, TURN_MEMORY_SCOPE } from './memory-command.mjs';
import { answerRequest, takeRequests } from './hobkin-tell.mjs';
import { reviewActionGuidance } from './review-command.mjs';
import { contextField, lastContext, savedContext, sessionFileBytes } from './context-meter.mjs';
import { claudeSessionFile, copyPiSession, defaultClaudeProjectsDir, piSession, recordSwarmAgent } from './swarm-restore.mjs';

/**
 * Durable Hobkins: the Hobkins the user starts with Command+N in the window and talks to directly. Each is one record in
 * the runtime's durable store, beside its runs, and one Pi conversation file under `hobkins/`. A turn is one background
 * run on that file. On Pi, the process a turn ended well in stays up for the next turn while everything it was started
 * with stays the same (`runHarness` in `harnesses.mjs`), and it closes when the Hobkin ends, when Hobkin closes, or after
 * ten idle minutes. Any other turn starts a process that reopens the file, so a restart loses nothing but the turn in
 * flight. Only the user ends one. See the client's `_specs/034-durable-hobkins`.
 */

export const MOST_HOBKINS = 48;
export const MESSAGE_MAX = 32768;
export const TITLE_MAX = 120;
const MADE_TITLE_MAX = 60;
const SAID_MAX = 600;
// A turn that has just started is not admitted yet, so its run cannot take a message for a moment. This long is waited for it.
const SAY_TRIES = 40;
const SAY_RETRY_MS = 50;
const STILL_FINISHING = 'This turn stopped taking messages but has not finished. Nothing was sent. Wait for it to finish before sending.';
const CUT_OFF = 'It was cut off when Hobkin restarted. Send it a message to carry on.';
// What a Hobkin is called before anything names it.
const UNNAMED = 'New Hobkin';
// Claude Code's model aliases and thinking levels, as the client offers them. `default` is Claude Code's own.
const CLAUDE_MODELS = ['default', 'opus', 'sonnet', 'haiku', 'fable'];
const CLAUDE_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
// Antigravity CLI's model slug pattern and thinking levels (`092-antigravity-cli`). `default` is the account's own.
const ANTIGRAVITY_MODEL_PATTERN = /^(?:default|[a-z0-9][a-z0-9._-]{0,127})$/;
const ANTIGRAVITY_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
const STOPPED = 'It was stopped before it finished.';
const HANDOFF_ANTIGRAVITY_REASON = 'google-ai-ultra-allowance';
const HANDOFF_ASKED = 'Continue on Antigravity';
const HANDOFF_CONTEXT_MAX = 14000;
const HANDOFF_TURN_FIELD_MAX = 3000;

// Limit a rapid loop even if the agents vary their wording or wake in different turns.
// The reverse direction, other recipients and other senders all have their own window.
const ROUTE_WINDOW_MS = 10 * 60_000;
const ROUTE_BURST = 12;
// At most this many wait from one sender for one recipient.
const MOST_WAITING = 3;
const MAIN_TITLE = 'the main Hobkin';
const NOT_A_TURN = "Nothing was sent: that is not a turn Hobkin is running now. hobkin tell works only from a durable Hobkin's own turn, while it runs.";
const NO_SUCH = 'Nothing was sent: there is no Hobkin with that id.';
const NO_PHONE = 'Nothing was sent: no iPhone takes messages from this Mac now. Say it in your answer.';

const copy = value => JSON.parse(JSON.stringify(value ?? null));
const promptCache = new Map();
const prompt = name => {
  const file = fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));
  return readVersioned(promptCache, file, () => readFileSync(file, 'utf8'), 32);
};
const controls = /[\x00-\x1f\x7f]+/g;
const oneLine = text => text.replace(controls, ' ').replace(/\s+/g, ' ').trim();
const clip = text => String(text ?? '').trim().slice(0, SAID_MAX);

function clipEnd(text, max) {
  const value = String(text ?? '').trim();
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function antigravityEffortFromPi(effort) {
  if (effort === 'minimal') return 'low';
  if (effort === 'off') return 'default';
  return ANTIGRAVITY_EFFORTS.includes(effort) ? effort : 'default';
}

function antigravityModelFromPi(model) {
  if (typeof model !== 'string') return 'default';
  const slug = model.startsWith('google-ai-ultra/') ? model.slice('google-ai-ultra/'.length) : '';
  return slug && ANTIGRAVITY_MODEL_PATTERN.test(slug) ? slug : 'default';
}

/**
 * Whether `run` is the latest waiting failed Pi turn that hit Google AI Ultra's third-party app allowance
 * and can hand this local durable conversation off to Antigravity CLI.
 */
function antigravityHandoffOffer(record, run) {
  if (!record || !run) return null;
  if (record.state !== 'waiting' || record.run) return null;
  if (record.engine?.kind !== 'pi' && record.engine?.kind !== 'tier') return null;
  if (record.mode === 'autoresearch' || record.compute || record.workspaceGrant) return null;
  if (run.hobkin?.id !== record.id || run.hobkin?.turn !== record.turns) return null;
  if (run.harness !== 'pi' || turnStatus(run.status) !== 'failed') return null;
  if (run.result?.handoff?.target !== 'antigravity' || run.result?.handoff?.reason !== HANDOFF_ANTIGRAVITY_REASON) return null;
  return {
    reason: HANDOFF_ANTIGRAVITY_REASON,
    model: antigravityModelFromPi(run.model),
    effort: antigravityEffortFromPi(run.effort),
  };
}

function senderLabel(from) {
  if (!from || from.kind === 'user') return 'User';
  if (from.kind === 'main') return 'Main Hobkin';
  if (from.kind === 'dream') return 'Dreaming';
  if (from.kind === 'conference') return 'Conference Room';
  if (from.kind === 'schedule') return 'Schedule';
  return from.title ? `Hobkin (${from.title})` : 'Another Hobkin';
}

function handoffSourcePrompt(source) {
  const base = source.hobkin.from && source.hobkin.from.kind !== 'user' && source.hobkin.from.kind !== 'schedule' && source.hobkin.from.kind !== 'dream'
    ? messageBlock(source.hobkin.from, source.hobkin.asked)
    : source.hobkin.asked;
  const notes = (source.notes ?? [])
    .map(entry => String(entry?.text ?? '').trim())
    .filter(Boolean);
  if (!notes.length) return base;
  return `${base}\n\nAdditional notes sent during that turn:\n${notes.map(entry => `- ${entry}`).join('\n')}`;
}

function buildAntigravityHandoffPrompt(record, priorRuns, source) {
  const currentRequest = handoffSourcePrompt(source);
  const partialReply = String(source.result?.text ?? '').trim();
  if (!priorRuns.length && !partialReply) {
    if (!currentRequest.trimStart().startsWith('/')) return currentRequest;
    return [
      'This conversation was handed off from Pi to Antigravity because Pi reached Google AI Ultra’s monthly third-party app allowance.',
      'Continue from the request below:',
      '',
      currentRequest,
    ].join('\n');
  }
  const blocks = [];
  let used = 0;
  for (let index = priorRuns.length - 1; index >= 0; index--) {
    const prior = priorRuns[index];
    const lines = [`Turn ${prior.hobkin.turn} (${senderLabel(prior.hobkin.from)}):`, clipEnd(prior.hobkin.asked, HANDOFF_TURN_FIELD_MAX)];
    if (prior.notes?.length) {
      const added = prior.notes.map(entry => String(entry?.text ?? '').trim()).filter(Boolean);
      if (added.length) lines.push(`Notes: ${clipEnd(added.join(' | '), 1000)}`);
    }
    const status = turnStatus(prior.status);
    const reply = String(prior.result?.text ?? '').trim();
    if (reply) lines.push(`Assistant: ${clipEnd(reply, HANDOFF_TURN_FIELD_MAX)}`);
    else if (status === 'failed') lines.push(`Assistant: (turn failed: ${clipEnd(prior.result?.error ?? prior.error ?? 'unknown error', 400)})`);
    else if (status === 'interrupted') lines.push('Assistant: (turn was interrupted)');
    const block = lines.join('\n');
    if (blocks.length > 0 && used + block.length > HANDOFF_CONTEXT_MAX) break;
    blocks.push(block);
    used += block.length;
  }
  blocks.reverse();
  const parts = [
    'This conversation was handed off from Pi to Antigravity because Pi reached Google AI Ultra’s monthly third-party app allowance.',
    'You are continuing the same durable Hobkin conversation in this workspace.',
  ];
  if (record.sessionFile) {
    parts.push(`The earlier Pi session log is at ${record.sessionFile} if you need full tool outputs from prior turns.`);
  }
  if (blocks.length) {
    parts.push('', 'Earlier conversation summary:', '', blocks.join('\n\n'));
  }
  if (partialReply) {
    parts.push('', 'Partial output before Pi hit the allowance limit:', clipEnd(partialReply, HANDOFF_TURN_FIELD_MAX));
  }
  parts.push('', `Continue and complete Turn ${source.hobkin.turn} (${senderLabel(source.hobkin.from)}):`, '', currentRequest);
  const prompt = parts.join('\n');
  return prompt.length <= MESSAGE_MAX ? prompt : `${prompt.slice(0, MESSAGE_MAX - 1)}…`;
}

export { turnRunId };

/**
 * What a durable Hobkin is told each turn: its own directions with the rules for Hobkin's memories, the canvas skill,
 * and its id for the canvas commands, Home's widgets (078-home-widgets), the user's iPhone while one takes messages
 * (104-phone-notifications), then the user's directions with the line that names them, and the index of Hobkin's
 * memories when there are any (057-shared-memory).
 */
export function durableDirections(id, { directions = '', memories = '', nativeBrowser = false, phone = false } = {}) {
  const own = `${applyBrowserPrompt(prompt('durable'), 'durable', nativeBrowser).trim()}\n\n${prompt('memories').trim()}\n\n${canvasSkill().trim()}\n\nYour id is ${id}. Pass \`--hobkin ${id}\` to every \`hobkin canvas\` command, so it uses your own canvas.\n\n${prompt('widgets').trim()}\n\n${prompt('pet').trim()}\n\n${phone ? `${prompt('phone').trim()}\n\n` : ''}${presidentialBrief()}\n`;
  return [own, ...[directions && directionsSection(directions.trim()), memories].filter(Boolean).map(part => `\n${part}\n`)].join('');
}

/** The user's directions as every other agent reads them, or none when they cannot be read: that costs the part, never the turn. */
function usersDirections(root) {
  try {
    return readDirections(root);
  } catch {
    return '';
  }
}

const MOST_NOTED_MEMORIES = 20;
const escapedSince = text => String(text).replaceAll('</', '<\\/');
const notedSince = lines => [
  ...lines.slice(0, MOST_NOTED_MEMORIES).map(item => `- ${escapedSince(item)}`),
  ...(lines.length > MOST_NOTED_MEMORIES ? [`- and ${lines.length - MOST_NOTED_MEMORIES} more`] : []),
];

function durableSinceNote({ remembered = [], forgotten = [], directions = null, phone = null, nativeBrowser = null }) {
  const parts = [
    ...(remembered.length ? ['Memories added or changed since:', ...notedSince(remembered)] : []),
    ...(forgotten.length ? ['Memories gone from your index:', ...notedSince(forgotten)] : []),
    ...(directions === null ? [] : directions.trim()
      ? ["The user's standing directions changed since your instructions were written. Follow them as they now read:", escapedSince(directions.trim())]
      : ["The user's standing directions changed since your instructions were written, and they are now empty."]),
    ...(phone === null ? [] : phone
      ? ["The user's iPhone can now receive notifications from this Mac:", escapedSince(prompt('phone').trim())]
      : ["The user's iPhone is no longer reachable for notifications from this Mac. Put anything urgent in your answer instead."]),
    ...(nativeBrowser === null ? [] : nativeBrowser
      ? ["Hobkin's native Canvas browser is now turned on (`browser_run` / `hobkin browser`)."]
      : ["Hobkin's native Canvas browser is now turned off; do not use `browser_run` or `hobkin browser`."]),
  ];
  return parts.length ? `<hobkin-since>\n${parts.join('\n')}\n</hobkin-since>\n\n` : null;
}

function normalizePromptFrozen(saved) {
  if (!saved || typeof saved !== 'object') return null;
  if (typeof saved.directions !== 'string' || typeof saved.nativeBrowser !== 'boolean' || typeof saved.phone !== 'boolean') return null;
  const index = typeof saved.memories?.index === 'string' ? saved.memories.index : '';
  const entries = Array.isArray(saved.memories?.entries)
    ? saved.memories.entries
      .filter(entry => entry && typeof entry.name === 'string' && typeof entry.version === 'string')
      .map(({ name, version }) => ({ name, version }))
    : [];
  return {
    directions: saved.directions,
    memories: { index, entries },
    nativeBrowser: saved.nativeBrowser,
    phone: saved.phone,
  };
}

// What a durable Hobkin's memory tools say when no turn of it runs.
const NOT_A_MEMORY_TURN = "Nothing was done: that is not a turn Hobkin is running now. hobkin memory reads private memories and saves only from a durable Hobkin's own turn, while it runs.";

function message(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > MESSAGE_MAX || Buffer.byteLength(text) > MAX_MESSAGE_BYTES) {
    throw Error(`Write a message of at most ${MESSAGE_MAX} characters.`);
  }
  return text;
}

/** Words one Hobkin sends another: a note, not a document, so a wake holds several. */
function note(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > TELL_MAX) throw Error(TOO_LONG);
  return text;
}

/** Who sent a message, as the one who reads it answers it: `main`, or a durable Hobkin's id. */
const senderId = from => (from.kind === 'main' ? 'main' : from.id);
const senderTitle = from => (from.kind === 'main' ? MAIN_TITLE : from.title);

/**
 * Run inside the mail write. `count` on existing records and queued mail is an opaque origin id,
 * not a balance. Keep only fingerprints, so duplicate protection outlives delivery and restart
 * without retaining a second copy of the words. Sweep idle routes at most once per window.
 */
function guardRoute(state, route, origin, words, waiting, now) {
  state.hobkinTraffic ??= { routes: {}, sweepAt: now + ROUTE_WINDOW_MS };
  const traffic = state.hobkinTraffic;
  const cutoff = now - ROUTE_WINDOW_MS;
  if (now >= traffic.sweepAt) {
    for (const [key, entries] of Object.entries(traffic.routes)) {
      if (entries.every(entry => entry.at <= cutoff)) delete traffic.routes[key];
    }
    traffic.sweepAt = now + ROUTE_WINDOW_MS;
  }
  const recent = (traffic.routes[route] ?? []).filter(entry => entry.at > cutoff);
  const trimmed = words.trim();
  const digest = fingerprint([origin, trimmed]);
  if (recent.some(entry => entry.digest === digest)
    || waiting.some(mail => (!origin || mail.count === origin) && mail.text.trim() === trimmed)) {
    return 'Nothing was sent: duplicate message to this recipient. Do not resend it.';
  }
  if (recent.length >= ROUTE_BURST) {
    return 'Nothing was sent: possible message loop with this recipient. Stop this exchange and tell the user instead.';
  }
  traffic.routes[route] = [...recent, { at: now, digest }];
  // Retire pre-upgrade balances without touching the conversations or mail that name those origins.
  delete state.hobkinCounts;
}

/** What a turn that a message started is asked: the words, with who sent them. */
let returnInstructions;
function conferenceBlock(from, text) {
  returnInstructions ??= readFileSync(new URL('./prompts/conference-return.md', import.meta.url), 'utf8');
  const data = JSON.stringify({ room: from.id, decision: from.decision, volunteered: text }).replaceAll('<', '\\u003c');
  return returnInstructions + '<conference-return>\n' + data + '\n</conference-return>';
}

const messageBlock = (from, text) => from.kind === 'conference' ? conferenceBlock(from, text) : `<hobkin-message>\n${JSON.stringify({ from: senderId(from), title: senderTitle(from), text }).replaceAll('</', '<\\/')}\n</hobkin-message>`;

function folder(cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
    throw Error('The folder must be a full path to a folder that exists.');
  }
  return cwd;
}

/** What it runs on, checked once at the start, as a binding is checked anywhere else. */
function engineOf(engine, { mode, origin } = {}) {
  if (engine?.kind === 'tier') {
    if (!tierNames.includes(engine.tier)) throw Error(`A tier is one of ${tierNames.join(', ')}.`);
    if (engine.effort !== undefined && !efforts.pi.includes(engine.effort)) {
      throw Error(`A thinking level is one of ${efforts.pi.join(', ')}.`);
    }
    return { kind: 'tier', tier: engine.tier, ...(engine.effort === undefined ? {} : { effort: engine.effort }) };
  }
  if (engine?.kind === 'claude') {
    // Its own model and thinking, when the user chose them. The host passes them to Claude Code; with none it uses its settings.
    const { model, effort } = engine;
    if (model !== undefined && !CLAUDE_MODELS.includes(model)) throw Error(`A Claude Code model is one of ${CLAUDE_MODELS.join(', ')}.`);
    if (effort !== undefined && !CLAUDE_EFFORTS.includes(effort)) throw Error(`A Claude Code thinking level is one of ${CLAUDE_EFFORTS.join(', ')}.`);
    return { kind: 'claude', ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
  }
  if (engine?.kind === 'antigravity') {
    // Its own model slug and thinking, when the user chose them. The host passes them to `agy acp`; with none it uses its settings.
    const { model, effort } = engine;
    if (model !== undefined && (typeof model !== 'string' || !ANTIGRAVITY_MODEL_PATTERN.test(model))) {
      throw Error('An Antigravity model is "default" or a lowercase model slug.');
    }
    if (effort !== undefined && !ANTIGRAVITY_EFFORTS.includes(effort)) {
      throw Error(`An Antigravity thinking level is one of ${ANTIGRAVITY_EFFORTS.join(', ')}.`);
    }
    return { kind: 'antigravity', ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
  }
  if (engine?.kind === 'pi') {
    const { model, effort } = engine;
    if (typeof model !== 'string' || !/^[^/\s-][^/\s]*\/\S+$/.test(model) || model.length > 200) throw Error('A Pi model is named as provider/model.');
    if (effort === 'persistent' && (mode || origin)) throw Error('Persistent requires a local Astra chat.');
    const selection = piSelection({ model, effort, purpose: 'durable' });
    if (!efforts.pi.includes(selection.effort)) throw Error(`A thinking level is one of ${efforts.pi.join(', ')}.`);
    try {
      validateBinding({ harness: 'pi', ...selection });
    } catch {
      throw Error('That Pi model cannot run.');
    }
    return { kind: 'pi', model, effort };
  }
  throw Error('Choose what it runs on: a tier, Claude Code, Antigravity CLI or a Pi model.');
}

/**
 * What a Hobkin does beyond talking, chosen once when it starts. `autoresearch` runs pi-autoresearch's loop in its folder
 * (080-autoresearch): a Pi extension, so it never runs on Claude Code. None is a Hobkin the user talks to.
 */
function modeOf(mode, engine) {
  if (mode === undefined) return undefined;
  if (mode !== 'autoresearch') throw Error('Autoresearch is the only mode a Hobkin starts in.');
  if (engine.kind === 'claude' || engine.kind === 'antigravity') throw Error('Autoresearch runs on Pi: choose a tier or a Pi model.');
  return mode;
}

/** What a Hobkin is named after when no name is given: its first message, or for an Autoresearch Hobkin the goal after `/autoresearch`. */
function namingWords(asked, mode) {
  if (!asked || mode !== 'autoresearch') return asked;
  const goal = asked.replace(/^\/autoresearch(?=\s|$)/, '').trim();
  return goal || asked;
}

function isHome(cwd, home) {
  if (cwd === home) return true;
  try { return realpathSync(cwd) === realpathSync(home); } catch { return false; }
}

const homeBinding = (record, binding) => fingerprint({ engine: engineOf(record.engine), mode: record.mode, cwd: record.cwd, binding });
const goalInHome = asked => `Autoresearch goal (no project selected):\n${namingWords(asked.trimStart(), 'autoresearch')}`;

function named(title) {
  if (typeof title !== 'string') throw Error('The name must be text.');
  const name = oneLine(title);
  if (name.length > TITLE_MAX) throw Error(`A name is at most ${TITLE_MAX} characters.`);
  return name;
}

/** A name left out is the first line of the first message, cut at a word when it is long. */
function madeTitle(text) {
  const line = oneLine(text.trim().split('\n', 1)[0]);
  if (line.length <= MADE_TITLE_MAX) return line;
  const cut = line.slice(0, MADE_TITLE_MAX);
  const space = cut.lastIndexOf(' ');
  return (space >= MADE_TITLE_MAX / 2 ? cut.slice(0, space) : cut).trim();
}

/**
 * Hobkin's end states as a turn reads them. A job that `incomplete` never gave its answer, so it failed; `no_change` is a
 * job that finished.
 */
const turnStatus = status => {
  if (status === 'running' || status === 'interrupted') return status;
  return status === 'completed' || status === 'no_change' ? 'completed' : 'failed';
};

/** A run stopped by nobody was stopped by Hobkin stopping or crashing. */
const wasStopped = run => run.userStop || (run.poolChatJob && run.status === 'interrupted');
const cutOff = run => !run || (run.status === 'interrupted' && !wasStopped(run));

function lastOf(run, at) {
  if (!run) return { status: 'failed', said: 'Its turn could not start.', at };
  const status = turnStatus(run.status);
  if (status === 'completed') return { status, said: clip(run.result?.text) || 'It finished without saying anything.', at };
  if (status === 'failed') return { status, said: clip(run.result?.error ?? run.error) || clip(run.result?.text) || 'It failed without saying why.', at };
  return { status, said: wasStopped(run) ? STOPPED : 'It was cut off before it finished. Send it a message to carry on.', at };
}

function turnOf(run) {
  const status = turnStatus(run.status);
  const failure = status === 'failed' ? String(run.result?.error ?? run.error ?? '') || 'It failed without saying why.' : null;
  const hasEffortEvidence = run.effortOverride !== undefined
    || run.result?.requestedEffort !== undefined
    || run.result?.effectiveEffort !== undefined
    || (run.effectiveEffort !== undefined && run.effectiveEffort !== null);
  const requestedEffort = hasEffortEvidence ? (run.requestedEffort ?? run.result?.requestedEffort) : undefined;
  const effectiveEffort = hasEffortEvidence ? (run.result?.effectiveEffort !== undefined ? run.result.effectiveEffort : run.effectiveEffort) : undefined;
  return {
    n: run.hobkin.turn,
    run: run.id,
    asked: run.hobkin.asked,
    // A return is a real turn but not a user request. Its decision belongs to the model context, not the timeline.
    from: run.hobkin.from?.kind === 'conference'
      ? { kind: 'conference', id: run.hobkin.from.id, title: run.hobkin.from.title || 'Conference Room' }
      : run.hobkin.from ?? { kind: 'user' },
    askedAt: run.startedAt,
    status,
    reply: status !== 'running' && run.result?.text?.trim() ? run.result.text : null,
    error: status === 'interrupted' ? (wasStopped(run) ? STOPPED : 'It was cut off before it finished.') : failure,
    endedAt: run.finishedAt ?? null,
    ...(requestedEffort !== undefined ? { requestedEffort } : {}),
    ...(effectiveEffort !== undefined ? { effectiveEffort } : {}),
    // What the user added to it while it worked, as its run keeps it (`HobkinRunner.keepNotes`).
    ...(run.notes?.length ? { notes: run.notes } : {}),
    ...(run.incoming?.length ? { incoming: run.incoming } : {}),
    ...(Array.isArray(run.result?.earlierReplies) && run.result.earlierReplies.length ? { earlierReplies: run.result.earlierReplies } : {}),
  };
}

const targetOf = ({ name, workerId, pairedAt, pairingId }) => ({ name, workerId, pairedAt, pairingId });
function checkDisplayedWorker(compute, expected) {
  const actual = compute?.machine ?? compute?.subagentMachine;
  if (!expected && !actual) return;
  if (!expected) throw Error('Only the user window can send a turn with an external compute grant.');
  if (!actual || !Object.keys(targetOf(actual)).every(key => expected[key] === actual[key])) throw Error('The displayed worker pairing no longer matches this conversation. Nothing was sent.');
}

function expireChildGrant(record) {
  if (record.compute?.subagentMachine) delete record.compute;
}

/** A record as the window reads it (`HobkinSummary`). */
const summaryOf = (record, runs, now) => {
  const bytes = sessionFileBytes(record.sessionFile, `${record.turns}:${record.last?.at ?? ''}`, record.state === 'working', now);
  return {
    id: record.id,
    title: record.title,
    cwd: record.cwd,
    engine: copy(record.engine),
    ...(record.projectSessionTurn ? { projectSessionTurn: record.projectSessionTurn } : {}),
    ...(record.mode ? { mode: record.mode } : {}),
    ...(record.origin ? { origin: record.origin } : {}),
    ...(record.compute?.machine ? { machine: targetOf(record.compute.machine) } : {}),
    ...(record.compute?.subagentMachine ? { subagentMachine: targetOf(record.compute.subagentMachine) } : {}),
    state: record.state,
    turns: record.turns,
    run: record.run,
    ...(record.lastIncoming ? { lastIncoming: record.lastIncoming } : {}),
    last: record.last ? { status: record.last.status, said: record.last.said, at: record.last.at } : null,
    waiting: record.waiting ? { since: record.waiting.since, seen: record.waiting.seen } : null,
    createdAt: record.createdAt,
    ...(bytes !== undefined ? { sessionBytes: bytes } : {}),
    // How full its context was when its last turn ended (083-context-meter). The turn in flight's is in `contexts`.
    ...contextField(savedContext(record.context, runs?.[turnRunId(record.id, record.turns - (record.run ? 1 : 0))]?.result?.cost, record.engineSession)),
  };
};

function requireRoom(records) {
  if (Object.values(records).filter(record => record.state !== 'ended').length >= MOST_HOBKINS) {
    throw Object.assign(Error(`There are already ${MOST_HOBKINS} Hobkins. End one first.`), { code: 'HOBKINS_FULL' });
  }
}

/** Two Hobkins must never write to one conversation, so what one was restored from is taken until it ends. */
function requireFree(records, session, name) {
  const taken = Object.values(records).find(record => record.state !== 'ended'
    && (record.restoredFrom === session || `claude:${record.engineSession}` === session));
  if (taken) throw Error(`${name} is already restored as ${taken.title}. End that Hobkin first.`);
}

function sessionAvailable(record) {
  if (!record.turns) return true;
  if (record.compute?.machine || ['claude', 'antigravity'].includes(record.engine.kind)) return typeof record.engineSession === 'string' && !!record.engineSession.trim();
  try { return statSync(record.sessionFile).isFile(); } catch { return false; }
}

function live(state, id) {
  const record = typeof id === 'string' ? state.hobkins?.[id] : undefined;
  if (!record) throw Error('There is no Hobkin with that id.');
  if (record.state === 'ended') throw Error('That Hobkin has ended.');
  return record;
}

/** Every Hobkin that is not ended, newest first. */
export function hobkinSummaries(state, now = Date.now()) {
  return Object.values(state.hobkins ?? {})
    .filter(record => record.state !== 'ended')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map(record => summaryOf(record, state.runs, now));
}

// A standalone pool process cannot authorize a window grant. The runner stops before the store begins closing.
const openWindows = new Map();
export async function workspaceDispatch(root, job, onAllow) {
  const entry = openWindows.get(root), runtime = entry?.runtime.deref(), runner = entry?.runner.deref();
  const live = () => runtime && runner && openWindows.get(root) === entry && !runner.stopped && !runtime.closing && !runtime.fault
    && (!entry.windowGuard || entry.windowGuard.deref()?.() === true);
  if (!live()) return 'wait';
  const check = state => {
    if (!live()) return 'wait';
    const verdict = checkWorkspaceDispatch(root, job, state);
    if (verdict === 'allow') onAllow?.();
    return verdict;
  };
  // A snapshot can be superseded while its promise is returning. Only the last check starts a transfer;
  // run its synchronous check-and-send on the store's serialized line, without waiting there for the reply.
  return onAllow ? runtime.change(check) : check(await runtime.document());
}

export class Hobkins {
  restricted = new RestrictedSessions(this);
  conference = new ConferenceBridge(this);
  // Each Hobkin's turn in flight, settled once its record is updated.
  ending = new Map();
  // A harness may close input on its final result well before the process releases the session.
  releaseWaitMs = 15 * 60_000;
  macTurns = new Map();
  sending = new Map();
  closing = new Set();
  // The records as this process last wrote them. Nothing else writes them, so the wake can read them without waiting.
  records = {};
  // The messages waiting to be delivered, kept the same way.
  mail = {};
  // Each running turn's token and the turn it names. A token names nothing outside its turn.
  tokens = new Map();
  // A kept process has distinct credentials per engine session, never shared with the next project session on the same page.
  hobkinTokens = new Map();
  // The main turn's message origins, including each sender in a batched wake.
  mainChain = null;
  // Active turns whose runner registered a mid-turn injection channel (`onReady`), keyed by run id.
  readyRuns = new Map();
  // Per-Hobkin delivery chains, so concurrent send/tick/onReady/finish calls never deliver the same message twice.
  delivering = new Map();
  // Active `send()` calls awaiting delivery outcomes for their persisted mail ids.
  mailOutcomes = new Map();

  /**
   * `config` gives Hobkin's configuration as it was opened; a turn reads the tiers fresh and falls back to it. `warms`
   * says the runner's harness takes a request to start a process ahead of its turn (`warm` below). `phone` is the user's
   * iPhone (104-phone-notifications): whether it takes messages now, and one agent's words for it.
   */
  constructor({ runtime, runner, root, config, now = Date.now, warms = false, memoryKeeper, onEnd, home = homedir(), autoresearchMissing = checkAutoresearch, canDispatchWindowGrant, claudeProjectsDir = defaultClaudeProjectsDir(), phone = null }) {
    Object.assign(this, { runtime, runner, root, config, now, warms, home, onEnd, autoresearchMissing, canDispatchWindowGrant, claudeProjectsDir, phone });
    // What a Hobkin's memory tools reach, as that Hobkin (057-shared-memory). Hobkin's own posts its changes in Chat.
    this.memoryKeeper = memoryKeeper ?? (owner => memoryHandler(root, owner, { now: () => new Date(this.now()).getTime() }));
    // Each Hobkin's index of memories as its process was first started with it while Hobkin runs, and what it was told since.
    this.memoryPrompts = new Map();
  }

  /** Reads this Hobkin's live memory snapshot and tree, respecting its `privateMemories` boundary. */
  #readMemoriesSnapshot(record, { countUse = true } = {}) {
    const allowPrivate = record?.privateMemories !== false;
    const recall = !allowPrivate || record?.engine?.kind === 'claude' || record?.engine?.kind === 'antigravity'
      ? 'hobkin memory'
      : 'hobkin_recall';
    try {
      const snap = memorySnapshot(this.root, {
        private: allowPrivate,
        maxBytes: MAIN_INDEX_BYTES,
        recall,
        by: countUse ? (allowPrivate ? 'hobkin' : 'run') : null,
      });
      const tree = formatMemoryTreeSummary(this.root, { private: allowPrivate, maxBytes: 1500, recall });
      return tree ? { ...snap, index: snap.index ? `${snap.index}\n\n${tree}` : tree } : snap;
    } catch {
      return { index: '', entries: [] };
    }
  }

  /** Captures the system-prompt inputs frozen for a durable Hobkin session so restarts and live flips never bust prompt caching. */
  #capturePromptFreeze(record, { countUse = true } = {}) {
    const memories = this.#readMemoriesSnapshot(record, { countUse });
    return {
      directions: usersDirections(this.root),
      memories: {
        index: memories.index,
        entries: memories.entries.map(({ name, version }) => ({ name, version })),
      },
      nativeBrowser: nativeBrowserEnabled(this.root),
      phone: this.phone?.ready() === true,
    };
  }

  /**
   * A Hobkin's frozen system-prompt inputs (`directions`, `memories` snapshot, `nativeBrowser`, `phone` flag), seeded
   * from `record.promptFrozen` so host restarts and live toggles never mutate `--append-system-prompt`, never replace
   * kept processes, and never bust provider prompt caching. Live changes since the freeze reach the next turn as a
   * compact `<hobkin-since>` note.
   */
  keptMemories(record) {
    let kept = this.memoryPrompts.get(record.id);
    if (!kept) {
      let written = normalizePromptFrozen(record.promptFrozen);
      let told = written ? {
        directions: written.directions,
        memories: { index: written.memories.index, entries: [...written.memories.entries] },
        nativeBrowser: written.nativeBrowser,
        phone: written.phone,
      } : null;
      const write = () => {
        if (!written) {
          written = this.#capturePromptFreeze(record, { countUse: true });
          told = {
            directions: written.directions,
            memories: { index: written.memories.index, entries: [...written.memories.entries] },
            nativeBrowser: written.nativeBrowser,
            phone: written.phone,
          };
        }
        return written;
      };
      kept = {
        peekFrozen: () => written,
        frozen: () => write(),
        memories: () => write().memories.index,
        news: () => {
          if (!told) return null;
          let nowMemories;
          let nowDirections;
          let nowNativeBrowser;
          let nowPhone;
          try {
            nowMemories = this.#readMemoriesSnapshot(record, { countUse: false });
            nowDirections = usersDirections(this.root);
            nowNativeBrowser = nativeBrowserEnabled(this.root);
            nowPhone = this.phone?.ready() === true;
          } catch {
            return null;
          }
          const was = new Map(told.memories.entries.map(entry => [entry.name, entry.version]));
          const is = new Set(nowMemories.entries.map(entry => entry.name));
          const remembered = nowMemories.entries
            .filter(entry => was.get(entry.name) !== entry.version)
            .map(entry => `${entry.name}: ${entry.description}`);
          const forgotten = told.memories.entries
            .filter(entry => !is.has(entry.name))
            .map(entry => entry.name);
          const directionsDiff = nowDirections === told.directions ? null : nowDirections;
          const phoneDiff = nowPhone === told.phone ? null : nowPhone;
          const browserDiff = nowNativeBrowser === told.nativeBrowser ? null : nowNativeBrowser;
          const text = durableSinceNote({
            remembered,
            forgotten,
            directions: directionsDiff,
            phone: phoneDiff,
            nativeBrowser: browserDiff,
          });
          if (!text) return null;
          const nextTold = {
            directions: nowDirections,
            memories: {
              index: nowMemories.index,
              entries: nowMemories.entries.map(({ name, version }) => ({ name, version })),
            },
            nativeBrowser: nowNativeBrowser,
            phone: nowPhone,
          };
          return {
            text,
            told: () => {
              told = nextTold;
            },
          };
        },
      };
      this.memoryPrompts.set(record.id, kept);
    }
    return kept;
  }

  /** Explicitly refreshes the frozen system-prompt snapshot (for session reset, compaction, or handoff). */
  async refreshPrompt(id) {
    await this.change(hobkins => {
      const record = hobkins[id];
      if (!record || record.state === 'ended') return;
      delete record.promptFrozen;
    });
    this.memoryPrompts.delete(id);
  }

  at() { return new Date(this.now()).toISOString(); }

  async change(update) {
    const { result, records, mail } = await this.runtime.change(state => {
      state.hobkins ??= {};
      const result = update(state.hobkins, state);
      // A manual turn, wake, handoff, engine change or end supersedes a quota wait atomically.
      for (const record of Object.values(state.hobkins)) {
        enforceHold(record);
        pruneAgentQuota(record);
      }
      return { result: copy(result), records: copy(state.hobkins), mail: copy(state.hobkinMail ?? {}) };
    });
    Object.assign(this, { records, mail });
    this.restricted.changed();
    this.conference.changed();
    return result;
  }

  /** Repair a thread pointer left behind by a restart. Unsettled pool turns keep their original run. */
  async open() {
    const at = this.at();
    await this.change((hobkins, state) => {
      for (const record of Object.values(hobkins)) {
        releaseHold(record, 'The read-only session was interrupted by a restart. No work was authorized.');
        const run = state.runs[record.run];
        if (record.state !== 'working' || run?.status === 'running') continue;
        expireChildGrant(record);
        Object.assign(record, {
          state: 'waiting', run: null,
          last: cutOff(run) ? { status: 'interrupted', said: CUT_OFF, at } : lastOf(run, at),
          ...((record.compute?.machine || run?.result?.quota) && run?.result?.sessionId ? { engineSession: run.result.sessionId } : {}),
          waiting: { since: at, seen: false },
        });
        // A crash between the run receipt and finishTurn must not lose the provider deadline.
        armQuota(record, run);
      }
    });
    openWindows.set(this.root, { runtime: new WeakRef(this.runtime), runner: new WeakRef(this.runner),
      windowGuard: this.canDispatchWindowGrant && new WeakRef(this.canDispatchWindowGrant) });
  }

  starting() {
    if (this.runner.stopped) throw Error('Hobkin is stopping, so it starts nothing now.');
  }

  /**
   * Starts one. With a first message its first turn runs at once. With none it waits, with nothing to tell anybody,
   * and the first message sent to it is its first turn. `titleBy` says where its name came from, so only a name the
   * user gave is never replaced: `none` until something names it, `message` for its first message's first line. `mode`
   * `autoresearch` is kept with it for the window, which draws pi-autoresearch's dashboard on its page (`modeOf`).
   */
  async start(args, onCreated) {
    if (args?.machine || args?.subagentMachine || args?.workspace !== undefined) throw Error('Only the user window may grant an external compute destination.');
    return this.#launch(args, undefined, undefined, onCreated);
  }

  /** Private native endpoint. The host supplies its own guard separately, never as part of a command payload. */
  async startBound(input, authority) {
    let guard;
    try {
      if (!authority?.plan || typeof authority.assertCurrent !== 'function' || (authority.assertDispatchable !== undefined && typeof authority.assertDispatchable !== 'function')
        || !input || Array.isArray(input) || Object.keys(input).some(key => !['cwd', 'engine', 'text', 'title', 'machine', 'subagentMachine', 'workspace'].includes(key))) throw Error();
      const args = structuredClone(input);
      const { selectedTier, placementPin, assertCurrent, assertDispatchable = assertCurrent } = authority;
      guard = { plan: structuredClone(authority.plan), selectedTier, placementPin, assertCurrent, assertDispatchable, enrolling: false };
      if (selectedTier !== undefined && !(selectedTier === null && args.engine.kind === 'pi')
        && !(tierNames.includes(selectedTier) && ['claude', 'antigravity'].includes(args.engine.kind))) throw Error();
      if (assertCurrent() !== undefined) throw Error();
      if (args.workspace?.source === 'empty' && args.cwd === '~') args.cwd = this.home;
      return await (args.machine || args.subagentMachine || args.workspace !== undefined ? this.#startExternal(args, guard) : this.#launch(args, undefined, guard));
    } catch {
      if (guard?.enrolling) throw Error('The launch outcome is unconfirmed.');
      throw Object.assign(Error('The approved launch was not admitted.'), { code: 'LAUNCH_REFUSED' });
    }
  }

  // Called only by the window; selectors on the ordinary start path are not authority.
  async startOnCompute(args) {
    if (args?.workspace !== undefined) throw Error('Choose a named workspace through the workspace-aware window.');
    return this.#startExternal(args);
  }

  async startWorkspaceOnCompute(args) {
    if (!args?.workspace || !args.machine || args.subagentMachine) throw Error('A worker workspace requires an explicitly selected external chat.');
    return this.#startExternal(args);
  }

  async #startExternal(args, guard) {
    if (args.engine?.effort === 'persistent') throw Error('Persistent requires a local Astra chat.');
    const compute = chatGrant(this.root, args, this.binding(engineOf(args.engine)), this.home, Boolean(guard));
    if (compute.machine) checkRemoteWords(args.text, args.images);
    // Keep the usual absolute Home cwd for the local conversation; only the sealed scope chooses the remote cwd.
    return this.#launch(compute.macHome ? { ...args, cwd: this.home } : args, compute, guard);
  }

  async #launch(args = {}, compute, guard, onCreated) {
    const { text, cwd, engine, title, mode, origin, privateMemories } = args;
    if (privateMemories !== undefined && typeof privateMemories !== 'boolean') {
      throw Error('privateMemories must be a boolean.');
    }
    const asked = text == null ? null : message(text);
    const given = title == null ? '' : named(title);
    const runsOn = engineOf(engine, args);
    const checkedMode = modeOf(mode, runsOn);
    if (origin !== undefined && origin !== 'dream') throw Error('Unsupported Hobkin origin.');
    const naming = namingWords(asked, checkedMode);
    const fields = {
      cwd: compute?.workspace?.source === 'empty' ? cwd : folder(cwd),
      ...(compute?.workspace || compute?.nativeMac || (guard && compute?.machine) ? { workspaceGrant: workspaceGrantOf(this.root, cwd, compute) } : {}),
      engine: guard?.selectedTier === undefined ? runsOn : { ...runsOn, tier: guard.selectedTier },
      ...(compute ? { compute } : {}),
      ...(checkedMode ? { mode: checkedMode } : {}),
      ...(origin ? { origin } : {}),
      ...(privateMemories === false ? { privateMemories: false } : {}),
      title: given || (naming ? madeTitle(naming) : UNNAMED),
      titleBy: given ? 'user' : asked ? 'message' : 'none',
    };
    this.starting();
    const shouldFreezeNow = Boolean(asked || (!guard && this.warms && !compute));
    const initialFreeze = shouldFreezeNow ? this.#capturePromptFreeze({ engine: runsOn, ...(privateMemories === false ? { privateMemories: false } : {}) }) : undefined;
    const createdAt = this.at();
    const record = await this.change((hobkins, state) => {
      requireRoom(hobkins);
      let id;
      do id = randomBytes(4).toString('hex'); while (hobkins[id]);
      if (guard) {
        this.starting();
        checkLaunchPlacement(this.root, this.home, args, compute, this.binding(runsOn), guard);
        guard.enrolling = true;
      }
      hobkins[id] = {
        id, ...fields,
        ...(initialFreeze ? { promptFrozen: initialFreeze } : {}),
        sessionFile: join(this.root, 'hobkins', `${id}.jsonl`),
        engineSession: null,
        createdAt,
        last: null,
        ...(asked
          // Keep the legacy field name for the origin of a message chain.
          ? { turns: 1, run: turnRunId(id, 1), state: 'working', waiting: null, count: randomUUID() }
          // Nothing has happened, so there is nothing to look at.
          : { turns: 0, run: null, state: 'waiting', waiting: { since: createdAt, seen: true } }),
      };
      if (asked && compute?.machine) admitChatTurn(state, hobkins[id], asked, createdAt);
      return hobkins[id];
    });
    if (record.promptFrozen) this.keptMemories(record);
    // A native caller can attest this exact creation, not a later lookup by its reusable ID.
    onCreated?.({ id: record.id, run: record.run, createdAt: record.createdAt });
    if (asked && !compute?.machine) {
      const beforeFirstModel = guard && ((current, binding) => {
        const fresh = this.binding(runsOn);
        if (current.cwd !== record.cwd || fingerprint(current.engine) !== fingerprint(record.engine) || fingerprint(binding) !== fingerprint(fresh)
          || fingerprint(current.compute ?? null) !== fingerprint(compute ?? null)) throw Error('The approved first turn changed.');
        checkLaunchPlacement(this.root, this.home, args, current.compute, fresh, { ...guard, assertCurrent: guard.assertDispatchable });
      });
      this.startTurn(record, asked, origin === 'dream' ? { kind: 'dream' } : null, undefined, undefined, beforeFirstModel);
    }
    // A bound create-and-wait enrolls a conversation only; unlike a window launch, it must not start a process.
    else if (!guard) this.warm(record);
    return { id: record.id, run: record.run };
  }

  /** Keeps what one agent of a leading agent did, and its session (`swarm-restore.mjs`). `TeamsAgents` says it as `onSwarmAgent`. */
  recordSwarmAgent(agent) {
    recordSwarmAgent(this.root, agent.parentId, agent, { claudeProjectsDir: this.claudeProjectsDir });
  }

  /** What a restored subagent starts as, checked against its real session on disk. It changes nothing. */
  #restored({ name, cwd, engine, piSessionFile, claudeSessionId, summary } = {}) {
    const title = named(name);
    if (!title) throw Error('A restored agent needs its name.');
    const runsOn = engineOf(engine);
    const fields = { title, cwd: folder(cwd), engine: runsOn, said: clip(summary) || 'Restored from swarm work.' };
    if (runsOn.kind === 'pi') {
      const session = piSession(piSessionFile);
      if (!session) throw Error(`The saved Pi session of ${title} is unavailable.`);
      return { ...fields, piSessionFile, engineSession: null, restoredFrom: `pi:${session.id ?? piSessionFile}` };
    }
    if (runsOn.kind === 'claude') {
      if (!claudeSessionFile(cwd, claudeSessionId, this.claudeProjectsDir)) throw Error(`The Claude Code session of ${title} is unavailable.`);
      return { ...fields, engineSession: claudeSessionId, restoredFrom: `claude:${claudeSessionId}` };
    }
    throw Error('Only a Pi or Claude Code session can be restored.');
  }

  /** Throws unless every one of these could be restored now, all together. */
  checkRestores(specs) {
    this.starting();
    const open = Object.values(this.records).filter(record => record.state !== 'ended').length;
    if (open + specs.length > MOST_HOBKINS) throw Error(`There is room for ${Math.max(0, MOST_HOBKINS - open)} more Hobkins, not ${specs.length}. End some first.`);
    const sessions = new Set();
    for (const spec of specs) {
      const { restoredFrom, title } = this.#restored(spec);
      requireFree(this.records, restoredFrom, title);
      if (sessions.has(restoredFrom)) throw Error(`${title} shares one session with another agent chosen. Choose only one of them.`);
      sessions.add(restoredFrom);
    }
  }

  /**
   * Opens the real session of an ended subagent as a durable Hobkin that waits for its next message. Only the host calls
   * it, with a session it verified. A Pi session is copied, so the one kept stays as it was; Claude Code resumes its own.
   */
  async restoreFromSubagent(spec) {
    this.starting();
    const { said, piSessionFile, restoredFrom, ...fields } = this.#restored(spec);
    requireRoom(this.records);
    requireFree(this.records, restoredFrom, fields.title);
    let id, sessionFile;
    do {
      id = randomBytes(4).toString('hex');
      sessionFile = join(this.root, 'hobkins', `${id}.jsonl`);
    } while (this.records[id] || existsSync(sessionFile));
    try {
      if (piSessionFile) copyPiSession(piSessionFile, sessionFile);
      const at = this.at();
      await this.change(hobkins => {
        this.starting();
        requireRoom(hobkins);
        requireFree(hobkins, restoredFrom, fields.title);
        if (hobkins[id]) throw Error('That id was just taken. Try again.');
        hobkins[id] = {
          id, ...fields, titleBy: 'user', sessionFile, restoredFrom, createdAt: at,
          // Its work so far counts as its first turn, so its next one goes on from the session.
          turns: 1, run: null, state: 'waiting',
          last: { status: 'completed', said, at },
          waiting: { since: at, seen: false },
          count: randomUUID(),
        };
      });
    } catch (error) {
      if (!this.records[id]) rmSync(sessionFile, { force: true });
      throw error;
    }
    return { id, title: fields.title };
  }

  /** A window confirmation or a local Autoresearch handoff continues the latest completed user turn. */
  async continueInProject(id, { fromRun, cwd, revision, task, expectedWorker, testing = false, subagentMachine, experiment, assertCurrent } = {}) {
    message(task);
    if (task.trimStart().startsWith('/') || task.length > 8192) throw Error('The approved task must be bounded, ordinary text.');
    if (typeof testing !== 'boolean' || (testing && !expectedWorker) || (expectedWorker && subagentMachine)) throw Error('The execution options do not match this destination.');
    const intent = fingerprint({ id, fromRun, cwd, revision, task, expectedWorker, testing, subagentMachine, ...(experiment ? { experiment } : {}) });
    const accepted = await this.change((_, state) => {
      assertCurrent?.();
      this.starting();
      const record = live(state, id);
      if (this.closing.has(id)) throw Error('This conversation is closing.');
      const latest = turnRunId(id, record.turns);
      if (record.handoff) {
        if (experiment) throw Error('An experiment continuation was already admitted. Nothing was run again.');
        if (record.handoff.intent !== intent || record.handoff.run !== latest) throw Error('That project approval is stale or conflicts with the accepted task.');
        if (!record.run && !state.runs[latest]) throw Error('The continuation outcome is unknown. Nothing was run again.');
        return { run: latest };
      }
      const source = state.runs[fromRun];
      if (record.state !== 'waiting' || record.run || record.last?.status !== 'completed' || latest !== fromRun || source?.id !== fromRun
        || source?.hobkin?.id !== id || source.hobkin.turn !== record.turns || source.hobkin.from || source.status !== 'completed'
        || !source.result?.text?.trim() || source.cwd !== record.cwd || Object.values(state.hobkinMail ?? {}).some(mail => mail.to === id)) {
        throw Error('That suggestion is no longer the latest completed user turn. Nothing was started.');
      }
      checkDisplayedWorker(record.compute, expectedWorker);
      const machine = record.compute?.machine;
      const binding = record.compute?.binding ?? this.binding(record.engine);
      if (machine) {
        checkEmptyChatSource(this.root, record, source);
      } else if (record.compute || record.workspaceGrant || source.poolChatJob || source.workspaceGrant || !isHome(record.cwd, this.home)
        || source.homeBinding !== homeBinding(record, binding)) {
        throw Error('The Home conversation or its selected engine changed. Review the project again.');
      }
      checkProjectCheckout(this.root, this.home, cwd, revision);
      if (experiment) {
        if (record.mode !== 'autoresearch' || record.compute || expectedWorker || subagentMachine || binding.harness !== 'pi') throw Error('A local native experiment approval is required.');
        const actual = experimentCheckout(this.root, this.home, experiment);
        if (actual.cwd !== cwd || actual.revision !== revision || actual.pin !== experiment.pin) throw Error('The approved experiment checkout changed.');
      }
      const compute = (machine || subagentMachine) && chatGrant(this.root, { cwd, mode: record.mode, machine, subagentMachine,
        ...(machine ? { workspace: { name: 'project', source: 'project', testing } } : {}) }, binding, this.home);
      if (compute && compute.revision !== revision) throw Error('The approved project revision changed.');
      const turns = record.turns + 1, run = turnRunId(id, turns), oldSession = record.sessionFile;
      if (state.runs[run]) throw Error('A continuation already occupies that turn. Nothing was run again.');
      if (machine) {
        compute.move = { afterTurn: record.turns, intent, taskHash: fingerprint(task) };
        record.workspaceGrant = workspaceGrantOf(this.root, cwd, compute);
      }
      if (compute) record.compute = compute;
      record.handoff = { intent, run, revision, binding, ...(experiment ? { experiment } : {}), ...(subagentMachine ? { childGrant: fingerprint(compute) } : {}) };
      Object.assign(record, { cwd, turns, run, state: 'working', waiting: null, count: randomUUID(), engineSession: null,
        ...(!machine ? { projectSessionTurn: turns, sessionFile: join(this.root, 'hobkins', `${id}-${turns}.jsonl`), promptFrozen: this.#capturePromptFreeze(record) } : {}) });
      delete record.context;
      if (machine) admitChatTurn(state, record, task, this.at());
      return { run, ...(!machine ? { record, oldSession } : {}) };
    });
    if (accepted.record) {
      // The old engine file stays readable. Its process, token and Claude resume id do not enter the project.
      this.tokens.delete(this.hobkinTokens.get(accepted.oldSession)?.turn);
      this.hobkinTokens.delete(accepted.oldSession);
      this.memoryPrompts.delete(id);
      await closeKept(accepted.oldSession);
      this.startTurn(accepted.record, task, undefined, undefined, undefined, assertCurrent);
    }
    return { id, run: accepted.run };
  }

  /**
   * Hands a waiting local Pi durable Hobkin off to Antigravity CLI after a Pi Google AI Ultra third-party allowance
   * failure, keeping the same conversation, workspace, and session file while continuing on Antigravity.
   */
  async handoffToAntigravity(id, { fromRun, model, effort } = {}) {
    if (typeof fromRun !== 'string' || !fromRun.trim()) throw Error('Name the failed turn to hand off.');
    const accepted = await this.change((_, state) => {
      this.starting();
      const record = live(state, id);
      if (this.closing.has(id)) throw Error('This conversation is closing.');
      const latest = turnRunId(id, record.turns);
      const source = state.runs[fromRun];
      const offer = latest === fromRun ? antigravityHandoffOffer(record, source) : null;
      if (!offer) throw Error('That failed Pi turn is no longer waiting for handoff. Nothing was started.');
      const turns = record.turns + 1;
      const run = turnRunId(id, turns);
      if (state.runs[run]) throw Error('A turn already occupies that slot. Nothing was started.');
      const chosenModel = model ?? offer.model;
      const chosenEffort = effort ?? offer.effort;
      const engine = engineOf({
        kind: 'antigravity',
        ...(chosenModel === undefined ? {} : { model: chosenModel }),
        ...(chosenEffort === undefined ? {} : { effort: chosenEffort }),
      });
      const priorRuns = Object.values(state.runs)
        .filter(each => each.hobkin?.id === id && each.hobkin.turn < source.hobkin.turn)
        .sort((a, b) => a.hobkin.turn - b.hobkin.turn);
      const promptText = buildAntigravityHandoffPrompt(record, priorRuns, source);
      const oldSession = record.sessionFile;
      Object.assign(record, {
        engine,
        engineSession: null,
        turns,
        run,
        state: 'working',
        waiting: null,
        count: randomUUID(),
        lifecycleRevision: randomUUID(),
        promptFrozen: this.#capturePromptFreeze({ ...record, engine }),
      });
      delete record.context;
      return { record, run, engine, oldSession, source, promptText };
    });
    const carried = durableImages(this.root, [accepted.source]).get(`${fromRun}:asked`);
    const images = carried?.length ? { images: carried } : {};
    this.tokens.delete(this.hobkinTokens.get(accepted.oldSession)?.turn);
    this.hobkinTokens.delete(accepted.oldSession);
    this.memoryPrompts.delete(id);
    await closeKept(accepted.oldSession);
    this.startTurn(accepted.record, HANDOFF_ASKED, null, undefined, images, undefined, undefined, accepted.promptText);
    return { id, run: accepted.run, engine: accepted.engine };
  }

  /** Calls from a kept process belong to its engine session, not just its durable chat id. */
  tokenOf(sessionFile) {
    const tokens = this.hobkinTokens.get(sessionFile) ?? { turn: turnToken() };
    this.hobkinTokens.set(sessionFile, tokens);
    return tokens.turn;
  }

  // A warm Antigravity process keeps the environment of its first turn. Rebind its separate shell
  // capability only during an admitted turn on that very session, never across permission levels.
  scheduleTokenOf(id, runId, commands) {
    const record = this.records[id];
    const tokens = this.hobkinTokens.get(record?.sessionFile);
    if (record?.run !== runId || !tokens || this.tokens.get(tokens.turn)?.run !== runId) return null;
    return commands ? (tokens.commands ??= turnToken()) : (tokens.wakes ??= turnToken());
  }

  /**
   * What a Hobkin's process is started with on this binding. A turn and a process started ahead of it are both given
   * this, so the turn finds that process started as its own would be.
   */
  processStart(record, { harness, model, effort, tier, effortOverride }) {
    const kept = this.keptMemories(record);
    const frozen = typeof kept?.frozen === 'function'
      ? kept.frozen()
      : {
          directions: usersDirections(this.root),
          memories: { index: kept?.memories?.() ?? '', entries: [] },
          nativeBrowser: nativeBrowserEnabled(this.root),
          phone: this.phone?.ready() === true,
        };
    const allowPrivate = record.privateMemories !== false;
    return {
      harness,
      model,
      effort,
      ...(tier ? { tier } : {}),
      ...(effortOverride ? { effortOverride } : {}),
      cwd: record.cwd,
      sessionFile: record.sessionFile,
      purpose: 'durable',
      directions: durableDirections(record.id, {
        directions: frozen.directions,
        memories: frozen.memories.index,
        nativeBrowser: frozen.nativeBrowser,
        phone: frozen.phone,
      }),
      // The token says who the process is, and the home is where `hobkin tell` reaches Hobkin.
      env: {
        [TURN_TOKEN]: this.tokenOf(record.sessionFile),
        [TURN_HOME]: this.root,
        ...(allowPrivate ? {} : { [TURN_MEMORY_SCOPE]: 'shared' }),
      },
      // It keeps schedules for itself, which wake it with a turn or a message (056-agent-schedules).
      schedules: true,
      // On Pi a user-trusted durable Hobkin reads and saves Hobkin's memories with their tools (057-shared-memory).
      // A `privateMemories: false` durable Hobkin (e.g. third-party PR review) omits keeper memory tools entirely.
      ...(harness === 'pi' && allowPrivate ? { memories: 'keeper' } : {}),
    };
  }

  /**
   * Starts a waiting Hobkin's Pi process ahead of its next turn, so the turn only prompts it (`startAhead` in
   * `harnesses.mjs`). Nothing waits for it, no run is recorded and nothing is asked of the model. If it fails nothing is
   * said: the turn starts its own process, as it did before.
   */
  warm(record) {
    if (record.compute || record.workspaceGrant || !this.warms || this.runner.stopped || this.records[record.id]?.sessionFile !== record.sessionFile) return;
    try {
      const binding = this.binding(record.engine);
      if (binding.harness !== 'pi') return;

      mkdirSync(join(this.root, 'hobkins'), { recursive: true, mode: 0o700 });
      const request = { ...this.processStart(record, binding), id: randomUUID(), warm: true };
      Promise.resolve(this.runner.runHarness(request)).catch(() => {});
    } catch {
      // A tier that cannot be read now, or a folder that cannot be made: the turn says so when it comes.
    }
  }

  /** Capture a waiting conversation: a bound human message is its next turn, never a retry or steering note. */
  bindChat(id) {
    const eligible = record => record?.state === 'waiting' && record.run === null && record.mode !== 'autoresearch'
      && !this.runner.stopped && !this.closing.has(id) && record.engine;
    const placement = (record, binding = this.binding(record.engine)) => waitingPlacement(this.root, this.home, record, record.compute?.binding ?? binding);
    const generation = (record, binding = this.binding(record.engine), resolved = placement(record, binding)) => fingerprint([record.id, record.createdAt, record.lifecycleRevision, record.sessionFile, record.turns, record.count,
      record.cwd, record.engine, binding, record.engineSession, record.handoff, record.compute, record.workspaceGrant, record.projectSessionTurn, record.mode, record.waiting?.since, record.last?.status, resolved?.identity]);
    const record = structuredClone(this.records[id]);
    let held, destination;
    try {
      if (!eligible(record)) return null;
      const binding = this.binding(record.engine);
      destination = placement(record, binding);
      held = generation(record, binding, destination);
    } catch { return null; }
    const dispatch = async (text, noteId, guard) => {
      const check = current => {
        guard();
        try { if (eligible(current) && generation(current) === held) return; } catch { /* changed/unavailable binding */ }
        throw staleChat();
      };
      check(this.records[id]);
      // After native admission a request cancellation cannot undo the reserved turn. Recheck
      // the placement itself at its first model dispatch without redirecting to another engine.
      const beforeFirstModel = destination && ((current, binding) => {
        const prior = { ...current, turns: record.turns };
        if (current.id !== record.id || current.createdAt !== record.createdAt || current.lifecycleRevision !== record.lifecycleRevision
          || fingerprint(current.engine) !== fingerprint(record.engine) || fingerprint(binding) !== fingerprint(this.binding(current.engine))
          || placement(prior)?.identity !== destination.identity) throw staleChat();
      });
      const accepted = await this.#say(id, { text, noteId }, destination?.worker, undefined, { check, beforeFirstModel, checkout: destination?.checkout });
      if (!accepted.started || accepted.queued) throw Error('Bound send outcome unconfirmed.');
      return { run: accepted.run };
    };
    if (destination) dispatch.description = JSON.stringify(destination.placement);
    return dispatch;
  }

  /**
   * A waiting Hobkin takes the words as its next turn. A working one hears them in the turn it is on, as `queue` says, the
   * way Pi's keys queue a message: `steer` (the default), `follow-up` once the turn would end, or `interrupt`, which stops
   * the turn for them and gives back what it never read (`unsent`). Either way the user's words give that turn a fresh
   * message origin. `images` are the pictures the user attached, as Pi's image content, and go with the words.
   */
  say(id, args) { return this.#say(id, args); }

  /** A separately approved reply button can only start the next turn of this exact completed local conversation. */
  sayApprovedReply(id, text, binding, guard) {
    if (typeof guard !== 'function' || !binding) throw Error('No approved reply binding.');
    return this.#say(id, { text }, undefined, { ...binding, guard });
  }

  async sayOnCompute(id, args, expectedWorker) {
    if (!expectedWorker) throw Error('The window must identify the worker pairing it displayed.');
    return this.#say(id, args, expectedWorker);
  }

  // A manual send owns the next turn from entry, before its first asynchronous read of the conversation.
  async #say(id, ...args) {
    this.sending.set(id, (this.sending.get(id) ?? 0) + 1);
    try { return await this.#sendTurn(id, ...args); }
    finally {
      const left = this.sending.get(id) - 1;
      if (left) this.sending.set(id, left);
      else this.sending.delete(id);
    }
  }

  async #sendTurn(id, { text, noteId, sentAt, images, queue, workspace, from, connected } = {}, expectedWorker, approved, bound) {
    if (workspace !== undefined) throw Error('A workspace is chosen only when the conversation starts.');
    // Where the turn these words start begins: the user's Enter, when the window said when that was.
    const began = turnFrom(sentAt);
    const asked = message(text);
    const unsendable = imagesProblem(images);
    if (unsendable) throw Error(unsendable);
    const pictures = images?.length ? { images } : {};
    const checkApproved = (record, state) => {
      if (!approved) return;
      const source = state.runs[approved.run];
      if (!approved.guard() || !record || record.state !== 'waiting' || record.run || record.turns !== approved.turn || record.createdAt !== approved.createdAt || record.cwd !== approved.cwd || record.waiting?.since !== approved.waitingSince || record.mode !== approved.mode || record.projectSessionTurn !== approved.projectSessionTurn || fingerprint(record.engine) !== fingerprint(approved.engine) || record.compute || record.workspaceGrant || approved.run !== turnRunId(id, record.turns) || source?.hobkin?.id !== id || source.hobkin.turn !== record.turns || turnStatus(source.status) !== 'completed' || source.result?.text !== approved.sourceReply || source.hobkin.asked !== approved.sourceAsked || this.closing.has(id)) throw Error('That reply approval no longer matches this turn. Nothing was sent.');
    };
    let original;
    const checkContext = record => {
      if (connected && !connected()) throw Error('The sending window disconnected. Nothing was sent.');
      if (record?.handoff?.intent !== original.handoff?.intent) throw Error('The project context changed. Review your message before sending it there.');
      // Only the original turn, or its own clean transition to waiting. Never follow a wake,
      // stop, close/reopen or handoff into a different conversation or a new running turn.
      if (!record || record.turns !== original.turns || record.createdAt !== original.createdAt
        || record.lifecycleRevision !== original.lifecycleRevision || record.sessionFile !== original.sessionFile
        || record.readOnlyHold || this.closing.has(id) || this.runner.stopped
        || (record.state === 'working' ? record.run !== original.run
          : record.state !== 'waiting' || (original.run && record.last?.status !== 'completed'))) {
        throw Error('That conversation changed. Nothing was sent. Review your message before sending it.');
      }
    };
    for (let tries = 0; ; tries++) {
      const state = await (this.runtime.document?.() ?? this.runtime.state());
      if (bound) bound.check(state.hobkins?.[id]);
      const record = live(state, id);
      if (record.readOnlyHold) throw Error('This agent is in a read-only session. End it before starting work or changing the agent.');
      checkApproved(record, state);
      original ??= record;
      checkContext(record);
      if (record.workspaceGrant && !record.compute?.machine) throw Error('The original workspace grant is unavailable. Nothing was sent.');
      checkDisplayedWorker(record.compute, expectedWorker);
      if (record.compute) {
        if (record.compute.machine) {
          checkRemoteWords(text, images);
          const prior = noteId && Object.values(state.runs).find(run => run.hobkin?.id === id && run.hobkin.noteId === noteId);
          if (prior) {
            if (prior.hobkin.asked !== asked) throw Error('This message id was already used for different words.');
            return { started: true, queued: false, run: prior.id };
          }
          if (record.state !== 'waiting') throw Error('This worker is still working. Wait for its answer before sending another turn.');
          if (record.last && record.last.status !== 'completed') throw Error('That worker session did not complete its previous turn. Start a new conversation.');
        }
        checkChatGrant(this.root, record);
      }
      if (!record.compute && noteId) {
        const latest = state.runs[turnRunId(id, record.turns)];
        if (latest?.hobkin?.noteId === noteId || latest?.notes?.some(note => note.noteId === noteId)) {
          throw Error('That note was already submitted.');
        }
      }
      if (record.state === 'waiting') {
        this.starting();
        const next = await this.change((hobkins, state) => {
          const current = hobkins[id];
          if (bound) bound.check(current);
          checkContext(current);
          checkApproved(current, state);
          if (current.state !== 'waiting') throw staleChat();
          checkDisplayedWorker(current.compute, expectedWorker);
          if (!current.promptFrozen && !current.compute?.machine) {
            current.promptFrozen = this.memoryPrompts.get(id)?.peekFrozen() ?? this.#capturePromptFreeze(current);
          }
          Object.assign(current, { state: 'working', turns: current.turns + 1, run: turnRunId(id, current.turns + 1), waiting: null, count: randomUUID() });
          // One that nothing has named yet takes its name from the first thing it is asked.
          if (current.titleBy === 'none') Object.assign(current, { title: madeTitle(asked) || current.title, titleBy: 'message' });
          if (current.compute?.machine) admitChatTurn(state, current, asked, this.at(), noteId, bound?.checkout);
          return current;
        });
        const turnFromSender = from?.kind === 'dream' && next.origin === 'dream' && asked.trimStart().startsWith('<hobkin-dream>') ? { kind: 'dream' } : null;
        if (!next.compute?.machine) this.startTurn(next, asked, turnFromSender, began, pictures, bound?.beforeFirstModel, noteId);
        return { started: true, queued: false, run: next.run };
      }
      if (bound) throw staleChat();
      const ending = this.ending.get(id);
      let delivery;
      try {
        const note = {
          scheduleId: turnSchedule(id),
          runId: record.run,
          ...(noteId === undefined ? {} : { noteId }),
          message: record.mode === 'autoresearch' && isHome(record.cwd, this.home) ? goalInHome(asked) : asked,
          ...pictures,
          ...(queue === undefined ? {} : { queue }),
        };
        delivery = await this.runner.messageCheck(note, { durable: true, maxLength: MAX_MESSAGE_BYTES, checkContext });
      } catch (error) {
        // An uncertain write is never a reason to replay it. A closed inbox cannot reopen:
        // wait for this exact turn's commit, not another attempt at the same transport.
        if (error?.notQueued !== true) throw error;
        if (error.message === 'That check has finished.' || (error.message === 'That check is not running.' && ending && state.runs[record.run])) {
          // Only a window whose connection we can recheck may wait through a long drain.
          const limit = connected ? this.releaseWaitMs : Math.min(this.releaseWaitMs, 30_000);
          if (ending && !await controlWait(ending.then(() => true), limit)) throw Error(STILL_FINISHING);
          if (this.records[id]?.run === record.run) throw Error(STILL_FINISHING);
        } else {
          if (error.message !== 'That check is not running.') throw error;
          if (tries >= SAY_TRIES - 1) throw Error('This turn is not ready for messages. Nothing was sent.');
          // No ending promise exists between reservation and dispatch. Racing undefined
          // would exhaust the entire admission budget without yielding to the dispatcher.
          await wait(SAY_RETRY_MS);
        }
        continue;
      }
      const { status, unsent } = delivery;
      await this.change(hobkins => {
        if (hobkins[id]?.run === record.run) hobkins[id].count = randomUUID();
      });
      return { started: false, queued: status === 'queued', run: record.run, ...(unsent ? { unsent } : {}) };
    }
  }

  /** Pi's Alt+Up on a working Hobkin: what waits for its turn comes back as the user typed it, and the turn goes on. */
  async takeBack(id) {
    const record = live(await this.runtime.state(), id);
    if (record.compute?.machine || record.state !== 'working') return { unsent: [] };
    try {
      const { unsent } = await this.runner.takeBack({ scheduleId: turnSchedule(id), runId: record.run }, { durable: true });
      return { unsent };
    } catch (error) {
      // A turn that ended meanwhile has nothing left waiting.
      if (/not running|has finished/.test(error.message)) return { unsent: [] };
      throw error;
    }
  }

  /**
   * A schedule this Hobkin keeps woke it (056-agent-schedules), with `text`, the block of what it found, `short`, the
   * same cut to what a message to a working turn may be, and `from`, the schedule as the turn names its sender. A
   * waiting Hobkin takes it as a turn of its own, with a fresh message origin, and a working one
   * hears it in the turn it is on, as the user's words would reach it. Answers how,
   * `{ gone: true }` for a Hobkin that ended, or null when it cannot take it now, as between turns, to be tried again.
   */
  async wake(id, { text, short = text, from }) {
    const record = this.records[id];
    if (!record || record.state === 'ended' || record.compute) return { gone: true };
    if (record.readOnlyHold || this.runner.stopped) return null;
    if (record.state === 'waiting') {
      const next = await this.change(hobkins => {
        const current = hobkins[id];
        if (current?.state !== 'waiting' || current.readOnlyHold || this.sending.has(id)) return null;
        if (!current.promptFrozen) {
          current.promptFrozen = this.memoryPrompts.get(id)?.peekFrozen() ?? this.#capturePromptFreeze(current);
        }
        Object.assign(current, { state: 'working', turns: current.turns + 1, run: turnRunId(id, current.turns + 1), waiting: null, count: randomUUID() });
        return current;
      });
      if (!next) return null;
      this.startTurn(next, text, from);
      return { started: true, run: next.run };
    }
    try {
      const { status } = await this.runner.messageCheck({ scheduleId: turnSchedule(id), runId: record.run, message: short }, { durable: true });
      return { steered: status, run: record.run };
    } catch (error) {
      if (/not running|has finished/.test(error.message)) return null;
      throw error;
    }
  }

  /** Claim and reserve the next turn together. Unlike say(), this cannot become a steering message. */
  async resumeQuota(ticket, available) {
    const id = ticket.conversation;
    const next = await this.change((hobkins, state) => {
      if (this.sending.has(id) || this.closing.has(id) || this.ending.has(id) || hobkins[id]?.readOnlyHold || this.#heldTurns(id).length
        || !claimQuota(state, ticket, this.now(), available)) return null;
      const record = hobkins[id];
      if (!record.promptFrozen && !record.compute?.machine) {
        record.promptFrozen = this.memoryPrompts.get(id)?.peekFrozen() ?? this.#capturePromptFreeze(record);
      }
      record.state = 'working';
      record.run = turnRunId(id, ++record.turns);
      record.waiting = null;
      // Keep the original message origin. This is not a fresh user authorization.
      return record;
    });
    if (!next) return;
    this.startTurn(next, QUOTA_NOTICE, { kind: 'main' }, undefined, {}, current => {
      if (!available() || !sameQuotaContext(ticket, current)) throw Error('The conversation changed before quota recovery. Nothing was sent.');
    }, undefined, QUOTA_PROMPT, ticket);
  }

  /** The binding of a turn about to start. A tier is read now, so a tier the user just changed is used at once. */
  binding(engine) {
    if (engine.kind === 'pi') return { harness: 'pi', model: engine.model, effort: engine.effort };
    let config = this.config();
    try {
      config = loadConfig(this.root);
    } catch {
      // A configuration that cannot be read just now leaves the tiers as Hobkin last knew them.
    }
    // The host runs Claude Code or Antigravity CLI with its own settings, so the main binding only fills the run's record.
    if (engine.kind === 'claude') return { harness: 'claude', model: config.main.model, effort: config.main.effort };
    if (engine.kind === 'antigravity') return { harness: 'antigravity', model: config.main.model, effort: config.main.effort };
    const { model, effort: tierEffort, tier } = tierBinding(config, engine.tier);
    return {
      harness: 'pi',
      model,
      effort: engine.effort ?? tierEffort,
      tier,
      ...(engine.effort === undefined ? {} : { effortOverride: engine.effort }),
    };
  }

  /**
   * One turn as one of the runner's background jobs, started as `startSessionJob` starts a session. A turn that a
   * message started has `from`, who sent it. Its process is given the Hobkin's token, which names this turn while it
   * runs, so `hobkin tell` from it is sent as this Hobkin with its message origin (`record.count`), and the home to
   * reach Hobkin through. `images` are what the user attached to the words, as `{ images }`, or nothing.
   */
  startTurn(record, asked, from = null, began = { since: Date.now(), origin: 'run', marks: {} }, images = {}, beforeFirstModel, noteId, promptOverride, quota) {
    const n = record.turns;
    const runId = turnRunId(record.id, n);
    const moving = record.handoff?.run === runId;
    const binding = quota && !quota.slug ? { harness: 'pi', model: quota.model, effort: quota.effort }
      : record.compute?.binding ?? (moving ? record.handoff.binding : this.binding(record.engine));
    const { harness, model, effort, tier, effortOverride } = binding;
    const inHome = !record.compute && isHome(record.cwd, this.home);
    const token = this.tokenOf(record.sessionFile);
    this.tokens.set(token, { id: record.id, run: runId, privateMemories: record.privateMemories !== false });
    const resume = (record.engine.kind === 'claude' || record.engine.kind === 'antigravity') && record.engineSession ? record.engineSession : undefined;
    // What the user chose for Claude Code or Antigravity CLI, for the host that runs it. None when they chose nothing.
    const { model: claudeModel, effort: claudeEffort } = record.engine.kind === 'claude' ? record.engine : {};
    const claude = {
      ...(claudeModel === undefined ? {} : { model: claudeModel }),
      ...(claudeEffort === undefined ? {} : { effort: claudeEffort }),
    };
    const { model: antigravityModel, effort: antigravityEffort } = record.engine.kind === 'antigravity' ? record.engine : {};
    const antigravity = {
      ...(antigravityModel === undefined ? {} : { model: antigravityModel }),
      ...(quota?.slug && harness === 'antigravity' ? { model: quota.slug } : {}),
      ...(antigravityEffort === undefined ? {} : { effort: antigravityEffort }),
    };
    const harnessId = randomUUID();
    const inbox = Promise.withResolvers();
    inbox.promise.catch(() => {});
    this.runner.inboxes.set(runId, inbox);
    const request = {
      id: runId, kind: 'background', scheduleId: turnSchedule(record.id), title: record.title,
      ...(quota ? { quotaAttempt: quota.attempt + 1 } : {}),
      harness, model, effort,
      ...(harness === 'pi' && effort !== undefined ? { requestedEffort: effort, effectiveEffort: null } : {}),
      ...(effortOverride ? { effortOverride } : {}),
      ...(tier ? { tier } : {}), cwd: record.cwd, harnessId,
      hobkin: { id: record.id, turn: n, asked, ...(noteId ? { noteId } : {}), ...(from ? { from } : {}),
        ...(record.projectSessionTurn ? { projectSessionTurn: record.projectSessionTurn } : {}) },
      ...(inHome && !from ? { homeBinding: homeBinding(record, binding) } : {}),
      ...(!from && (n === 1 || moving) && record.compute?.subagentMachine ? { subagentCompute: { ...record.compute.subagentMachine, project: record.compute.project, revision: record.compute.revision, relativeCwd: record.compute.relativeCwd } } : {}),
    };
    let experiment;
    let includedReturn = false;
    const { work } = this.runner.startTracked(request, async signal => {
      const admitted = Date.now();
      // An end that came before this run was admitted had nothing to stop, so the turn stops itself.
      const current = (await this.runtime.state()).hobkins?.[record.id];
      if (current?.run !== runId) {
        return { status: 'interrupted', noModel: true, error: 'The Hobkin ended before this turn began.' };
      }
      if (moving) {
        if (current.cwd !== record.cwd || current.handoff?.intent !== record.handoff.intent
          || fingerprint(current.engine) !== fingerprint(record.engine) || fingerprint(current.compute ?? null) !== fingerprint(record.compute ?? null)) throw Error('The approved continuation changed before it started.');
        checkProjectCheckout(this.root, this.home, record.cwd, record.handoff.revision);
        if (record.compute) checkChatGrant(this.root, current);
        if (record.mode === 'autoresearch' && current.handoff.experiment) {
          const approved = current.handoff.experiment;
          const actual = experimentCheckout(this.root, this.home, approved);
          if (actual.cwd !== current.cwd || actual.revision !== current.handoff.revision || actual.pin !== approved.pin) throw Error('The approved experiment checkout changed before dispatch.');
          const missing = await this.autoresearchMissing(current.cwd);
          if (missing) throw Error(missing);
          if (experimentCheckout(this.root, this.home, approved).pin !== approved.pin || this.records[record.id]?.run !== runId || signal.aborted) throw Error('The approved experiment changed before dispatch.');
        }
      }
      mkdirSync(join(this.root, 'hobkins'), { recursive: true, mode: 0o700 });
      const start = this.processStart(record, { harness, model, effort, tier, effortOverride });
      // What changed in Hobkin's memories since its index was written goes ahead of the words, once (057-shared-memory).
      // The user's slash command goes in as typed, so Pi runs it, and the news waits for the next turn.
      // A schedule's or dream's wake is its own block already. Home goals are conversation, never Pi commands.
      let words = promptOverride ?? (from && from.kind !== 'schedule' && from.kind !== 'dream' ? messageBlock(from, asked) : asked);
      if (record.mode === 'autoresearch' && inHome) words = goalInHome(words);
      else if (record.mode === 'autoresearch' && moving) words = `/autoresearch ${asked}`;
      const news = moving || promptOverride !== undefined || (!from && words.startsWith('/')) ? null : this.keptMemories(record).news();
      news?.told();
      // This is a host-owned capability update, not text supplied by the user or the review. Old saved conversations still need it.
      if (!from && promptOverride === undefined && n > 1 && !words.startsWith('/')) words = reviewActionGuidance(this.root, record.id) + words;
      if (record.integrationReturn && !moving && promptOverride === undefined && !from && !asked.startsWith('/')) {
        words = withIntegrationReturn(words, record);
        includedReturn = true;
      }
      if (beforeFirstModel) {
        if (signal.aborted || this.records[record.id]?.run !== runId) throw Error('The approved first turn ended before dispatch.');
        beforeFirstModel(current, binding);
      }
      const result = await this.runner.runHarness({
        ...start,
        id: harnessId,
        prompt: news ? `${news.text}${words}` : words,
        ...images,
        ...(resume ? { resume } : {}),
        ...(quota ? { quotaSession: quota.session, quotaModel: quota.slug } : {}),
        ...(Object.keys(claude).length ? { claude } : {}),
        ...(Object.keys(antigravity).length ? { antigravity } : {}),
        signal,
      }, { onEvent: event => this.runner.onActivity(runId, event), onReady: send => {
        inbox.resolve(send);
        if (this.runner.inboxes?.get(runId) !== inbox) return;
        this.readyRuns.set(runId, inbox);
        void this.deliver(record.id).catch(() => {});
      },
        // When the turn began and what it has passed, for whichever engine times its stages.
        turn: { ...began, kind: 'durable', marks: { ...began.marks, admitted } } });
      if (from || !inHome || record.mode !== 'autoresearch' || result.status !== 'completed' || signal.aborted) return result;
      try {
        const proposal = experimentRequest(result.text);
        if (!proposal) return result;
        const { cwd, revision } = experimentCheckout(this.root, this.home, proposal);
        const missing = await this.autoresearchMissing(cwd);
        if (missing) throw Error(missing);
        experiment = { proposal, cwd, revision };
        return { ...result, text: `Starting the experiment in ${cwd}.` };
      } catch (error) {
        return { ...result, text: `Experiment did not start: ${error.message}` };
      }
    });
    const ended = work.then(async run => {
      if (this.readyRuns.get(runId) === inbox) this.readyRuns.delete(runId);
      await this.finishTurn(record.id, runId, run, includedReturn);
      if (!experiment || run?.status !== 'completed') return;
      const { proposal, cwd, revision } = experiment;
      try {
        const current = experimentCheckout(this.root, this.home, proposal);
        if (current.cwd !== cwd || current.revision !== revision) throw Error('The checkout changed.');
        await this.continueInProject(record.id, { fromRun: runId, cwd, revision, task: proposal.task });
      } catch (error) {
        await this.change((hobkins, state) => {
          const source = state.runs[runId], latest = hobkins[record.id];
          if (!source?.result || latest?.turns !== n || latest.state !== 'waiting') return;
          source.result.text = `Experiment did not start: ${error.message}`;
          latest.last = lastOf(source, this.at());
        });
      }
    }).catch(() => {});
    this.ending.set(record.id, ended);
    void ended.then(() => {
      if (this.readyRuns.get(runId) === inbox) this.readyRuns.delete(runId);
      if (this.ending.get(record.id) === ended) this.ending.delete(record.id);
      // The Hobkin's next turn may already name its own run with the same token.
      if (this.tokens.get(token)?.run === runId) this.tokens.delete(token);
      // A message that waited for this turn to end starts the next one.
      return this.deliver(record.id);
    }).catch(() => {});
  }

  /**
   * Runs one tool-free Conference Room turn directly on an existing held durable agent, resuming its real Claude Code
   * or Pi session so its persona, research context, live thinking stream and working state stay intact.
   */
  async runConferenceTurn(id, { token, system, prompt, label, signal, timeoutMs = 10 * 60_000 }) {
    if (typeof system !== 'string' || !system.trim() || typeof prompt !== 'string' || !prompt.trim() || !(signal instanceof AbortSignal)) {
      throw Error('Invalid conference turn request.');
    }
    signal.throwIfAborted();
    const record = await this.change(hobkins => {
      const current = hobkins[id];
      if (signal.aborted || this.runner.stopped || !current || current.readOnlyHold?.token !== token
        || current.readOnlyHold.activeRun || current.state !== 'waiting' || current.run) {
        throw Error('This read-only session is no longer active.');
      }
      const n = current.turns + 1;
      const runId = turnRunId(id, n);
      current.state = 'working';
      current.turns = n;
      current.run = runId;
      current.waiting = null;
      current.readOnlyHold.activeRun = runId;
      return current;
    });
    const n = record.turns;
    const runId = record.run;
    const binding = this.binding(record.engine);
    const { harness, model, tier, effortOverride } = binding;
    const { model: claudeModel, effort: claudeEffort } = record.engine.kind === 'claude' ? record.engine : {};
    const claude = {
      ...(claudeModel === undefined ? {} : { model: claudeModel }),
      ...(claudeEffort === undefined ? {} : { effort: claudeEffort }),
    };
    const effort = record.engine.kind === 'claude' ? (claudeEffort ?? binding.effort) : binding.effort;
    const resume = (record.engine.kind === 'claude' || record.engine.kind === 'antigravity') && record.engineSession ? record.engineSession : undefined;
    const harnessId = randomUUID();
    const asked = typeof label === 'string' && label.trim() ? label.trim().slice(0, 240) : 'Conference Room turn';
    const deadline = AbortSignal.timeout(timeoutMs);
    const request = {
      id: runId, kind: 'background', scheduleId: turnSchedule(record.id), title: record.title,
      harness, model, effort,
      ...(harness === 'pi' && effort !== undefined ? { requestedEffort: effort, effectiveEffort: null } : {}),
      ...(effortOverride ? { effortOverride } : {}),
      ...(tier ? { tier } : {}),
      cwd: record.cwd, harnessId,
      hobkin: { id: record.id, turn: n, asked, from: { kind: 'conference', id: record.readOnlyHold.source, title: 'Conference Room' } },
    };
    let run = null;
    try {
      const { work } = this.runner.startTracked(request, async trackerSignal => {
        const current = (await this.runtime.state()).hobkins?.[id];
        if (current?.run !== runId || current.readOnlyHold?.token !== token) {
          return { status: 'interrupted', noModel: true, error: 'The conference turn ended before it began.' };
        }
        const combined = AbortSignal.any([trackerSignal, signal, deadline]);
        if (combined.aborted) {
          return { status: 'interrupted', noModel: true, error: deadline.aborted ? 'Conference turn timed out.' : 'Conference turn cancelled.' };
        }
        mkdirSync(join(this.root, 'hobkins'), { recursive: true, mode: 0o700 });
        return this.runner.runHarness({
          id: harnessId,
          harness,
          model,
          effort,
          ...(tier ? { tier } : {}),
          ...(effortOverride ? { effortOverride } : {}),
          cwd: record.cwd,
          sessionFile: record.sessionFile,
          purpose: 'durable',
          conferenceTurn: true,
          directions: system,
          prompt,
          ...(resume ? { resume } : {}),
          ...(Object.keys(claude).length ? { claude } : {}),
          signal: combined,
        }, { onEvent: event => this.runner.onActivity(runId, event) });
      });
      run = await work;
    } finally {
      const at = this.at();
      const stopping = this.runner.stopped && cutOff(run);
      await this.change(hobkins => {
        const current = hobkins[id];
        if (!current) return;
        if (current.readOnlyHold?.token === token && current.readOnlyHold.activeRun === runId) {
          delete current.readOnlyHold.activeRun;
        }
        if (current.state !== 'working' || current.run !== runId) return;
        Object.assign(current, {
          state: 'waiting',
          run: null,
          last: stopping ? { status: 'interrupted', said: CUT_OFF, at } : lastOf(run, at),
          waiting: { since: at, seen: false },
          ...(typeof run?.result?.sessionId === 'string' ? { engineSession: run.result.sessionId } : {}),
          ...contextField(lastContext(run)),
        });
      }).catch(() => {});
    }
    if (signal.aborted) throw new DOMException('Conference turn cancelled.', 'AbortError');
    if (deadline.aborted) throw new DOMException('Conference turn timed out.', 'TimeoutError');
    if (!run || turnStatus(run.status) !== 'completed' || !run.result?.text?.trim()) {
      const detail = run?.result?.error ?? run?.error ?? this.runner.lastError ?? 'Conference turn did not return an answer.';
      throw Error(String(detail).slice(0, 300));
    }
    return {
      text: run.result.text.trim(),
      model: run.result.model || model,
      effort,
    };
  }

  /** The turn is over, so the Hobkin waits, unseen, with how it ended. One the user ended stays ended. */
  finishTurn(id, runId, run, includedReturn = false) {
    const at = this.at();
    // Hobkin stopping cuts the turn off, as a crash does, and the next start reads it the same way.
    const stopping = this.runner.stopped && cutOff(run);
    return this.change(hobkins => {
      const record = hobkins[id];
      if (record?.state !== 'working' || record.run !== runId) return;
      if (includedReturn && run?.status === 'completed') delete record.integrationReturn;
      const explicitResetOrCompaction = Boolean(
        run?.result?.compacted === true
        || run?.compacted === true
        || (run?.status === 'completed' && /^\/(?:reset|new)(?:\s|$)/.test(String(run?.hobkin?.asked ?? '').trim())),
      );
      if (explicitResetOrCompaction) {
        delete record.promptFrozen;
        this.memoryPrompts.delete(id);
      }
      expireChildGrant(record);
      Object.assign(record, {
        state: 'waiting', run: null,
        last: stopping ? { status: 'interrupted', said: CUT_OFF, at } : lastOf(run, at),
        waiting: { since: at, seen: false },
        ...(typeof run?.result?.sessionId === 'string' ? { engineSession: run.result.sessionId } : {}),
        // A turn that ended with no reading leaves the last one there was.
        ...contextField(lastContext(run)),
      });
      armQuota(record, run);
    });
  }

  lifecycleAgent(record) {
    const engine = record?.engine;
    if (!engine) return null;
    // For a working conversation the saved engine is for future turns, not proof of what a live harness is using.
    const active = record.run && this.runtime.active?.get(record.run);
    const binding = record.state === 'working' && !active?.transport?.changeBinding && !['claude', 'antigravity'].includes(engine.kind) ? null : record.compute?.binding ?? (engine.kind === 'tier' ? this.binding(engine) : engine);
    return durableLifecycleAgent(record, binding, record.run && this.runtime.active?.get(record.run), this);
  }

  #activeTurn(record) {
    const active = this.runtime.active?.get(record.run);
    return typeof this.runtime.cancelExactRun === 'function' && active?.admitted && !active.finished && !active.turnEnded && !active.transportClosed
      && !active.forceRequested && !active.controller.signal.aborted && active.request.id === record.run && active.request.harnessId
      && active.request.hobkin?.id === record.id && active.request.hobkin.turn === record.turns ? active : null;
  }

  #heldTurns(id) {
    return Array.from(this.runtime.active?.values() ?? []).filter(active => active.request?.hobkin?.id === id);
  }

  #futureEngine(record, action, value) {
    const change = action === 'change-model' ? { model: value } : { effort: value };
    if (record.engine.kind === 'claude' || record.engine.kind === 'antigravity') return engineOf({ ...record.engine, ...change });
    return engineOf({ kind: 'pi', ...this.binding(record.engine), ...bindingChange(change) }, record);
  }

  #checkLifecycle(record, intent) {
    const { agent, scope, action, value } = intent;
    if (this.runner.stopped || !record || !sameLifecycleAgent(agent, this.lifecycleAgent(record))) throw staleLifecycle();
    if (action === 'reopen' && scope === 'reopen-conversation' && record.state === 'ended' && value === undefined
      && !this.closing.has(record.id) && sessionAvailable(record)
      && !this.ending.has(record.id) && !this.#heldTurns(record.id).length) {
      if (record.compute) checkChatGrant(this.root, record);
      else if (record.workspaceGrant) throw staleLifecycle();
      return;
    }
    if (record.state === 'ended' || record.readOnlyHold) throw staleLifecycle();
    if (action === 'rename' && scope === 'identity' && value && named(value) === value) return;
    // A waiting external conversation can be ended locally. Its model is fixed by the compute grant; an external turn's stop is not confirmed here.
    if (action === 'end' && scope === 'durable-conversation' && value === undefined && record.state === 'waiting' && !record.run) return;
    if (record.compute?.machine && record.state === 'working' && record.run && (action === 'stop' && scope === 'current-run' && value === 'for-now' || action === 'end' && scope === 'durable-conversation' && value === undefined)) {
      checkChatGrant(this.root, record);
      return;
    }
    if (record.compute || record.workspaceGrant) throw staleLifecycle();
    if (action === 'end' && scope === 'durable-conversation' && value === undefined && (!record.run || this.#activeTurn(record))) return;
    if (action === 'stop' && scope === 'current-run' && value === 'for-now' && record.run && this.#activeTurn(record)) return;
    if (['change-effort', 'change-model'].includes(action) && typeof value === 'string') {
      if (scope === 'future-turns' && (record.state === 'waiting' || record.state === 'working' && futureOnlyBinding(intent))) return this.#futureEngine(record, action, value);
      const active = this.#activeTurn(record);
      if (scope === 'current-and-future-turns' && active && !active.bindingChanging && typeof active.transport?.changeBinding === 'function'
        && typeof this.runtime.changeExactRun === 'function' && !futureOnlyBinding(intent)) return this.#futureEngine(record, action, value);
    }
    throw staleLifecycle();
  }

  supportsLifecycle(intent) {
    try {
      if (typeof this.runtime.change !== 'function' || typeof this.runtime.check !== 'function') return false;
      if (intent.action === 'reopen') requireRoom(this.records);
      this.#checkLifecycle(this.records[intent.agent.id.slice('durable:'.length)], intent);
      return true;
    } catch { return false; }
  }

  async applyLifecycle(intent, guard, closeEndedSession) {
    if (typeof guard !== 'function' || closeEndedSession !== undefined && (typeof closeEndedSession !== 'function' || intent.action !== 'end')) throw staleLifecycle();
    const id = intent.agent.id.slice('durable:'.length);
    const check = record => {
      this.runtime.check();
      const engine = this.#checkLifecycle(record, intent);
      if (guard() !== undefined) throw staleLifecycle();
      return engine;
    };
    if (this.records[id]?.compute?.machine && intent.agent.state === 'working' && ['end', 'stop'].includes(intent.action)) {
      await this.stopOnCompute(id, intent.agent.run, intent.agent.generation, check);
      return { outcome: 'cancellation-requested', message: 'Cancellation requested; worker outcome unknown. The conversation stays open until the worker outcome is known.' };
    }
    if (intent.action === 'end') return this.#end(id, check, closeEndedSession);
    if (intent.action === 'reopen') return this.#reopen(id, check);
    if (intent.action === 'stop') {
      const active = this.#activeTurn(this.records[id]);
      if (!active) throw staleLifecycle();
      const stopped = this.runtime.cancelExactRun(intent.agent.run, active, { source: 'user', reason: 'Stopped from the agent view.' }, (run, state) => {
        if (run.hobkin?.id !== id || run.hobkin.turn !== state.hobkins?.[id]?.turns) throw staleLifecycle();
        check(state.hobkins[id]);
      });
      if (await controlWait(stopped) !== true) throw Error('Stop outcome is unconfirmed.');
      return;
    }
    if (intent.scope === 'current-and-future-turns') {
      const active = this.#activeTurn(this.records[id]);
      if (!active) throw staleLifecycle();
      const field = intent.action === 'change-model' ? 'model' : 'effort';
      let saved, committed = false;
      try {
        const held = await this.runtime.changeExactRun(intent.agent.run, active, { [field]: intent.value }, (run, state) => {
          const record = state.hobkins[id];
          const engine = check(record);
          if (run.hobkin?.id !== id || run.hobkin.turn !== record.turns || intent.agent.engine === 'pi' && (run.model !== intent.agent.model || run.effort !== intent.agent.effort)) throw staleLifecycle();
          saved = { model: engine.model ?? 'default', effort: engine.effort ?? 'default' };
          Object.assign(record, { engine, lifecycleRevision: randomUUID() });
        }, () => { committed = true; });
        if (!bindingMatches(intent.agent.engine, field, intent.value, held)) throw Error('Live binding is unconfirmed.');
        return { message: `Live and future turns are on ${saved.model} at ${saved.effort}.` };
      } catch (error) {
        if (committed) throw Object.assign(Error('Live binding is unconfirmed.'), { code: 'BINDING_APPLY_UNCONFIRMED', persisted: { id: intent.agent.id, scope: 'future-turns', ...saved } });
        throw error;
      } finally { if (committed) await this.change(() => {}); }
    }
    return this.change(records => {
      const record = records[id];
      const engine = check(record);
      if (intent.action === 'rename') Object.assign(record, { title: intent.value, titleBy: 'user' });
      else if (engine) record.engine = engine;
      else throw staleLifecycle();
      record.lifecycleRevision = randomUUID();
      if (engine) return { message: `Future turns are on ${engine.model ?? 'the default model'} at ${engine.effort ?? 'the default level'}.` };
    });
  }

  /**
   * The user's alone. It stops the turn in flight, closes the process kept for its next turn and closes the canvas, and
   * the conversation file stays. Messages waiting for it go with it. With `idle` it ends only a Hobkin that does nothing:
   * one with a turn in flight goes on, and the answer is `ok: false`. Looking and ending are one step, so no turn begins
   * between the two. Once `signal` is aborted it ends nothing.
   */
  end(id, { idle = false, signal } = {}) { return this.#end(id, undefined, undefined, { idle, signal }); }

  async #end(id, check, closeEndedSession, how = {}) {
    if (this.closing.has(id)) throw Error('That Hobkin is already closing.');
    this.closing.add(id);
    const fence = { reusable: true, ended: false };
    let accepting = true;
    const close = this.#closeRecord(id, check && (record => {
      if (!accepting) throw staleLifecycle();
      check(record);
    }), closeEndedSession, fence, how).finally(() => {
      // Only a committed end retires the canvas, even when the process failed to close.
      if (fence.ended) {
        try { closeCanvas(this.root, id, { ifOpen: true }); } catch {
          // Recovery retries orphaned browsers when the home opens again.
        }
      }
      if (fence.reusable) this.closing.delete(id);
    });
    try {
      const result = await (check ? controlWait(close) : close);
      if (!result) throw Error('The end outcome is unconfirmed.');
      return result;
    } catch (error) {
      if (fence.reusable) throw error;
      // The durable mutation committed, but neither a vanished handle nor a timeout proves cleanup finished.
      throw Object.assign(Error('The conversation ended, but its process cleanup is unconfirmed.'), {
        code: 'END_CLEANUP_UNCONFIRMED', persisted: { id: `durable:${id}`, state: 'ended' },
      });
    } finally { accepting = false; }
  }

  /** Open the saved conversation for input without replaying a prompt or disturbing a live turn. */
  reopen(id) { return this.#reopen(id); }

  #reopen(id, check) {
    return this.change(records => {
      if (this.closing.has(id)) throw Object.assign(Error('This conversation is still closing. Try again in a moment.'), { code: 'STILL_CLOSING' });
      const record = records[id];
      if (!record) throw Error('There is no Hobkin with that id.');
      if (record.state === 'ended') {
        if (this.ending.has(id) || this.#heldTurns(id).length) throw Object.assign(Error('The previous turn has not released this conversation.'), { code: 'STILL_CLOSING' });
        requireRoom(records);
        if (!sessionAvailable(record)) throw Object.assign(Error('The saved session is unavailable. You can still read this conversation.'), { code: 'SESSION_UNAVAILABLE' });
        check?.(record);
        record.state = 'waiting';
        record.waiting = { since: this.at(), seen: true };
        record.lifecycleRevision = randomUUID();
        delete record.endedAt;
      } else if (check) throw staleLifecycle();
      return { ok: true };
    });
  }

  async #closeRecord(id, check, closeEndedSession, fence, { idle, signal }) {
    const endedAt = this.at();
    let active, held, ending;
    const ended = await this.change((_, state) => {
      signal?.throwIfAborted();
      const record = live(state, id);
      if (idle && record.state === 'working') return null;
      const { run, sessionFile } = record;
      if (check) {
        held = new Set(this.#heldTurns(id));
        ending = this.ending.get(id);
      }
      if (check && run) {
        active = this.#activeTurn(record);
        const current = state.runs[run];
        if (!active || current?.status !== 'running' || current.hobkin?.id !== id || current.hobkin.turn !== record.turns) throw staleLifecycle();
      }
      check?.(record);
      if (record.compute?.machine && run) {
        stopChat(this.root, record, state.runs[run]);
        return { pending: true, run };
      }
      expireChildGrant(record);
      Object.assign(record, { state: 'ended', run: null, waiting: null, endedAt, lifecycleRevision: randomUUID() });
      for (const mail of Object.values(state.hobkinMail ?? {})) if (mail.to === id) delete state.hobkinMail[mail.id];
      return { run, sessionFile, revision: record.lifecycleRevision };
    });
    if (!ended) return { ok: false };
    const { sessionFile } = ended;
    if (ended.pending) {
      this.macTurns.get(ended.run)?.controller.abort();
      throw Error('Stop requested; this conversation stays open until its worker outcome is known.');
    }
    fence.ended = true;
    if (check) fence.reusable = false;
    // The end committed. Retire its commands before the same id can be reopened, even if turn cleanup fails.
    this.onEnd?.(id);
    const checkCleanup = () => {
      if (held && this.#heldTurns(id).some(turn => !held.has(turn))) throw Error('The conversation cleanup target changed.');
    };
    if (ended.run) {
      this.readyRuns.delete(ended.run);
      const stop = { source: 'user', reason: 'The user ended this Hobkin.' };
      if (active) {
        // End has already committed. Cleanup belongs only to its captured controller and committed ended revision.
        const stopped = await this.runtime.cancelExactRun(ended.run, active, stop, (run, state) => {
          if (run.hobkin?.id !== id || state.hobkins[id]?.lifecycleRevision !== ended.revision || state.hobkins[id].state !== 'ended') throw staleLifecycle();
        });
        if (!stopped && !active.turnEnded && !active.finished) throw Error('The exact turn stop is unconfirmed.');
      } else await this.runner.kill(ended.run, stop);
    }
    await (check ? ending : this.ending.get(id));
    checkCleanup();
    this.hobkinTokens.delete(sessionFile);
    this.memoryPrompts.delete(id);
    await closeKept(sessionFile);
    if (closeEndedSession) {
      checkCleanup();
      await closeEndedSession(sessionFile);
    }
    fence.reusable = true;
    return { ok: true };
  }

  /**
   * Changes the model or thinking level a Hobkin works on. It is saved as a Pi engine for every later turn, so one that
   * waits starts its next turn with it, and only what changed is passed to the turn in flight, which takes it from its
   * next step (`HobkinRuntime.changeRun`). A turn that ends meanwhile leaves the change for the next one and says why it
   * did not take it. A Hobkin on Claude Code moves among Claude Code's own (`changeClaudeEngine`).
   */
  async changeEngine(id, change) {
    const state = await this.runtime.state();
    const record = live(state, id);
    if (record.compute) throw Error('The binding for this external compute grant was chosen at launch.');
    if (record.engine.kind === 'claude') return this.changeClaudeEngine(record, change);
    if (record.engine.kind === 'antigravity') return this.changeAntigravityEngine(record, change);
    const asked = bindingChange(change);
    const turn = record.state === 'working' && record.run ? state.runs[record.run] : null;
    // What it works on now: the turn in flight's, which a change may have moved, else what its next turn would start with.
    const now = turn?.status === 'running' ? { model: turn.model, effort: turn.effort } : this.binding(record.engine);
    if (!asked.model && !now.model) throw Error('Name the model too: this Hobkin has no model of its own yet.');
    const engine = engineOf({ kind: 'pi', model: asked.model ?? now.model, effort: asked.effort ?? now.effort }, record);

    const run = await this.saveEngine(id, engine);
    if (!run) return { engine, turn: null };
    const passed = {
      ...(engine.model === now.model ? {} : { model: engine.model }),
      ...(engine.effort === now.effort ? {} : { effort: engine.effort }),
    };
    return { engine, turn: await this.passToTurn(run, passed, { model: now.model, effort: now.effort }) };
  }

  /**
   * A Hobkin on Claude Code moves to another of Claude Code's models or levels (079-claude-code-commands). It is saved
   * for every later turn, which the host starts with them, and the turn in flight takes what changed through Claude
   * Code's control channel. Claude Code's own default level is the settings', which only a turn's start reads.
   */
  async changeClaudeEngine(record, { model, effort } = {}) {
    if (model === undefined && effort === undefined) throw Error('Say what to change: a model, a thinking level or both.');
    const was = record.engine;
    const engine = engineOf({ kind: 'claude', model: model ?? was.model, effort: effort ?? was.effort });

    const run = await this.saveEngine(record.id, engine);
    if (!run) return { engine, turn: null };
    const passed = {
      ...(engine.model === was.model ? {} : { model: engine.model }),
      ...(engine.effort === was.effort || engine.effort === 'default' ? {} : { effort: engine.effort }),
    };
    const turn = (await this.runtime.state()).runs[run];
    return { engine, turn: await this.passToTurn(run, passed, { model: turn?.model ?? null, effort: turn?.effort ?? null }) };
  }

  /**
   * A Hobkin on Antigravity CLI moves to another Antigravity model or thinking level (`092-antigravity-cli`).
   * Saved for every later turn, and pushed live to the turn in flight via ACP `session/set_config_option`.
   */
  async changeAntigravityEngine(record, { model, effort } = {}) {
    if (model === undefined && effort === undefined) throw Error('Say what to change: a model, a thinking level or both.');
    const was = record.engine;
    const engine = engineOf({ kind: 'antigravity', model: model ?? was.model, effort: effort ?? was.effort });

    const run = await this.saveEngine(record.id, engine);
    if (!run) return { engine, turn: null };
    const passed = {
      ...(engine.model === was.model ? {} : { model: engine.model }),
      ...(engine.effort === was.effort || engine.effort === 'default' ? {} : { effort: engine.effort }),
    };
    const turn = (await this.runtime.state()).runs[run];
    return { engine, turn: await this.passToTurn(run, passed, { model: turn?.model ?? null, effort: turn?.effort ?? null }) };
  }

  /** Saves what a Hobkin works on for every later turn. Answers with its turn in flight, or null while it waits. */
  async saveEngine(id, engine) {
    const saved = await this.change(hobkins => {
      const current = hobkins[id];
      if (!current || current.state === 'ended') return null;
      current.engine = engine;
      current.lifecycleRevision = randomUUID();
      return { run: current.state === 'working' ? current.run : null };
    });
    if (!saved) throw Error('That Hobkin has ended.');
    return saved.run;
  }

  /** The turn in flight takes what changed from its next step, or says why it did not. With nothing changed, it holds what it had. */
  async passToTurn(run, passed, now) {
    if (!Object.keys(passed).length) return { run, took: true, model: now.model, effort: now.effort };
    try {
      return { run, took: true, ...await this.runtime.changeRun(run, passed) };
    } catch (error) {
      return { run, took: false, reason: String(error?.message ?? error) };
    }
  }

  async rename(id, title) {
    live(await this.runtime.state(), id);
    const name = named(title);
    if (!name) throw Error('Give it a name.');
    const record = await this.change(hobkins => {
      const current = hobkins[id];
      if (!current || current.state === 'ended') return null;
      Object.assign(current, { title: name, titleBy: 'user', lifecycleRevision: randomUUID() });
      return current;
    });
    if (!record) throw Error('That Hobkin has ended.');
    return summaryOf(record);
  }

  /**
   * The Hobkins named only by their first message, with the words a better title is made from: what the user first
   * asked, and what it first answered, once it has. One the user named, or that has a title already, is not listed.
   */
  async toTitle() {
    // The host asks every few seconds, and most of the time no Hobkin is still named by its first message.
    const index = await this.runtime.runIndex?.();
    if (index?.toTitle === false) return [];
    const state = await this.runtime.state();
    return Object.values(state.hobkins ?? {})
      .filter(record => !record.compute?.machine && record.state !== 'ended' && record.titleBy === 'message')
      .flatMap(record => {
        const first = state.runs[turnRunId(record.id, 1)];
        const asked = first?.hobkin?.asked;
        if (typeof asked !== 'string' || !asked.trim()) return [];
        const reply = first.result?.text?.trim();
        return [{ id: record.id, words: [asked, ...(reply ? [reply] : [])] }];
      });
  }

  /** A title made for it, taken once and only while its name is still its first message's. Answers with the Hobkin as it is now. */
  async retitle(id, title) {
    live(await this.runtime.state(), id);
    const name = named(title);
    const record = await this.change(hobkins => {
      const current = hobkins[id];
      if (!current || current.state === 'ended') return null;
      if (name && current.titleBy === 'message') Object.assign(current, { title: name, titleBy: 'agent', lifecycleRevision: randomUUID() });
      return current;
    });
    if (!record) throw Error('That Hobkin has ended.');
    return summaryOf(record);
  }

  /**
   * The window says this Hobkin's page is on screen, so its next message may come soon. One that waits on Pi gets its
   * process started ahead of that turn, or the one kept for it kept for another ten idle minutes (`warm`). A working one
   * and one on Claude Code start nothing.
   */
  async pageShown(id) {
    const record = live(await this.runtime.state(), id);
    if (record.state === 'waiting') this.warm(record);
    return { ok: true };
  }

  /**
   * What Pi offers this Hobkin's own session as slash commands: its turn in flight's process, or while it waits the
   * process kept for its next turn (`keptCommands`), which its page starts. None while no process holds it; asking
   * starts nothing.
   */
  async commands(id) {
    const record = live(await this.runtime.state(), id);
    if (record.compute?.machine) return [];
    if (record.state === 'working' && record.run) return this.runtime.runCommands(record.run);
    return (await keptCommands(record.sessionFile)) ?? [];
  }

  async subagent(id, run, target, guard) {
    const record = live(await this.runtime.state(), id);
    if (record.state !== 'working' || record.run !== run) throw Error('That turn is no longer working.');
    if (guard && !guard()) throw Error('That subagent incarnation changed. Nothing was sent.');
    return this.runtime.controlSubagent(run, target);
  }

  /** The user looked at it, so the window stops marking this wait. */
  async seen(id) {
    live(await this.runtime.state(), id);
    await this.change(hobkins => {
      const record = hobkins[id];
      if (record?.state === 'waiting' && record.waiting) record.waiting.seen = true;
    });
    return { ok: true };
  }

  /** The Hobkin and its turns, oldest first, from the runs that were its turns. */
  async read(id) {
    const state = await (this.runtime.document?.() ?? this.runtime.state());
    const record = live(state, id);
    const runs = Object.values(state.runs)
      .filter(run => run.hobkin?.id === id)
      .sort((a, b) => a.hobkin.turn - b.hobkin.turn);
    const pictures = durableImages(this.root, runs);
    const turns = runs.map(run => {
      const turn = turnOf(run);
      const count = pictures.get(`${run.id}:asked`)?.length;
      const offer = antigravityHandoffOffer(record, run);
      return {
        ...turn,
        ...(count ? { images: count } : {}),
        ...(offer ? { antigravityHandoff: offer } : {}),
      };
    });
    // Notes and senders still belong to the committed document. Detach the reply, not every saved run.
    return copyJson({ hobkin: summaryOf(record, state.runs), turns });
  }

  async image(id, runId, row, ordinal) {
    const state = await (this.runtime.document?.() ?? this.runtime.state());
    live(state, id);
    const run = state.runs[runId];
    if (run?.hobkin?.id !== id || !Number.isSafeInteger(ordinal) || ordinal < 0) return null;
    const targetSession = sessionName(run);
    if (!targetSession) return null;
    const runs = Object.values(state.runs).filter(each => each.hobkin?.id === id && sessionName(each) === targetSession);
    return durableImages(this.root, runs).get(`${runId}:${row}`)?.[ordinal] ?? null;
  }

  /**
   * The main agent's message to a durable Hobkin, through its `client` tool. While it waits the words start its next
   * turn; while it works they are delivered mid-turn when its runner supports it (`run` names that turn) or wait for
   * the turn in flight to end (`run` is null). `queued` says no new turn was started.
   */
  async tell(id, { text } = {}) {
    const sent = await this.send({ kind: 'main' }, this.mainOrigin(id), id, text);
    return { started: sent.started, queued: !sent.started, run: sent.run };
  }

  /** Who the main agent can message: every durable Hobkin, newest first. */
  async reach() {
    return { hobkins: await this.reachFrom(null) };
  }

  /** Who a sender can reach: the main Hobkin and every other durable Hobkin, each with whether it works or waits. */
  async reachFrom(self) {
    const others = hobkinSummaries(await this.runtime.state())
      .filter(record => record.id !== self)
      .map(({ id, title, state }) => ({ id, title, state }));
    if (self === null) return others;
    return [{ id: 'main', title: MAIN_TITLE, state: this.runtime.mainFree ? 'waiting' : 'working' }, ...others];
  }

  /** A reply follows its sender's origin. A new handoff follows the first message in the wake. */
  mainOrigin(to) {
    const turn = this.runtime.mainTurn?.id;
    if (!turn) return null;
    if (this.mainChain?.turn !== turn) this.userWrote();
    return this.mainChain.from.get(to) ?? this.mainChain.origin;
  }

  mainTurnFor(messages) {
    const turn = randomUUID();
    const from = new Map();
    for (const message of messages) if (message.count) from.set(message.from, message.count);
    this.mainChain = { turn, from, origin: messages[0]?.count ?? randomUUID() };
    return turn;
  }

  /** User input starts a fresh origin for duplicates, not a new burst allowance. */
  userWrote() {
    const turn = this.runtime.mainTurn?.id;
    this.mainChain = turn ? { turn, from: new Map(), origin: randomUUID() } : null;
  }

  /** Admit and enqueue atomically before attempting immediate delivery or a main wake. */
  async send(from, origin, to, text) {
    const words = note(text);
    if (to === senderId(from)) throw Error('Nothing was sent: that is you.');
    const mailId = randomUUID();
    const outcome = { result: null };
    if (to !== 'main') this.mailOutcomes.set(mailId, outcome);
    try {
      const kept = await this.change((hobkins, state) => {
        if (to !== 'main') {
          if (typeof to !== 'string' || !Object.hasOwn(hobkins, to)) return { refused: NO_SUCH };
          if (hobkins[to].compute) return { refused: 'Only the user window can send turns with this external compute grant.' };
          if (hobkins[to].state === 'ended') return { refused: 'Nothing was sent: that Hobkin has ended.' };
        }
        state.hobkinMail ??= {};
        const title = to === 'main' ? MAIN_TITLE : hobkins[to].title;
        const waiting = Object.values(state.hobkinMail).filter(mail => mail.to === to && senderId(mail.from) === senderId(from));
        if (waiting.length >= MOST_WAITING) return { refused: `Nothing was sent: three messages from you already wait for ${title}. Wait for it to take them.` };
        const now = new Date(this.now());
        const refused = guardRoute(state, `${senderId(from)}:${to}`, origin, words, waiting, now.getTime());
        if (refused) return { refused };
        state.hobkinMailNext = (state.hobkinMailNext ?? 0) + 1;
        state.hobkinMail[mailId] = { id: mailId, n: state.hobkinMailNext, from, to, text: words, at: now.toISOString(), count: origin ?? randomUUID() };
        return { id: mailId, title };
      });
      if (kept.refused) throw Error(kept.refused);
      if (to !== 'main') await this.deliver(to);
      const delivery = outcome.result;
      return { to, title: kept.title, started: Boolean(delivery?.started), steered: Boolean(delivery?.steered), run: delivery?.run ?? null };
    } finally {
      this.mailOutcomes.delete(mailId);
    }
  }

  /** True when a working durable Hobkin has a ready mid-turn injection channel on its active run. */
  canSteer(record) {
    if (record?.state !== 'working' || !record.run || record.compute) return false;
    if (typeof this.runner?.messageCheck !== 'function') return false;
    const inbox = this.readyRuns.get(record.run);
    return Boolean(inbox && this.runner.inboxes?.get(record.run) === inbox);
  }

  #recordOutcome(mailId, delivery) {
    const waiter = this.mailOutcomes.get(mailId);
    if (waiter) waiter.result = delivery;
  }

  #serializeDelivery(to, work) {
    const previous = this.delivering.get(to) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(work);
    const settled = current.finally(() => {
      if (this.delivering.get(to) === settled) this.delivering.delete(to);
    });
    this.delivering.set(to, settled);
    return current;
  }

  async #deliverTarget(to) {
    const delivered = [];
    while (!this.runner?.stopped) {
      const record = this.records[to];
      if (!record || record.state === 'ended' || record.readOnlyHold || record.compute || this.closing.has(to)) break;

      if (record.state === 'waiting') {
        const next = await this.change((hobkins, state) => {
          const current = hobkins[to];
          const [mail] = Object.values(state.hobkinMail ?? {}).filter(item => item.to === to).sort((a, b) => a.n - b.n);
          if (current?.state !== 'waiting' || current.readOnlyHold || current.compute || !mail || this.runner?.stopped || this.sending.has(to)) return null;
          delete state.hobkinMail[mail.id];
          if (!current.promptFrozen) {
            current.promptFrozen = this.memoryPrompts.get(to)?.peekFrozen() ?? this.#capturePromptFreeze(current);
          }
          // Replies and handoffs follow this message's origin, including mail queued before an upgrade.
          Object.assign(current, { state: 'working', turns: current.turns + 1, run: turnRunId(to, current.turns + 1), waiting: null, count: mail.count });
          if (current.titleBy === 'none') Object.assign(current, { title: madeTitle(mail.text) || current.title, titleBy: 'message' });
          return { record: current, mail };
        });
        if (!next) break;
        const item = { ...next, started: true, steered: false, run: next.record.run };
        this.#recordOutcome(next.mail.id, item);
        this.startTurn(next.record, next.mail.text, next.mail.from);
        delivered.push(item);
        // Any remaining messages wait until the new turn registers `onReady` or finishes.
        break;
      }

      if (!this.canSteer(record)) break;
      const [mail] = Object.values(this.mail).filter(item => item.to === to).sort((a, b) => a.n - b.n);
      if (!mail) break;
      const runId = record.run;
      const inbox = this.readyRuns.get(runId);
      try {
        await this.runner.messageCheck(
          { scheduleId: turnSchedule(to), runId, message: messageBlock(mail.from, mail.text) },
          { durable: true, maxLength: MAX_MESSAGE_BYTES },
        );
      } catch (error) {
        if (this.readyRuns.get(runId) === inbox) this.readyRuns.delete(runId);
        // If the turn finished right as injection raced with it, re-check once so queued mail starts the next turn.
        if (/not running|has finished/.test(String(error?.message ?? '')) && this.records[to]?.state === 'waiting') continue;
        break;
      }
      // Remove from durable mail only once the active run accepted it, while holding the per-Hobkin lock so post-turn
      // delivery never replays the same message.
      await this.change((hobkins, state) => {
        if (!state.hobkinMail?.[mail.id]) return;
        delete state.hobkinMail[mail.id];
        // The turn may have finished during send. Keep the sender on the accepting run,
        // never in the user's steering notes or on a newer turn.
        const run = state.runs[runId];
        if (run?.hobkin?.id !== to || !hobkins[to]) return;
        const message = { id: mail.id, from: mail.from, text: mail.text, at: Date.parse(mail.at) };
        run.incoming = [...(run.incoming ?? []), message];
        hobkins[to].lastIncoming = mail.id;
      });
      const item = { record, mail, started: false, steered: true, run: runId };
      this.#recordOutcome(mail.id, item);
      delivered.push(item);
    }
    return delivered;
  }

  /**
   * Delivers waiting messages to durable Hobkins, oldest first: a waiting Hobkin starts its next turn with the oldest
   * one, while a working Hobkin whose runner exposes a ready mid-turn channel receives each message in flight framed
   * as `<hobkin-message>`. Runners without mid-turn injection keep messages queued until the turn ends.
   */
  async deliver(only) {
    if (this.runner?.stopped) return [];
    const targets = [...new Set(Object.values(this.mail).map(mail => mail.to))]
      .filter(to => to !== 'main' && (only === undefined || to === only)
        && (this.records[to]?.state === 'waiting' || this.canSteer(this.records[to]) || this.delivering.has(to)));
    const delivered = [];
    for (const to of targets) {
      delivered.push(...await this.#serializeDelivery(to, () => this.#deliverTarget(to)));
    }
    return delivered;
  }

  /**
   * Messages waiting for the main agent, oldest first, as many as one wake holds, each with how to answer its sender.
   * The wake is measured as it is sent, escapes and all. One message always fits, since it is at most `TELL_MAX`
   * characters, so the oldest one is never held back by its size and the rest follow in the next wakes.
   */
  forMain() {
    const waiting = Object.values(this.mail).filter(mail => mail.to === 'main').sort((a, b) => a.n - b.n);
    // The folder its sender works in goes with each, so the main agent never takes one project's Hobkin for another's.
    const folderOf = from => (from.kind === 'hobkin' && this.records[from.id]?.cwd ? { cwd: this.records[from.id].cwd } : {});
    const taken = [];
    for (const mail of waiting) {
      const next = { id: mail.id, from: senderId(mail.from), title: senderTitle(mail.from), ...folderOf(mail.from), text: mail.text, at: mail.at, count: mail.count };
      if (taken.length && Buffer.byteLength(messagesBrief([...taken, next])) > MAX_MESSAGE_BYTES) break;
      taken.push(next);
    }
    return taken;
  }

  /** The main agent took them, so they are delivered and leave the store. */
  heardByMain(messages) {
    return this.change((_, state) => {
      for (const { id } of messages) delete state.hobkinMail?.[id];
    });
  }

  /**
   * The durable Hobkin whose turn runs with this token, `{ id, title }`, or null: a token no turn holds, or a Hobkin that
   * has ended. The run also identifies the particular turn, even when the shell token is reused. The client's host names who asks with it, as `hobkin review` reaches it (086-review-rework).
   */
  turnOf(token) {
    const turn = typeof token === 'string' ? this.tokens.get(token) : undefined;
    const record = turn && this.records[turn.id];
    if (!record || record.state !== 'working' || record.run !== turn.run) return null;
    return { id: record.id, title: record.title, run: turn.run };
  }

  /**
   * What `hobkin tell` asked from a turn's shell, each answered once. The sender is the turn its token names, never
   * anything the request says about itself. Words for the phone wait on Apple, and nothing else waits with them.
   */
  async takeTells() {
    for (const { id, request } of takeTellRequests(this.root)) {
      const answered = this.#answerTell(id, request);
      if (request?.to !== 'phone') await answered;
    }
  }

  async #answerTell(id, request) {
    let answer;
    try {
      answer = { ok: true, value: await this.fromTurn(request) };
    } catch (error) {
      answer = { ok: false, error: String(error?.message ?? error) };
    }
    try {
      answerTell(this.root, id, answer);
    } catch {
      // The command then says Hobkin did not answer.
    }
  }

  async fromTurn(request) {
    const turn = typeof request?.token === 'string' ? this.tokens.get(request.token) : undefined;
    const record = turn && this.records[turn.id];
    if (!record || record.state === 'ended') throw Error(NOT_A_TURN);
    if (request.to === undefined) return { hobkins: await this.reachFrom(turn.id) };
    if (request.to === 'phone') {
      if (!this.phone) throw Error(NO_PHONE);
      return { to: 'phone', note: await this.phone.tell({ id: turn.id, title: record.title }, request.text) };
    }
    // Very old records have no origin. Keep one stable for the running turn.
    const origin = record.count ?? `turn:${turn.run}`;
    const sent = await this.send({ kind: 'hobkin', id: turn.id, title: record.title }, origin, request.to, request.text);
    const arrives = sent.to === 'main'
      ? (this.runtime.mainFree ? 'The main Hobkin hears it now, in a turn of its own.' : 'The main Hobkin is busy, so it hears it as soon as its turn ends.')
      : sent.started
        ? 'It started a turn there now.'
        : sent.steered
          ? 'It is working, so this reached the turn in flight.'
          : 'It is working, so this starts its next turn as soon as the one in flight ends.';
    return { sent: true, to: sent.to, title: sent.title, note: `${arrives} Nothing waits for an answer: one, if it comes, reaches your turn or starts the next.` };
  }

  /**
   * What `hobkin memory` asked from a turn's shell (057-shared-memory), each answered once as the Hobkin its token
   * names, with private memories, while that turn runs. The folder is looked in only once a command has made it.
   */
  takeMemoryRequests() {
    if (!existsSync(join(this.root, 'runtime', MEMORY_REQUESTS))) return;
    for (const { id, request } of takeRequests(this.root, MEMORY_REQUESTS)) {
      let answer;
      try {
        const turn = typeof request?.token === 'string' ? this.tokens.get(request.token) : undefined;
        const record = turn && this.records[turn.id];
        if (!record || record.state === 'ended') throw Error(NOT_A_MEMORY_TURN);
        const allowPrivate = record.privateMemories !== false && turn.privateMemories !== false && request?.private !== false;
        const nowMs = new Date(this.now()).getTime();
        const handler = allowPrivate
          ? this.memoryKeeper({ kind: 'hobkin', id: record.id, ...(record.title ? { title: record.title } : {}) })
          : memoryHandler(this.root, { kind: 'run', id: record.id, ...(record.title ? { title: record.title } : {}) }, { now: () => nowMs });
        answer = { ok: true, value: answerMemoryRequest(this.root, handler, request, { now: nowMs, private: allowPrivate }) };
      } catch (error) {
        answer = { ok: false, error: String(error?.message ?? error) };
      }
      try {
        answerRequest(this.root, MEMORY_REQUESTS, id, answer);
      } catch {
        // The command then says Hobkin did not answer.
      }
    }
  }

  /** Each tick: what `hobkin tell` and `hobkin memory` asked, then messages for durable Hobkins that wait. Trouble costs this tick only. */
  async tick() {
    try {
      await this.reconcileCompute();
      await this.takeTells();
      this.takeMemoryRequests();
      await this.deliver();
    } catch {
      // Nothing is taken from the store before it is delivered, so the next tick looks again.
    }
  }

  async reconcileCompute() {
    const remote = Object.values(this.records).filter(record => record.compute?.machine && record.run && !this.macTurns.has(record.run));
    if (!remote.length) return;
    const state = await (this.runtime.document?.() ?? this.runtime.state());
    for (const record of remote) {
      const run = state.runs[record.run];
      if (!run) continue;
      if (run.status !== 'running') { await this.finishTurn(record.id, run.id, run); continue; }
      if (record.compute.nativeMac) {
        if (this.macTurns.has(run.id) || this.runner.stopped || this.canDispatchWindowGrant?.() !== true) continue;
        const controller = new AbortController();
        const work = dispatchMac(this, record, run, controller).then(async result => {
          if (this.runtime.closing || this.runner.stopped || this.canDispatchWindowGrant?.() !== true) return;
          const ended = await this.runtime.finish(run.id, result);
          if (ended) await this.finishTurn(record.id, run.id, ended);
        }).finally(() => this.macTurns.delete(run.id));
        this.macTurns.set(run.id, { controller, work });
        // Retry only the stored receipt on the next reconciliation if the store failed to commit it.
        void work.catch(() => {});
        continue;
      }
      let result;
      try {
        // Serialize the initial queue write against Stop. After a crash an existing (even archived) job wins;
        // once submitted, a missing receipt can never be permission to submit this turn again.
        if (run.poolChatSubmitted) result = chatResult(chatJob(this.root, record, run));
        else result = await this.runtime.change(currentState => {
          const current = currentState.runs[run.id];
          if (current.status !== 'running') return null;
          const job = chatJob(this.root, currentState.hobkins[record.id], current);
          if (job.id) current.poolChatSubmitted = true;
          return chatResult(job);
        });
      } catch (error) {
        result = { status: 'failed', error: String(error.message ?? error), cost: null };
      }
      if (result) {
        const ended = await this.runtime.finish(run.id, result);
        if (ended) await this.finishTurn(record.id, run.id, ended);
      }
    }
  }

  async stopOnCompute(id, runId, generation, check) {
    const result = await this.runtime.change(state => {
      const record = live(state, id);
      if (!record.compute?.machine || !runId || record.run !== runId || generation !== undefined && this.lifecycleAgent(record)?.generation !== generation) throw Error('That external turn is no longer working.');
      if (check) {
        checkChatStop(this.root, record, state.runs[runId]);
        check(record);
      }
      stopChat(this.root, record, state.runs[runId]);
      return { pending: true };
    });
    this.macTurns.get(runId)?.controller.abort();
    return result;
  }

  /** Resolves once every turn that has ended has its record updated. */
  idle() {
    return Promise.all([...this.ending.values(), ...Array.from(this.macTurns.values(), turn => turn.work)]);
  }

  /** Hobkin is closing, so every process kept for a Hobkin's next turn closes. Resolves once they have exited. */
  closeKept() {
    for (const turn of this.macTurns.values()) turn.controller.abort();
    return Promise.all([...Object.values(this.records).map(record => closeKept(record.sessionFile)),
      ...Array.from(this.macTurns.values(), turn => turn.work.catch(() => {}))]);
  }
}
