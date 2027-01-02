import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readVersioned } from './file-version.mjs';
import { efforts, validateBinding } from './schedules.mjs';
import { teamControlChannel } from './team-control.mjs';
import { AGY_APPROVAL_ENV, agyApprovalRelay } from './teams-agy-approval.mjs';
import { piCommand, piEnvironment } from './launcher.mjs';
import { launcherFilterArgs } from './launcher-profile.mjs';
import { keptEffort } from './model-settings.mjs';
import { astraExtension, observedBinding, persistentFailure, piSelection } from './astra-persistent-extension.mjs';
import { extensionArguments, extensionPaths, LEFT_OUT_FOR_HOBKINS_OWN, LEFT_OUT_OF_DURABLE_CHAT, LEFT_OUT_WITH_MEMORIES } from './pi-extensions.mjs';
import { FORCE_AT_PERCENT } from './compaction.mjs';
import { compactionLog } from './pi-compaction.mjs';
import { providerExtensionBinding } from './provider-extensions.mjs';
import { clean, startRpcProcess } from './rpc-process.mjs';
import { redactSecrets } from './feedback/draft.mjs';
import { createTurnMetrics } from './turn-metrics.mjs';
import { googleAiUltraAllowance, isRoutineAttempt, quotaWait, routineAttempt } from './routine-failure.mjs';
import { quotaSignal } from './quota-signal.mjs';
import { BRIDGE, serveBridge, serveBridgeParsed } from './bridge.mjs';
import { ownedParentExtension } from './owned-agent-parent-extension.mjs';
import { createOwnedAgentSessionTool } from './owned-agent-tool.mjs';
import { assertPromptBytes, promptByteLimit } from './prompt-bounds.mjs';
import { recordEvent } from './events.mjs';
import { promptFactsIn } from './work/usage.mjs';
import { agentsOut, defaultTeamsDir } from './teams-agents.mjs';
import { AGENTS_ENVIRONMENT } from './agent-directions-extension.mjs';
import { codeToolGuardExtension, crashedInCodeTool } from './code-tool-crash.mjs';
import { handshakeRetryExtension, isHandshakeFailure } from './handshake-retry-extension.mjs';
import { folderChangesExtension } from './folder-changes-extension.mjs';
import { askedWait, MOST_WAITS, PI_WAIT_TOOLS, piWaitNote, stoppedMidStep, WAITING } from './run-waits.mjs';
import { waitExtension } from './wait-extension.mjs';
import { doneExtension } from './done-extension.mjs';
import { quietExtension } from './quiet-extension.mjs';
import { scheduleExtension } from './schedule-extension.mjs';
import { agentScheduleTools, SCHEDULE_TOOLS } from './schedule-tools.mjs';
import { memoryExtension } from './memory-extension.mjs';
import { memoryKeeperExtension } from './memory-keeper-extension.mjs';
import { MEMORY_TOOLS, memoryTools } from './memory-tools.mjs';
import { integrationExtension } from './integration-extension.mjs';
import { cacheNoticeExtension } from './cache-notice.mjs';
import { loadSkillExtension } from './load-skill.mjs';
import { toolLoadingExtension } from './tool-loading.mjs';
import { skillArguments } from './skills-extension.mjs';
import { outwardGuardExtension, RUN_KIND_ENV } from './outward-guard-extension.mjs';
import { integrationEnvironment, serveIntegration, serveIntegrationParsed } from './integrations.mjs';
import { CONTEXT_EVENT, piCompactionSettings, piContextMeter } from './context-meter.mjs';
import { BUILD_PULSE_ENV, buildPulseExtension } from './build-pulse-extension.mjs';
import { nativeBrowserEnabled } from './config.mjs';
import { buildDirectionsOf } from './work/build-directions.mjs';
import { applyBrowserPrompt } from './browser-prompt.mjs';

const workPurposes = ['work-discover', 'work-look', 'work-do'];
// A durable Hobkin's turn works like a delegated job, with its own directions in place of a check's.
// A goal's runs keep the purpose of the code runs, so tools, skills and limits are the same, and read their own prompt in its place.
const goalPrompts = { 'work-look': 'work-goal-look', 'work-do': 'work-goal-do' };

/** The prompt a work run reads: its purpose's own, or the goal prompt that stands in for that purpose. Null for any other prompt asked for. */
function workPromptOf({ purpose, workPrompt }) {
  if (workPrompt === undefined) return purpose;

  const standsInForPurpose = goalPrompts[purpose] === workPrompt;
  return standsInForPurpose ? workPrompt : null;
}
const usesTools = purpose => purpose === undefined || purpose === 'compatibility-check' || purpose === 'durable' || purpose === 'voice-companion' || purpose === 'dream-apply' || workPurposes.includes(purpose);
const promptCache = new Map();
const prompt = name => {
  const file = fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));
  return readVersioned(promptCache, file, () => readFileSync(file, 'utf8'), 32);
};
/** What a background check is told, with native browser guidance only when opted in. */
export const backgroundDirections = ({ nativeBrowser = false } = {}) =>
  applyBrowserPrompt(prompt('background'), 'background', nativeBrowser);
/**
 * A build's own directions when its request names their parts, which only a do run on a code project may (097-build-pulse).
 * Null for every other run, which reads the two prompts it always has.
 */
function buildDirections({ purpose, workPrompt, buildParts }, nativeBrowser) {
  if (buildParts === undefined) return null;
  if (workPromptOf({ purpose, workPrompt }) !== 'work-do') throw Error('Only a build takes build parts.');
  return buildDirectionsOf(buildParts, { nativeBrowser });
}
const forSomeRuns = /^<!-- for: (.+) -->\n([\s\S]*?)^<!-- \/for -->\n/gm;
/**
 * A work prompt as one run reads it. A section between `<!-- for: … -->` and `<!-- /for -->` is for the kinds of item, or
 * the focuses of a look, it names, so a run that says what it is about (`workAbout`) gets its own and no other's. A run
 * that does not say reads them all (103-lean-start).
 */
export const workPrompt = (name, about) => prompt(name).replace(forSomeRuns, (_marked, kinds, section) =>
  (about === undefined || kinds.split(', ').some(kind => about.includes(kind)) ? section : ''));
/** What a work run is told, for a harness that cannot take it as a system prompt. */
export const workDirections = (purpose, { nativeBrowser = false, buildParts, workAbout } = {}) =>
  buildDirections({ purpose, buildParts }, nativeBrowser) ?? `${backgroundDirections({ nativeBrowser })}\n${workPrompt(purpose, workAbout)}`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validCost = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
// Pi repeats tool results in several events and again in `agent_end`. Bound skipped bytes between
// completed assistant messages and settlement, not across an entire run or the lifetime of a kept Pi.
const MAX_KEPT_RECORD_BYTES = 1048576;
const MAX_LEFT_OUT_BYTES = 268435456;
const completionGroup = Symbol('completion group');
// While teams' files list agents out for an idle lead, they are read again this often, so one that stops beating
// without a report lets the run go once teams' own heartbeat staleness has passed.
const TEAMS_CHECK_MS = 15000;
// Pi answers an extension's command as handled once the command has run, and an agent the command starts with
// `sendUserMessage` begins just after (080-autoresearch). A durable turn waits this long for it before it ends as the
// command's own.
const COMMAND_GRACE_MS = 2000;
// What a command told the user, kept for the turn's reply: enough for `/autoresearch help`, never a whole log.
const MOST_COMMAND_NOTICES = 8;
const MOST_NOTICE_CHARS = 4000;
const dialogMethods = new Set(['select', 'confirm', 'input', 'editor']);
// A grouped swarm suppresses member reports and answers through wakes. Its first wake lets go of it here; a group that
// wakes once per report still holds the run through teams' files (`finishUnlessOut`) while a member is out.
const agentsStarted = ({ toolName, isError, result }) => {
  const details = result?.details;
  if (isError || !details) return [];
  if (toolName === 'spawn_agent') return [details.name];
  if (toolName !== 'spawn_swarm_agents') return [];
  const names = (details.spawned ?? []).map(agent => agent.name);
  return details.completionGroup && names.length ? [completionGroup] : names;
};
const MAX_BRIDGE_BYTES = 1048576;
const SCHEDULE_TOOL_SET = new Set(SCHEDULE_TOOLS);
const MEMORY_TOOL_SET = new Set(MEMORY_TOOLS);
const INTEGRATION_OPS = new Set(['integration_tool', 'tool_before', 'tool_after']);

function parseBridgePayload(placeholder) {
  if (typeof placeholder !== 'string' || Buffer.byteLength(placeholder) > MAX_BRIDGE_BYTES) return null;
  try {
    return JSON.parse(placeholder);
  } catch {
    return null;
  }
}
/** A launcher's Pi finds its own extensions, so Hobkin names none for a run started through it (`namingExtensions`). */
const launcherFindsExtensions = request => request.launcher !== undefined && request.extensions === undefined;
/**
 * A job that lives until its agent says it is done (072-jobs-live-until-done): one asked to, that was given `hobkin_done`,
 * by name or beside a launcher's own extensions (`launcherExtensions`).
 */
const livesUntilDone = request => request.untilDone === true
  && (request.extensions?.includes(doneExtension) === true || launcherFindsExtensions(request));
/**
 * A run started through a launcher still gets Hobkin's own tools it needs, beside the launcher's extensions and never in
 * place of them: `load_skill`, first, so the skills it offers are loaded by name as in a run without a launcher
 * (070-load-skill), the guard against Pi's code tool crash (`code-tool-crash.mjs`), `hobkin_done` for a job that lives
 * until it is done, so it does not end when a turn that asks ends (072-jobs-live-until-done), the schedule tools for
 * one that keeps schedules, so a durable Hobkin or a `hobkin session` run schedules the same way with a launcher as
 * without one (056-agent-schedules), and the loading of rarely used tools on demand (103-lean-start).
 */
function launcherExtensions(request) {
  if (!launcherFindsExtensions(request)) return [];

  const hobkinsOwn = [
    loadSkillExtension,
    codeToolGuardExtension,
    handshakeRetryExtension,
    cacheNoticeExtension,
    ...(request.hasIntegrations === true ? [integrationExtension] : []),
    ...(request.untilDone === true ? [doneExtension] : []),
    ...(request.schedules === true ? [scheduleExtension] : []),
    folderChangesExtension,
    toolLoadingExtension,
  ];
  return hobkinsOwn.flatMap(path => ['--extension', path]);
}
/**
 * The tools a run through a launcher leaves out, as the user lists them for its kind of agent (`launcher-profile.mjs`).
 * A run with no launcher names its extensions instead, and a run with no tools or a compatibility check leaves out none.
 */
function launcherTools(request) {
  if (!request.launcher || !usesTools(request.purpose) || request.purpose === 'compatibility-check') return [];
  return launcherFilterArgs(outwardRunKind(request), request.launcherExcludeTools);
}
// The extension a run loads for Hobkin's memories, by what its request asks: a run reads and suggests, a durable
// Hobkin's turn reads and remembers (057-shared-memory).
const MEMORY_EXTENSIONS = { run: memoryExtension, keeper: memoryKeeperExtension };
// A run that waits on its schedules is started again once more this long after the last of them ends, should nothing
// have woken it by then (056-agent-schedules).
const SCHEDULES_GRACE_MS = 5 * 60000;
/** An extension's words for the user, as a turn's reply keeps them. */
const extensionWords = text => clean(text).slice(0, MOST_NOTICE_CHARS).trim();
/** A turn that an extension's command answered says what the command told the user, or that Pi ran it. */
const commandReply = (notices, prompt) => notices.join('\n\n') || `Pi ran ${prompt.trim().split(/\s/, 1)[0]}.`;
/** A turn whose extension stopped its own run says what the extension told the user, or its widget's words, or the agent's. */
const ownStopReply = (notices, widget, said) => notices.join('\n\n') || widget || said || 'An extension stopped the run.';
/** Whether `begun` settles within `ms`, with no timer left once it has. */
async function settlesWithin(begun, ms) {
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, ms, false); });
  try {
    return await Promise.race([begun, late]);
  } finally {
    clearTimeout(timer);
  }
}
/** The tools an assistant reply called, by name. */
const toolCallNames = message => (Array.isArray(message?.content) ? message.content : [])
  .filter(part => part?.type === 'toolCall' && typeof part.name === 'string').map(part => part.name);

// Only a narrow, unqualified promise is worth reconsidering. This is not an authorization or task classifier.
// Ambiguous acknowledgements, questions, conditions, stops and status reports retain their ordinary idle behavior.
const workerPauseReason = text => /[?]|\b(?:if|unless|until|once|after|when|before|wait|waiting|blocked|unable|cannot|can['’]t|need|approval|permission|confirm|stop|pause|schedule|scheduled|later|tomorrow)\b/i.test(text);
const workerPromise = text => /^(?:(?:ok(?:ay)?|approved|sure|understood|got it|yes)[.!,:]\s*)?(?:I(?:['’]ll| will)|I am going to|I['’]m going to)\s+(?:now\s+)?(?:implement|fix|check|inspect|read|review|investigate|write|update|change|test|verify|run|build|create|do|start|proceed|look into|work on|keep\b[^.!?\n]{1,100}\b(?:small|local|scoped|focused))\b/i.test(text.trim());

export function buildInvocation(request, root) {
  const maxPromptBytes = promptByteLimit();
  if (request.harness !== 'pi') throw Error('Execution requires an explicit Pi binding.');
  const selection = piSelection(request);
  validateBinding({ harness: request.harness, ...selection });
  // A request to start a conversation's process ahead of its turn (`warm`) has no words yet.
  const warm = request.warm === true;
  if (!uuid.test(request.id) || !isAbsolute(request.cwd ?? '')
    || (!warm && (typeof request.prompt !== 'string' || !request.prompt.trim()))) {
    throw Error('Invalid harness request identity, cwd or bounded prompt.');
  }
  if (!warm) assertPromptBytes(request.prompt, maxPromptBytes, 'harness prompt');
  if (request.purpose !== undefined && !['migration-repair', 'reflection', 'compatibility-check', 'humanizer', 'short-report', 'conference-report', 'conference-facilitator', 'catch-up', 'dream', 'dream-step', 'dream-apply', 'durable', 'voice-companion', ...workPurposes].includes(request.purpose)) {
    throw Error('Unsupported harness purpose.');
  }
  if (workPromptOf(request) === null) throw Error('Unsupported work prompt.');
  if (request.workAbout !== undefined && !(Array.isArray(request.workAbout) && request.workAbout.every(kind => typeof kind === 'string'))) {
    throw Error('Invalid work run kinds.');
  }
  const durable = request.purpose === 'durable';
  if (warm && !durable) throw Error('Only a durable conversation starts its process ahead of a turn.');
  const companion = request.purpose === 'voice-companion';
  if ((durable || companion) && request.directions !== undefined && (typeof request.directions !== 'string' || !request.directions.trim())) {
    throw Error(`Invalid ${request.purpose} directions.`);
  }
  const isWork = workPurposes.includes(request.purpose);
  const conferenceTurn = request.conferenceTurn === true;
  const noTools = conferenceTurn || !usesTools(request.purpose);
  const lives = livesUntilDone(request);
  if (lives && request.purpose !== undefined) throw Error('Only a job of its own lives until it is done.');
  const nativeBrowser = Boolean(root && nativeBrowserEnabled(root));
  // A build in the `pulse` arm reads its own parts in place of both prompts (097-build-pulse).
  const build = buildDirections(request, nativeBrowser);
  // A living job reads its own short prompt (072-jobs-live-until-done), never the routines' one.
  const system = durable
    ? request.directions ?? applyBrowserPrompt(prompt('durable'), 'durable', nativeBrowser)
    : lives
      ? applyBrowserPrompt(prompt('session-job'), 'session-job', nativeBrowser)
      : isWork || request.purpose === undefined
        ? build ?? applyBrowserPrompt(prompt('background'), 'background', nativeBrowser)
        : companion ? request.directions ?? 'Perform a read-only lookup and give a concise spoken answer.'
          // The facilitator has no prompt file: the room sends its directions with each request.
          : request.purpose === 'conference-facilitator' && typeof request.directions === 'string' && request.directions.trim()
            ? request.directions
            : request.purpose === 'humanizer'
              ? prompt('humanizer-report')
              : prompt(request.purpose);
  if (!isAbsolute(request.sessionFile ?? '')) throw Error('Pi requires an explicit job session file.');
  // The companion adds the home's skill picks without suppressing normal Pi/launcher skill discovery.
  const skills = noTools ? [] : skillArguments(root);
  const args = [
    '--mode', 'rpc',
    '--session', request.sessionFile,
    '--thinking', selection.effort,
    // Tool-enabled jobs keep Pi's normal prompt, tool guidance and extension guidelines.
    ...(noTools ? [
      '--no-tools',
      // Some managed Pi installations load required extensions and refuse --no-extensions.
      ...(request.launcher?.managedExtensions ? [] : ['--no-extensions']),
      '--no-skills', '--no-prompt-templates', '--no-themes',
      '--no-context-files', '--no-approve',
      '--system-prompt', system,
    ] : [
      ...extensionArguments(request.extensions), ...launcherExtensions(request), ...(durable && request.ownedParent === true ? ['--extension', ownedParentExtension] : []), ...launcherTools(request), ...(companion ? skills.filter(arg => arg !== '--no-skills') : skills), '--append-system-prompt', system,
      // Work and voice lookups keep the launcher's normal project-trust decision.
      ...(isWork || companion ? [] : ['--approve']),
    ]),
    ...(isWork && !build ? ['--append-system-prompt', workPrompt(workPromptOf(request), request.workAbout)] : []),
    ...(lives && request.humanFacingWriting ? ['--append-system-prompt', request.humanFacingWriting] : []),
  ];
  if (!request.launcher) args.push(...providerExtensionBinding(request.providerExtensions, request.model, noTools ? [] : request.extensions).args);
  // A durable turn can switch into Persistent on its next call, even when it started on another model.
  if (durable && !request.launcher && !conferenceTurn) args.push('--extension', astraExtension);
  if (selection.model) args.push('--model', selection.model);
  return piCommand(request.launcher, args, { activity: !noTools });
}

/**
 * A job that loads tools gets its extensions named up front, so Pi leaves out what Hobkin does not use. Its Pi also
 * loads `load_skill` (`load-skill-extension.mjs`, 070-load-skill) ahead of the rest, so an extension that sets the
 * whole prompt keeps the list of skills it words, and Hobkin's guard against the code tool crash (`code-tool-crash.mjs`).
 * `tool-loading-extension.mjs` comes last, so it sees every tool the others add: the ones a conversation does not need
 * from its first word wait until they are asked for (103-lean-start).
 * It loads the outward guard, which watches and blocks nothing (`outward-guard-extension.mjs`, 075-chief-of-staff S17).
 * A job that lives until its agent says it is done (`untilDone` on its request) gets `hobkin_done` (`done-extension.mjs`,
 * 072-jobs-live-until-done), and one that keeps schedules (`schedules` on its request) gets `hobkin_schedule` and
 * `hobkin_schedules` (`schedule-extension.mjs`) in place of the Pi scheduler, whose timers would live only in this
 * process (056-agent-schedules). One that reads Hobkin's memories (`memories` on its request: `run`
 * or `keeper`) gets their tools (057-shared-memory). One that integrations offer tools to (`options.integrations.offer`)
 * gets them, with its offer in its environment (`integration-extension.mjs`, 065-integration-drops). A build (`buildPulse` on its
 * request) gets the pulse, which watches its tool calls and blocks none (`build-pulse-extension.mjs`, 097-build-pulse).
 */
export const namingExtensions = run => async (request, options) => {
  if (request.launcher || !usesTools(request.purpose) || request.conferenceTurn === true) return run(request, options);
  const asked = Date.now();
  const schedules = request.schedules === true;
  const memories = Object.hasOwn(MEMORY_EXTENSIONS, request.memories ?? '') ? MEMORY_EXTENSIONS[request.memories] : null;
  const offer = options?.integrations?.offer;
  const leaveOut = [
    ...LEFT_OUT_FOR_HOBKINS_OWN, ...(request.purpose === 'durable' ? LEFT_OUT_OF_DURABLE_CHAT : []),
    ...(schedules ? ['pi-scheduler'] : []), ...(memories ? LEFT_OUT_WITH_MEMORIES : []),
  ];
  // A build's run is watched by the pulse, which reads its record's path from the environment (097-build-pulse).
  const pulse = typeof request.buildPulse === 'string' && request.buildPulse ? request.buildPulse : null;
  const extensions = [loadSkillExtension, ...await extensionPaths(request.cwd, { leaveOut }), codeToolGuardExtension, handshakeRetryExtension, outwardGuardExtension, cacheNoticeExtension,
    ...(pulse ? [buildPulseExtension] : []),
    ...(request.untilDone === true ? [doneExtension] : []), ...(request.quietCheck === true ? [quietExtension] : []), ...(schedules ? [scheduleExtension] : []), ...(memories ? [memories] : []),
    ...(offer ? [integrationExtension] : []), folderChangesExtension, toolLoadingExtension];
  // Naming them comes before the process starts, so the turn's stages show how long it took.
  const turn = { since: asked, origin: 'run', ...options?.turn, marks: { ...options?.turn?.marks, resolved: Date.now() } };
  const env = { ...request.env, [RUN_KIND_ENV]: outwardRunKind(request), ...(pulse ? { [BUILD_PULSE_ENV]: pulse } : {}), ...(offer ? integrationEnvironment(offer) : {}) };
  return run({ ...request, extensions, env }, { ...options, turn });
};

/** The kind of run the outward guard records each outward call under (075-chief-of-staff S17). A session job is the run that lives until it is done. */
function outwardRunKind({ purpose, untilDone }) {
  if (purpose === 'durable' || purpose === 'voice-companion') return 'durable';
  if (workPurposes.includes(purpose)) return 'work';
  if (untilDone === true) return 'session';
  return 'routine';
}

// A durable Hobkin's Pi process stays up after a turn that ended well, so the next turn of that conversation only prompts
// it. Each is kept by its conversation file, and goes after this long without a turn or when more are kept than this.
const KEPT_IDLE_MS = 600000;
const MOST_KEPT = 4;
const keptProcesses = new Map();
// Kept processes still exiting, by conversation file, so a new one for that file starts only once the old one is gone.
const closingProcesses = new Map();
// Processes being started ahead of a turn (`startAhead`), by conversation file: when each is settled, and how to stop it.
const startingAhead = new Map();
// One that has not answered by then is closed. Nobody waits on it, so nothing else would end it.
const START_AHEAD_LIMIT_MS = 60000;

/** Records that come while no turn holds a kept process reach no turn, and a dialog is declined as it is in a turn. */
const between = child => record => {
  if (record.type === 'extension_ui_request' && dialogMethods.has(record.method)) child.send({ type: 'extension_ui_response', id: record.id, cancelled: true });
};

/** Whether a kept process is one this request can use: started with exactly this, and still up. */
const usable = (kept, key) => kept?.key === key && !kept.child.failure && !kept.child.exited;

/**
 * Starts a Pi process whose records and failures go to `lane`, which whoever holds the process fills in: a turn while
 * it runs, and `between` while the process is kept.
 */
function startOnLane(lane, { invocation, cwd, env, startProcess, spawnProcess, maxOutputBytes }) {
  const controls = env.PI_TEAMS_PARENT_CONTROLS === '1' && teamControlChannel(record => child.send(record));
  const child = startProcess({
    ...invocation,
    cwd,
    env,
    spawnProcess,
    maxRecordBytes: maxOutputBytes,
    maxKeptBytes: Math.min(maxOutputBytes, MAX_KEPT_RECORD_BYTES),
    isOutputBoundary: record => record.type === 'agent_settled' || (record.type === 'message_end' && record.message?.role === 'assistant'),
    onRecord: record => { if (!controls || !controls.accept(record)) lane.accept(record); },
    onFail: error => lane.fail(error),
  });
  if (controls) child.subagent = controls.act;
  child.closed.then(({ error }) => { if (controls) controls.close(); lane.fail(error); });
  return child;
}

/** Closes the process kept for this conversation file now, if one is kept. The promise is for its exit, or that of one closed before. */
function closeNow(sessionFile) {
  const kept = keptProcesses.get(sessionFile);
  if (kept) {
    keptProcesses.delete(sessionFile);
    clearTimeout(kept.timer);
    kept.child.terminate();
    const closed = kept.child.closed.then(() => {
      if (closingProcesses.get(sessionFile) === closed) closingProcesses.delete(sessionFile);
    });
    closingProcesses.set(sessionFile, closed);
  }
  return closingProcesses.get(sessionFile);
}

/**
 * Closes the process kept for this conversation file, if one is kept, and stops one still starting ahead of a turn.
 * It resolves once that process, or one closed before, has exited.
 */
export async function closeKept(sessionFile) {
  const starting = startingAhead.get(sessionFile);
  if (starting) {
    starting.stop();
    await starting.settled;
  }
  await closeNow(sessionFile);
}

/**
 * The kept process a turn takes: one started with exactly what this turn would start its own with. One still starting
 * ahead is waited for. Any other kept for the conversation has exited before this resolves, so two processes never
 * share the file. A process a turn holds is never kept.
 */
async function takeKept(sessionFile, key, onReplaced) {
  await startingAhead.get(sessionFile)?.settled;
  const kept = keptProcesses.get(sessionFile);
  if (usable(kept, key)) {
    keptProcesses.delete(sessionFile);
    clearTimeout(kept.timer);
    return kept;
  }
  if (kept && kept.key !== key) onReplaced?.(keptDifference(kept.key, key));
  await closeNow(sessionFile);
}

/**
 * What differs between what a kept process was started with and what a turn would start its own with, so a process
 * that is replaced on every turn can be explained: the flags whose arguments changed and the names of the environment
 * variables that changed, never a value.
 */
export function keptDifference(keptKey, wantedKey) {
  const [command, args, cwd, env] = JSON.parse(keptKey);
  const [wantedCommand, wantedArgs, wantedCwd, wantedEnv] = JSON.parse(wantedKey);
  // An argument is named by the flag before it, so a changed model reads as `--model`.
  const flagBefore = (list, at) => list.slice(0, at + 1).findLast(arg => String(arg).startsWith('--'));
  const flags = [];
  for (let at = 0; at < Math.max(args.length, wantedArgs.length); at++) {
    if (args[at] !== wantedArgs[at]) flags.push(flagBefore(wantedArgs, at) ?? flagBefore(args, at) ?? `#${at}`);
  }
  const names = new Set([...Object.keys(env), ...Object.keys(wantedEnv)]);
  return {
    command: command !== wantedCommand,
    cwd: cwd !== wantedCwd,
    args: [...new Set(flags)].slice(0, 20),
    env: [...names].filter(name => env[name] !== wantedEnv[name]).sort().slice(0, 40),
  };
}

/** Keeps a process after its turn. One that exits on its own is forgotten, and past the most kept the one idle longest goes. */
function keep(sessionFile, kept, idleMs) {
  Object.assign(kept.lane, { accept: between(kept.child), fail: () => {} });
  void closeNow(sessionFile);
  kept.timer = setTimeout(() => void closeNow(sessionFile), idleMs);
  kept.timer.unref();
  keptProcesses.set(sessionFile, kept);
  kept.child.closed.then(() => {
    if (keptProcesses.get(sessionFile) !== kept) return;
    keptProcesses.delete(sessionFile);
    clearTimeout(kept.timer);
  });
  if (keptProcesses.size > MOST_KEPT) void closeNow(keptProcesses.keys().next().value);
}

/**
 * A change to a working agent's model or thinking level, checked before anything is sent: a full provider/model, one of
 * Pi's thinking levels, or both. Answers with only what it names.
 */
export function bindingChange({ model, effort } = {}) {
  if (model === undefined && effort === undefined) throw Error('Say what to change: a model, a thinking level or both.');
  if (model !== undefined && (typeof model !== 'string' || !/^[^/\s-][^/\s]*\/\S+$/.test(model) || model.length > 200)) {
    throw Error('A Pi model is named as provider/model.');
  }
  if (effort !== undefined && effort !== 'persistent' && !efforts.pi.includes(effort)) throw Error(`A thinking level is one of ${efforts.pi.join(', ')}.`);
  return { ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
}

/** Pi's own setters for only what the change names, then what Pi holds now. Pi takes it from its next model call. */
async function changeOn(child, change, current, { purpose, launcher }) {
  let { model, effort } = bindingChange(change);
  const switching = effort === 'persistent' || current.effort === 'persistent';
  const target = { model: model ?? current.model, effort: effort ?? current.effort };
  if (switching) ({ model, effort } = piSelection({ ...target, purpose, launcher }));
  if (model !== undefined) {
    const slash = model.indexOf('/');
    await child.request('set_model', { provider: model.slice(0, slash), modelId: model.slice(slash + 1) });
  }
  if (effort !== undefined) await child.request('set_thinking_level', { level: effort });
  const held = observedBinding(await child.request('get_state'));
  if (switching && (held.model !== target.model || held.effort !== target.effort)) throw Error('Pi did not retain the requested Astra mode.');
  return held;
}

/**
 * What Pi offers this process's session as slash commands, as its `get_commands` lists them: extension commands, prompt
 * templates and skills (`skill:name`). Asking only reads; a command runs when its text is prompted.
 */
async function commandsOn(child) {
  return (await child.request('get_commands'))?.commands ?? [];
}

/**
 * The commands of a conversation that waits between turns, from the process kept for its next turn, or null when none
 * is kept. One still starting ahead of the turn is waited for. The process stays kept.
 */
export async function keptCommands(sessionFile) {
  await startingAhead.get(sessionFile)?.settled;
  const kept = keptProcesses.get(sessionFile);
  return kept ? commandsOn(kept.child) : null;
}

/**
 * Only before dispatch, while this turn owns Pi. A manual compact aborts a live run. Ask for current state only on
 * pressure (a warm process's original state may be stale). Pi's projection, not the last saved assistant or a flag,
 * decides after restart: a committed checkpoint has null usage until another response; an interrupted one is still full.
 */
async function recoverDurableContext(child, sessionId, reading, signal) {
  if (!reading?.auto || reading.tokens === null) return;
  const forceAt = Math.ceil(reading.window * FORCE_AT_PERCENT / 100);
  // Pi starts above its threshold; Hobkin forces at 95% even with a smaller configured reserve.
  const limit = reading.compactAt > 0 ? Math.min(forceAt, reading.compactAt + 1) : forceAt;
  if (reading.tokens < limit) return;

  const live = await child.request('get_state');
  if (live.sessionId !== sessionId || live.isStreaming !== false || live.isCompacting !== false || live.pendingMessageCount !== 0
    || live.autoCompactionEnabled === false) throw Error('Pi is not ready to compact this conversation. No prompt was submitted.');
  signal?.throwIfAborted();
  const result = await child.request('compact', { customInstructions: prompt('compaction') }).catch(() => null);
  if (typeof result?.firstKeptEntryId !== 'string' || !result.firstKeptEntryId || typeof result.summary !== 'string' || !result.summary.trim()
    || !Number.isSafeInteger(result.estimatedTokensAfter) || result.estimatedTokensAfter < 0 || result.estimatedTokensAfter >= limit) {
    throw Error('Pi could not confirm room after compaction. No prompt was submitted. Try again or switch to a larger context window.');
  }
}

/** The model a started process is on, once it is seen to hold the thinking level and the model that were asked for. */
function heldModel(request, state) {
  const { model, effort: observedEffort } = observedBinding(state);
  const effortHeld = workPurposes.includes(request.purpose) && !request.effortOverride
    ? keptEffort(state?.model, request.effort, state?.thinkingLevel)
    : observedEffort === request.effort;
  if (!state?.sessionId || !effortHeld) {
    throw Error(`Pi did not retain the requested effort (${request.effort}; effective: ${observedEffort ?? 'unknown'}); no prompt was submitted.`);
  }
  if (!model || (request.model?.includes('/') && request.model !== model)) {
    throw Error('Pi did not retain the requested model; no prompt was submitted.');
  }
  return model;
}

/** A kept process asked for again stays another idle time, and counts as the one used last. */
function keepAgain(sessionFile, kept, idleMs) {
  clearTimeout(kept.timer);
  kept.timer = setTimeout(() => void closeNow(sessionFile), idleMs);
  kept.timer.unref();
  keptProcesses.delete(sessionFile);
  keptProcesses.set(sessionFile, kept);
}

/**
 * Starts a durable conversation's process ahead of its next turn and keeps it, so that turn only prompts it
 * (`warm: true` on the request). One already kept with the same start is kept again, its idle time starting over and nothing
 * asked of it, and a second request while one
 * starts gets the first one's answer. A turn that comes while it starts waits for it (`takeKept`). The caller asks only
 * while no turn of the conversation runs.
 */
function startAhead(request, context) {
  const { sessionFile } = request;
  const already = startingAhead.get(sessionFile);
  if (already) return already.settled;

  const kept = keptProcesses.get(sessionFile);
  if (usable(kept, context.key)) {
    const model = heldModel(request, kept.state);
    const { effort: observedEffort } = observedBinding(kept.state);
    keepAgain(sessionFile, kept, context.keepIdleMs);
    return Promise.resolve({ ...context.result, status: 'warmed', sessionId: kept.state.sessionId, model, effort: observedEffort ?? undefined, effectiveEffort: observedEffort });
  }

  // `stop` reaches it wherever it has got to: before its process exists, or while that process is asked for its state.
  const starting = {
    stopped: false,
    child: undefined,
    stop() {
      this.stopped = true;
      this.child?.terminate();
    },
  };
  starting.settled = startAndKeep(request, context, starting).finally(() => {
    if (startingAhead.get(sessionFile) === starting) startingAhead.delete(sessionFile);
  });
  startingAhead.set(sessionFile, starting);
  return starting.settled;
}

/**
 * The work of `startAhead`: the process is started, checked as a turn checks its own, and kept. Nothing is asked of the
 * model. One that fails its start or its check, is stopped meanwhile or does not answer in time is closed and not kept,
 * and the turn then starts its own.
 */
async function startAndKeep(request, { invocation, env, key, result, startProcess, spawnProcess, maxOutputBytes, keepIdleMs, metricsRoot }, starting) {
  const { sessionFile } = request;
  const began = Date.now();
  await closeNow(sessionFile);
  if (starting.stopped) return { ...result, error: 'Closed before it started.' };

  const lane = { accept: () => {}, fail: () => {} };
  let child;
  try {
    child = startOnLane(lane, { invocation, cwd: request.cwd, env, startProcess, spawnProcess, maxOutputBytes });
  } catch (error) {
    return { ...result, error: clean(error.message) };
  }
  starting.child = child;
  lane.accept = between(child);
  const limit = setTimeout(() => child.terminate(), START_AHEAD_LIMIT_MS);
  limit.unref();

  try {
    const state = await child.request('get_state');
    const { effort: observedEffort } = observedBinding(state);
    const model = heldModel(request, state);
    if (starting.stopped) throw Error('Closed before its turn.');

    keep(sessionFile, { child, key, state, lane }, keepIdleMs);
    if (metricsRoot) recordEvent(metricsRoot, 'kept_process_warmed', { id: request.id, ms: Date.now() - began });
    return { ...result, status: 'warmed', sessionId: state.sessionId, model, effort: observedEffort ?? undefined, effectiveEffort: observedEffort };
  } catch (error) {
    child.terminate();
    await child.closed;
    return { ...result, error: clean((child.failure ?? error).message).slice(0, 2000) };
  } finally {
    clearTimeout(limit);
  }
}

/** The caller persists admission before invoking this function. It never retries a child; only its signal stops one. */
export async function runHarness(request, { spawnProcess = spawn, startProcess = startRpcProcess, readCompaction = piCompactionSettings, maxOutputBytes = MAX_LEFT_OUT_BYTES, onEvent = () => {}, onReady = () => {}, onIdle = () => {}, onWoken = () => {}, onControl = () => {}, onBinding = () => {}, continueWork, metricsRoot, ownedScope, schedules, memories, integrations, agySlotBindings, confirmAgySlotEdit, turn, keepIdleMs = KEPT_IDLE_MS, teamsDir = defaultTeamsDir(), teamsCheckMs = TEAMS_CHECK_MS, commandGraceMs = COMMAND_GRACE_MS, now = Date.now } = {}) {
  // Before anything else, so a turn nobody timed still counts its process start.
  const entered = Date.now();
  const launcherOffer = request.launcher && integrations?.offer;
  const invocation = buildInvocation(launcherOffer ? { ...request, hasIntegrations: true } : request, metricsRoot);
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1) throw Error('Invalid harness bounds.');
  const result = {
    id: request.id,
    harness: 'pi',
    status: 'failed',
    text: '',
    cost: null,
    model: request.model,
    effort: undefined,
    requestedEffort: request.effort,
    effectiveEffort: null,
    sessionId: null,
    freshSession: !existsSync(request.sessionFile),
  };
  const durable = request.purpose === 'durable';
  // What Hobkin gives this run's own process, such as a durable Hobkin's turn token (`hobkin-tell.mjs`), and what has
  // every agent the run spawns follow the user's directions (`agent-directions-extension.mjs`).
  const providerEnv = request.launcher ? {} : providerExtensionBinding(request.providerExtensions, request.model, usesTools(request.purpose) ? request.extensions : []).env;
  const env = { ...piEnvironment(request.launcher), ...AGENTS_ENVIRONMENT, ...request.env, ...providerEnv, ...(launcherOffer ? integrationEnvironment(launcherOffer) : {}), ...(durable ? { PI_TEAMS_PARENT_CONTROLS: '1' } : {}) };
  // Explicit extension lists can bypass namingExtensions; the local RPC child still needs the chat kind.
  if (durable && !request.launcher) env[RUN_KIND_ENV] = 'durable';
  const nativeApproval = durable && !request.launcher && typeof confirmAgySlotEdit === 'function' ? confirmAgySlotEdit : undefined;
  delete env[AGY_APPROVAL_ENV];
  delete env.PI_TEAMS_AGY_SLOTS;
  if (durable && !request.launcher && Object.keys(agySlotBindings ?? {}).length) env.PI_TEAMS_AGY_SLOTS = JSON.stringify(agySlotBindings);
  if (nativeApproval) env[AGY_APPROVAL_ENV] = '1';
  // Everything a durable turn's process starts with. The conversation's next turn reuses it only when all of it is the same.
  const key = durable && JSON.stringify([invocation.command, invocation.args, request.cwd, env]);
  if (request.warm === true) {
    return startAhead(request, { invocation, env, key, result, startProcess, spawnProcess, maxOutputBytes, keepIdleMs, metricsRoot });
  }
  const reused = durable ? await takeKept(request.sessionFile, key, difference => {
    if (metricsRoot) recordEvent(metricsRoot, 'kept_process_replaced', { id: request.id, ...difference });
  }) : undefined;
  const attempt = isRoutineAttempt(request) ? routineAttempt() : null;
  let modelFailed = false;
  if (request.signal?.aborted) {
    reused?.child.terminate();
    await reused?.child.closed;
    return { ...result, status: 'interrupted', error: 'Cancelled before dispatch.', ...(attempt && { routineFailure: { stage: 'before_dispatch', cause: 'cancelled' } }) };
  }

  const settled = Promise.withResolvers();
  settled.promise.catch(() => {});
  let child;
  let spawned;
  let state;
  let promptFacts;
  // A durable turn hands out a handle of its own, which lets go of the process when the turn ends, so Stop and Force
  // reach only the turn in flight and never a process kept for the next one.
  const released = Promise.withResolvers();
  let holding = true;
  let bindingMutated = false;
  const applyBinding = async change => {
    bindingMutated = true;
    const held = await changeOn(child, change, result, request);
    if (held.model) result.model = held.model;
    if (held.effort) {
      result.effectiveEffort = held.effort;
      result.effort = held.effort;
    }
    return held;
  };
  const lease = {
    closed: released.promise,
    async subagent(target) {
      if (!holding || !takesMessages || !child.subagent) throw Error('That turn is not taking subagent actions.');
      if (!target.lifecycle || lifecycles.get(target.name) !== target.lifecycle) throw Error('That subagent is no longer in this turn.');
      const result = await child.subagent(target);
      if (holding && target.action === 'stop' && lifecycles.get(target.name) === target.lifecycle) {
        lifecycles.delete(target.name);
        agyWriters.delete(target.name);
        agyApproval.revoke(target.name, target.lifecycle);
        agents.delete(target.name);
        if (leadSettled && !agents.size) void finishUnlessOut();
      }
      return result;
    },
    force: () => { if (holding) child.force(); },
    terminate: () => { if (holding) child.terminate(); },
    changeBinding: change => (holding ? applyBinding(change) : Promise.reject(Error('Its turn has ended.'))),
    commands: () => (holding ? commandsOn(child) : Promise.reject(Error('Its turn has ended.'))),
  };
  let assistant;
  let truncatedBatch = false;
  let metrics;
  let meter;
  const logCompaction = durable && metricsRoot ? compactionLog((type, facts) => {
    recordEvent(metricsRoot, type, { id: request.id, sessionId: result.sessionId, ...facts });
  }) : null;
  let finalStats = null;
  let metricIdentity;
  let streamingMessage;
  // Agents live in this child and report as later turns, so a settled lead may not be finished.
  const agents = new Set();
  const lifecycles = new Map();
  const agyWriters = new Map();
  const agyApproval = agyApprovalRelay({ confirm: nativeApproval, signal: request.signal, send: reply => child.send(reply),
    owns: ({ name, runId }) => holding && !!state?.sessionId && agyWriters.get(name) === runId && lifecycles.get(name) === runId });
  let leadSettled = false;
  // A turn that starts or settles makes a read of teams' files begun before it stale.
  let turns = 0, recheck;
  const extensionErrors = new Set();
  let takesMessages = false, joining = false;
  // While the user's message interrupts the turn under way (`interruptWith`).
  let interrupting = 0;
  let settledDuringInterrupt = null;
  // A code Work item may recover once, in this session, if its first report came without any tool execution.
  let executedTool = false;
  let retriedUnstartedWork = false;
  // Unlike code Work above, a living job may have many turns, each with its own tool activity. One review is
  // allowed in a chain of turns before returning idle; a real wake can start a new chain.
  let workerToolAttempt = false, reviewedWorkerTurn = false, workerInputPending = false;
  // The agent began in this turn, and what extensions told the user since its latest run began, or before any: their
  // notices and the last widget one set in words. A turn an extension's command answered ends with those words when the
  // command starts no agent, and so does one whose extension stopped its own run (080-autoresearch).
  const agentBegan = Promise.withResolvers();
  let agentStarted = false;
  const notices = [];
  let widget = null, stoppedItself = false;
  // pi-autoresearch stops its own run at its limit and when it pauses (`ctx.abort()`, 080-autoresearch). Nobody asked
  // Hobkin to stop it, so the turn is not cut off: it ends with what the extension said, or follows the run the
  // extension starts next, as `/autoresearch finalize` starts its skill once the loop has stopped.
  const stoppedOnItsOwn = () => {
    const at = turns;
    setTimeout(() => {
      if (at !== turns || !takesMessages) return;
      stoppedItself = true;
      settled.resolve();
    }, commandGraceMs);
  };
  // A run that can wait (053-run-waits): what the turn asked with `hobkin_wait`, the tools its last reply called, and
  // whether it was told once that Pi's own waits cannot wake it here. Only a run given the tool is told to use it.
  let waitAsked, calledLast = new Set(), toldPiWait = false;
  const canWait = Number.isInteger(request.waits) && request.extensions?.includes(waitExtension) === true;
  const answerWait = asked => {
    const { wait, text, refused } = askedWait(asked, { now: now(), waits: request.waits, agentsOut: agents.size });
    if (refused) return { ok: false, error: refused };
    waitAsked = wait;
    return { ok: true, result: { text, ...wait } };
  };
  // A job that lives until its agent says it is done (072-jobs-live-until-done): a turn that ends well leaves its process
  // up, idle and taking messages (`idle`), and only `hobkin_done` or a stop ends it. `done` is the report that call gave.
  const untilDone = livesUntilDone(request);
  let done, idle = false;
  const answerDone = ({ report }) => {
    if (!untilDone) return { ok: false, error: 'This run ends when its turn ends, so end it with your report.' };
    if (typeof report !== 'string' || !report.trim()) return { ok: false, error: 'Give your report: what you did, what you found and what is left.' };
    if (agents.size) {
      return { ok: false, error: "Your agents are still working, and they live in this job's process, so ending it now would stop them. Their reports come to you here: call hobkin_done once they have reported." };
    }
    done = clean(report).trim();
    return { ok: true, result: { text: 'Hobkin ends this job with your report as soon as this turn ends. End your turn now.' } };
  };
  const canQuiet = request.quietCheck === true && request.extensions?.includes(quietExtension) === true;
  let quietReceipt;
  const answerQuiet = ({ summary, cursor, observed } = {}) => {
    if (!canQuiet) return { ok: false, error: 'hobkin_quiet is available for routine checks only.' };
    if (typeof summary !== 'string' || !summary.trim()) return { ok: false, error: 'Give a short one-line summary of what you checked.' };
    const cleanSummary = clean(summary).replace(/\s+/g, ' ').trim().slice(0, 240);
    const cleanObserved = Array.isArray(observed)
      ? observed.filter(item => typeof item === 'string' && item.trim()).slice(0, 12).map(item => clean(item).trim().slice(0, 120))
      : [];
    const cleanCursor = cursor && typeof cursor === 'object' && !Array.isArray(cursor) ? cursor : undefined;
    quietReceipt = {
      summary: cleanSummary,
      ...(cleanCursor ? { cursor: cleanCursor } : {}),
      ...(cleanObserved.length ? { observed: cleanObserved } : {}),
    };
    return { ok: true, result: { text: 'Recorded as nothing new. End your turn now without writing a report.' } };
  };
  // Pi's own waits wake it inside its process, which a living job keeps.
  const calledPiWait = () => assistant?.stopReason === 'toolUse' && [...calledLast].some(name => PI_WAIT_TOOLS.includes(name));
  const livesOn = () => untilDone && done === undefined && (assistant?.stopReason === 'stop' || calledPiWait());
  const tools = { owned_agent: createOwnedAgentSessionTool((params, signal, _ctx, callId) => ownedScope.request(params, signal, callId)) };
  // The run's own schedules (056-agent-schedules), which Hobkin hands it as `{ make, manage, liveUntil }` when it keeps
  // them for this run's agent. Without them a call is refused in plain words.
  const scheduleTools = agentScheduleTools(schedules);
  let builtMemoryTools;
  const getMemoryTools = () => (builtMemoryTools ??= memoryTools(memories));
  const schedulesUntil = () => {
    try {
      return schedules?.liveUntil?.() ?? null;
    } catch {
      return null;
    }
  };
  const finishOwned = async () => {
    if (joining || interrupting > 0) return;
    joining = true;
    try {
      // Pi's own waits need its process to stay up, which a run here does not unless it lives until done, so the agent
      // is told so once and goes on.
      const stoppedOnCall = assistant?.stopReason === 'toolUse';
      const piWaits = stoppedOnCall && !untilDone && !toldPiWait ? [...calledLast].filter(name => PI_WAIT_TOOLS.includes(name)) : [];
      if (piWaits.length) {
        request.signal?.throwIfAborted();
        if (interrupting > 0) return;
        toldPiWait = true;
        assistant = undefined;
        joining = false;
        await child.request('prompt', { message: piWaitNote(piWaits, canWait) });
        return;
      }
      const finishedTurn = turns;
      const facts = assistant?.stopReason === 'stop' ? await ownedScope?.join() : undefined;
      request.signal?.throwIfAborted();
      if (interrupting > 0 || (untilDone && finishedTurn !== turns)) return;
      if (facts) { assistant = undefined; joining = false; await child.request('prompt', { message: facts }); }
      else if (workPromptOf(request) === 'work-do' && assistant?.stopReason === 'stop' && !executedTool) {
        if (retriedUnstartedWork) throw Error(`Work item ended twice without executing a tool. ${result.text}`);
        retriedUnstartedWork = true;
        assistant = undefined;
        joining = false;
        await child.request('prompt', { message: prompt('work-unstarted') });
      } else if (continueWork && request.purpose === 'work-do' && assistant?.stopReason === 'stop') {
        const message = await continueWork(result.text);
        request.signal?.throwIfAborted();
        if (interrupting > 0) return;
        if (message) {
          assistant = undefined;
          joining = false;
          await child.request('prompt', { message });
        } else { takesMessages = false; settled.resolve(); }
      } else if (livesOn()) {
        const unchecked = assistant?.stopReason === 'stop' && !workerToolAttempt && !workerInputPending
          && waitAsked === undefined && schedulesUntil() == null && !workerPauseReason(result.text);
        if (unchecked && workerPromise(result.text) && !reviewedWorkerTurn) {
          reviewedWorkerTurn = true;
          assistant = undefined;
          joining = false;
          await child.request('prompt', { message: prompt('session-job-unstarted') });
        } else {
          idle = true;
          onIdle(unchecked && reviewedWorkerTurn ? `No tool call was observed after a runtime turn check; the promised work was not verified. The job remains idle.\n\n${result.text}` : result.text);
        }
      } else { takesMessages = false; settled.resolve(); }
    } catch (error) { settled.reject(error); }
    finally { joining = false; }
  };
  // Teams' own files for this session are asked too, for agents the records above miss: a spawn seen only inside a
  // `codemode` script's record, or a group member still working after its group's first wake.
  const finishUnlessOut = async () => {
    const asked = turns;
    const out = await agentsOut(state?.sessionId, { teamsDir }).catch(() => []);
    if (asked !== turns || interrupting > 0) return;
    if (out.length) recheck = setTimeout(finishUnlessOut, teamsCheckMs);
    else void finishOwned();
  };
  const accept = record => {
    // Pi rejects truncated tool calls, but their error results still start another model call. Allow one natural
    // recovery, then break the loop at a persisted turn boundary. Never replay a prompt or execute partial arguments.
    if (durable && record.type === 'turn_end') {
      const refused = record.message?.stopReason === 'length' && record.message.content?.some(part => part.type === 'toolCall');
      if (refused && truncatedBatch) {
        child.fail(Error('Pi repeatedly returned truncated tool calls. Stopped without replaying them.'));
        return;
      }
      truncatedBatch = refused;
    }
    logCompaction?.(record);
    attempt?.observe(record);
    if ((attempt || assistant?.stopReason === 'error') && (record.type === 'auto_retry_start' || (record.type === 'message_start' && record.message?.role === 'assistant'))) assistant = undefined;
    if (metrics) {
      // RPC strips cumulative message snapshots from deltas. Retain only the current request's scalar identity.
      if (record.type === 'message_start' && record.message?.role === 'assistant') {
        const { role, provider, model, timestamp, responseId } = record.message;
        streamingMessage = { role, provider, model, timestamp, responseId };
      }
      metrics.observe(record.type === 'message_update' ? { ...record, message: streamingMessage } : record, metricIdentity);
      if (record.type === 'message_end' && record.message?.role === 'assistant') streamingMessage = undefined;
    }
    // Ordinary background extension dialogs remain declined. The only approval relay is for an exact native agy writer.
    if (record.type === 'extension_ui_request' && dialogMethods.has(record.method) && !agyApproval.receive(record)) {
      const bridged = record.method === 'input' && record.title === BRIDGE;
      const asked = bridged ? parseBridgePayload(record.placeholder) : null;
      const op = asked?.op;
      if (op === 'wait') child.send({ type: 'extension_ui_response', id: record.id, value: JSON.stringify(answerWait(asked)) });
      else if (op === 'done') child.send({ type: 'extension_ui_response', id: record.id, value: JSON.stringify(answerDone(asked)) });
      else if (op === 'quiet') child.send({ type: 'extension_ui_response', id: record.id, value: JSON.stringify(answerQuiet(asked)) });
      else if (op === 'tool' && SCHEDULE_TOOL_SET.has(asked.name)) {
        void serveBridgeParsed(asked, { tools: scheduleTools }, request.signal).then(reply => child.send({ type: 'extension_ui_response', id: record.id, value: JSON.stringify(reply) })).catch(error => settled.reject(error));
      } else if (op === 'tool' && MEMORY_TOOL_SET.has(asked.name)) {
        // As the agent Hobkin handed this run's memories for, `{ recall, remember | suggest }`; without them a call is refused in plain words.
        void serveBridgeParsed(asked, { tools: getMemoryTools() }, request.signal).then(reply => child.send({ type: 'extension_ui_response', id: record.id, value: JSON.stringify(reply) })).catch(error => settled.reject(error));
      } else if (integrations?.offer && INTEGRATION_OPS.has(op)) {
        // A tool an integration offered this run runs in the host, as the run Hobkin knows (065-integration-drops).
        void serveIntegrationParsed(asked, integrations, request.signal).then(reply => child.send({ type: 'extension_ui_response', id: record.id, value: JSON.stringify(reply) })).catch(error => settled.reject(error));
      } else if (bridged && ownedScope) {
        const served = asked !== null ? serveBridgeParsed(asked, { tools }, request.signal) : serveBridge(record.placeholder, { tools }, request.signal);
        void served.then(reply => child.send({ type: 'extension_ui_response', id: record.id, value: JSON.stringify(reply) })).catch(error => settled.reject(error));
      } else child.send({ type: 'extension_ui_response', id: record.id, cancelled: true });
    }
    if (record.type === 'message_end' && record.message?.role === 'assistant') {
      assistant = record.message;
      result.text = clean(assistant.content?.filter(part => part.type === 'text').map(part => part.text).join('\n'));
      calledLast = new Set(toolCallNames(assistant));
      if (calledLast.size) workerToolAttempt = true;
    }
    if (record.type === 'tool_execution_start') workerToolAttempt = true;
    if (record.type === 'tool_execution_end') {
      workerToolAttempt = true;
      executedTool = true;
      for (const agent of agentsStarted(record)) agents.add(agent);
      if (durable && !record.isError && ['spawn_agent', 'spawn_swarm_agents'].includes(record.toolName)) {
        const details = record.result?.details;
        for (const member of details?.spawned ?? (details ? [details] : [])) {
          const prior = lifecycles.get(member.name);
          if (prior && prior !== member.lifecycleRunId) agyApproval.revoke(member.name, prior);
          lifecycles.set(member.name, member.lifecycleRunId);
          agyWriters.delete(member.name);
          if (nativeApproval && details.session === `session-${state?.sessionId}` && member.role === 'write' && member.harnessKind === 'agy' && typeof member.lifecycleRunId === 'string') {
            agyWriters.set(member.name, member.lifecycleRunId);
          }
        }
      }
      if (record.toolName === 'stop_teammate' && !record.isError) {
        const stop = record.result?.details;
        if (stop?.stopped === true && stop.session === `session-${state?.sessionId}` && typeof stop.agentName === 'string') {
          agents.delete(stop.agentName);
          agyApproval.revoke(stop.agentName);
          agyWriters.delete(stop.agentName);
        }
      }
      // A code mode script's own calls count too, since Pi's waits can be called from inside one.
      for (const name of [record.toolName, ...(record.result?.details?.calls ?? []).map(call => call?.name)]) {
        if (typeof name === 'string') calledLast.add(name);
      }
    }
    if (record.type === 'extension_ui_request' && record.method === 'notify' && typeof record.message === 'string' && notices.length < MOST_COMMAND_NOTICES) {
      const words = extensionWords(record.message);
      if (words) notices.push(words);
    }
    // A widget set in words, as pi-autoresearch's paused line is. One drawn by a component or taken away leaves none.
    if (record.type === 'extension_ui_request' && record.method === 'setWidget') {
      widget = Array.isArray(record.widgetLines) ? extensionWords(record.widgetLines.join('\n')) || null : null;
    }
    if (record.type === 'agent_start') {
      notices.length = 0;
      widget = null;
    }
    if (record.type === 'agent_start' && !agentStarted) {
      agentStarted = true;
      agentBegan.resolve(true);
    }
    // A wait belongs to the turn that asked for it.
    if (record.type === 'agent_start') {
      waitAsked = undefined;
      workerToolAttempt = false;
      workerInputPending = false;
    }
    if (record.type === 'agent_start' && idle) {
      reviewedWorkerTurn = false;
      idle = false;
      onWoken();
    }
    if (record.type === 'message_end' && record.message?.customType === 'pi-extended-teams-report') {
      const name = record.message.details?.name;
      agents.delete(name);
      if (typeof name === 'string') {
        agyApproval.revoke(name);
        agyWriters.delete(name);
      }
    }
    if (record.type === 'message_end' && record.message?.customType === 'pi-extended-teams-wake') {
      agents.delete(completionGroup);
    }
    // A side extension's bug says nothing about the work, so it goes in the report instead of ending the run.
    if (record.type === 'extension_error') {
      extensionErrors.add(redactSecrets(clean(`${record.extensionPath ?? 'An extension'} (${record.event ?? 'event'}): ${record.error ?? 'handler failed'}`)));
    }
    if (record.type === 'agent_start' || record.type === 'agent_settled') {
      leadSettled = record.type === 'agent_settled';
      turns++;
      clearTimeout(recheck);
    }
    if (record.type === 'agent_settled') {
      // A stop the user's interrupting message made ends only the turn: the message starts the next one. A durable
      // turn's extension may stop its own run, which nobody here asked for.
      if (interrupting > 0) {
        settledDuringInterrupt = record.aborted === true ? 'aborted' : 'normal';
      } else if (record.aborted === true) {
        if (durable && !request.signal?.aborted) stoppedOnItsOwn();
        else child.fail(Object.assign(Error('Pi agent run was aborted.'), { interrupted: true }));
      } else if (!agents.size) void finishUnlessOut();
    }
    // What the run's first model request was made of, from the usage extension. Only hashes and sizes are kept.
    promptFacts ??= promptFactsIn(record);
    onEvent(record);
    meter?.observe(record);
  };
  // This run reads the process's records and failures while it runs. A kept process already has its lane.
  const lane = Object.assign(reused?.lane ?? {}, { accept, fail: error => settled.reject(error) });
  try {
    if (reused) child = reused.child;
    else {
      child = startOnLane(lane, { invocation, cwd: request.cwd, env, startProcess, spawnProcess, maxOutputBytes });
      spawned = Date.now();
    }
    if (durable) child.closed.then(released.resolve);
    // Whoever holds the handle can also change the run's model and thinking level while it works (`HobkinRuntime.changeRun`),
    // and ask what Pi offers its session as slash commands (`HobkinRuntime.runCommands`).
    onControl(durable ? lease : Object.assign(Object.create(child), { changeBinding: change => applyBinding(change), commands: () => commandsOn(child) }));
  } catch (error) {
    child?.terminate();
    if (child) await child.closed;
    return { ...result, error: clean(error.message), ...(attempt && { routineFailure: attempt.failure() }) };
  }

  const cancel = () => child.fail(Object.assign(Error('Harness cancelled.'), { interrupted: true }));
  request.signal?.addEventListener('abort', cancel, { once: true });
  try {
    // A kept process was checked when it started, and nothing it was started with has changed.
    state = reused && request.quotaSession === undefined ? reused.state : await child.request('get_state');
    if (request.quotaSession !== undefined && request.quotaSession !== state.sessionId) {
      throw Error('Pi did not retain the original session; no prompt was submitted.');
    }
    const { effort: observedEffort } = observedBinding(state);
    result.effectiveEffort = observedEffort;
    result.effort = observedEffort ?? undefined;
    const model = heldModel(request, state);
    result.sessionId = state.sessionId;
    result.model = model;
    onBinding({ model, requestedEffort: request.effort, effectiveEffort: observedEffort });
    metricIdentity = Object.freeze({ runId: request.id, sessionId: state.sessionId });
    const kind = request.purpose === 'durable' ? 'durable' : workPurposes.includes(request.purpose) ? 'work' : 'other';
    metrics = createTurnMetrics({ ...metricIdentity, turn: { since: entered, origin: 'run', kind, ...turn,
      engine: 'pi', model, effort: observedEffort ?? request.effort, requestedEffort: request.effort, marks: { ...turn?.marks, ...(reused ? {} : { spawned, ready: Date.now() }) } } });
    // How full its context is, as Pi's footer reads it (083-context-meter), from this run's own Pi and its settings.
    const { sessionId } = state;
    meter = piContextMeter({
      ask: async () => {
        const stats = await child.request('get_session_stats');
        return stats?.sessionId === sessionId ? stats : null;
      },
      settings: request.launcher ? null : readCompaction(request.cwd, state.model, env.PI_CODING_AGENT_DIR),
      auto: state.autoCompactionEnabled,
      emit: context => onEvent({ type: CONTEXT_EVENT, context }),
    });
    const initialReading = meter.start();
    if (durable && !request.launcher) {
      await recoverDurableContext(child, sessionId, await initialReading, request.signal);
      request.signal?.throwIfAborted();
    }
    // Images the user attached go with the words, as Pi's image content (`imagesProblem` in `paste-image.mjs`).
    const response = await child.request('prompt', { message: request.prompt, ...(request.images?.length ? { images: request.images } : {}) });
    attempt?.prompted();
    // A durable turn may begin with an extension's command, typed as in Pi's own editor, such as `/autoresearch <goal>`
    // (080-autoresearch). The command has run. When it starts the agent, the turn follows that agent as any turn; when it
    // starts nothing, the turn is the command's, and ends with what it told the user. Any other run asked for an answer.
    let commandOnly = false;
    if (response?.disposition === 'handled') {
      if (!durable) throw Error('Pi handled the prompt without starting an assistant response.');
      commandOnly = !agentStarted && !(await settlesWithin(agentBegan.promise, commandGraceMs));
    }
    takesMessages = true;
    // Pi's force submit for the user's message: what waits in Pi's queue comes back, the turn under way stops, and the
    // message starts the next turn on the same process at once. The run goes on.
    const interruptWith = async (message, images) => {
      interrupting++;
      settledDuringInterrupt = null;
      clearTimeout(recheck);
      let prompted = false;
      try {
        const queue = await child.request('clear_queue');
        await child.request('abort');
        // Clear any state recorded by the interrupted turn before the replacement starts.
        assistant = undefined;
        done = undefined;
        waitAsked = undefined;
        quietReceipt = undefined;
        stoppedItself = false;
        truncatedBatch = false;
        // Records after this answer belong to the message's own turn, so the interrupt ends as the answer is read. When that
        // turn ends at once, its settle is in the same read, before this function goes on: if it were taken for the
        // interrupted turn's, the run would wait for good.
        const response = await child.request('prompt', { message, ...(images?.length ? { images } : {}) }, answer => {
          prompted = !(answer?.disposition === 'handled' && !agents.size && leadSettled && interrupting === 1);
          settledDuringInterrupt = prompted ? null : 'normal';
          if (prompted) interrupting--;
        });
        return { ...response, unsent: [...(queue?.steering ?? []), ...(queue?.followUp ?? [])] };
      } finally {
        if (!prompted) interrupting--;
        if (!prompted && interrupting === 0 && settledDuringInterrupt) {
          const kind = settledDuringInterrupt;
          settledDuringInterrupt = null;
          if (kind === 'aborted') {
            if (durable && !request.signal?.aborted) stoppedOnItsOwn();
            else child.fail(Object.assign(Error('Pi agent run was aborted.'), { interrupted: true }));
          } else if (!agents.size) {
            void finishUnlessOut();
          }
        }
      }
    };
    // The user's message waits for the turn as Pi's keys queue it: `steer` (Enter), `follow-up` once the turn would end
    // (Alt+Enter), or `interrupt`, which stops the turn for it (Control+Command+Enter). `take-back` is Pi's Alt+Up: what waits in
    // the queue comes out of it, as Pi held it. A plain steer would sit unread while the lead waits on its agents, so it
    // also starts a turn on an idle one.
    onReady(async (message, images, how = 'steer') => {
      if (!takesMessages) throw Object.assign(Error('That check has finished.'), { notQueued: true });
      if (how === 'take-back') return child.request('clear_queue');
      // A message already arriving is preferable to a synthetic review; its next agent_start owns the turn.
      workerInputPending = true;
      if (how === 'interrupt') return interruptWith(message, images);
      const streamingBehavior = how === 'follow-up' ? 'followUp' : 'steer';
      return child.request('prompt', { message, ...(images?.length ? { images } : {}), streamingBehavior });
    });
    if (commandOnly) settled.resolve();
    await settled.promise;
    // A job its agent said is done reports what it said then, a turn its command answered what the command said, and
    // one whose extension stopped its run what the extension said.
    const said = clean(assistant?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n'));
    const quietEnd = quietReceipt !== undefined && !extensionErrors.size
      && (assistant?.stopReason === 'stop' || (assistant?.stopReason === 'toolUse' && calledLast.has('hobkin_quiet')));
    if (quietEnd) result.text = said;
    else if (done !== undefined) result.text = done;
    else if (commandOnly) result.text = commandReply(notices, request.prompt);
    else if (stoppedItself) result.text = ownStopReply(notices, widget, said);
    else result.text = said;
    // A turn that asked to wait and then ended as a turn ends leaves the run waiting, whatever its last words.
    const asked = waitAsked !== undefined && assistant?.stopReason === 'stop';
    // A run that can wait and keeps a live schedule waits for it to wake it, as one that asked to wait does. A living
    // job never waits: its schedules start a turn on its own process.
    const scheduledUntil = !untilDone && !asked && assistant?.stopReason === 'stop' && Number.isInteger(request.waits) && request.waits < MOST_WAITS ? schedulesUntil() : null;
    // A schedule with no end keeps it waiting with no time to start again: only a wake, or the schedule's end, starts it.
    const waiting = asked || typeof scheduledUntil === 'number';
    // A run that waits, or whose agent said it is done, chose its end, so its last reply need not be its report. So did
    // a command that started no agent, and an extension that stopped its own run.
    const chosenEnd = waiting || done !== undefined || quietEnd || commandOnly || stoppedItself;
    if (!chosenEnd && assistant?.stopReason === 'toolUse') throw Error(stoppedMidStep([...calledLast]));
    if (!chosenEnd && (assistant?.stopReason !== 'stop' || !result.text.trim())) {
      // Only retain known failure descriptions, never the provider payload or paid fallback advice.
      modelFailed = true;
      if (result.effort === 'persistent' && assistant?.stopReason === 'error') {
        const failure = persistentFailure(assistant.errorMessage);
        if (failure) throw Error(failure);
      }
      const quota = assistant?.stopReason === 'error' ? quotaWait(assistant.errorMessage) : undefined;
      const handshake = assistant?.stopReason === 'error' && isHandshakeFailure(assistant.errorMessage);
      const ultraAllowance = assistant?.stopReason === 'error'
        && (!assistant.provider || assistant.provider === 'google-ai-ultra')
        ? googleAiUltraAllowance(assistant.errorMessage)
        : undefined;
      const reason = `Pi did not finish a response (${assistant?.stopReason ?? 'missing'})`;
      if (ultraAllowance) {
        if (!child.failure) result.handoff = { target: 'antigravity', reason: 'google-ai-ultra-allowance' };
        throw Error(
          ultraAllowance.wait
            ? `${reason}: Google AI Ultra monthly allowance in third-party apps reached; provider reported a wait of ${ultraAllowance.wait}.`
            : `${reason}: Google AI Ultra monthly allowance in third-party apps reached.`,
        );
      }
      if (handshake) throw Error(`${reason}: TLS handshake to the model provider failed.`);
      throw Error(quota ? `${reason}: Quota reached; provider reported a wait of ${quota}.` : `${reason}.`);
    }
    if (extensionErrors.size) {
      const noted = [...extensionErrors].map(error => `- ${error}`).join('\n');
      result.text += `\n\n---\n\n**Extension errors during this run:**\n${noted}`;
    }
    attempt?.finalizing();
    let stats;
    let statsUnavailable = false;
    try {
      stats = await child.request('get_session_stats');
    } catch (error) {
      if (!error.commandRejected || child.failure || child.exited) throw error;
      statsUnavailable = true;
    }
    if (!statsUnavailable && stats?.sessionId !== state.sessionId) {
      throw Error('Pi session identity changed during the job.');
    }
    if (!statsUnavailable) finalStats = stats;
    if (validCost(stats?.cost)) {
      result.cost = { usd: stats.cost, kind: 'estimate', cumulative: true, sessionId: state.sessionId };
    }
    if (stats?.tokens) result.tokens = (stats.tokens.input ?? 0) + (stats.tokens.cacheWrite ?? 0) + (stats.tokens.output ?? 0);
    result.status = waiting ? WAITING : quietEnd ? 'no_change' : 'completed';
    if (asked) result.wait = waitAsked;
    else if (waiting) {
      const until = Number.isFinite(scheduledUntil) ? new Date(scheduledUntil + SCHEDULES_GRACE_MS).toISOString() : null;
      result.wait = { until, note: 'Waits for its schedules to wake it.', askedAt: new Date(now()).toISOString(), schedules: true };
    }
    if (!durable) {
      child.terminate();
      await child.closed;
    }
    // A quiet cursor is only committed once the whole attempt has finished successfully.
    if (result.status === 'no_change') {
      result.text = 'Nothing new.';
      result.quiet = quietReceipt;
    }
  } catch (error) {
    result.status = (child.failure ?? error).interrupted ? 'interrupted' : 'failed';
    result.error = redactSecrets(clean((child.failure ?? error).message)).slice(0, 2000);
    if (child.failure || result.status !== 'failed') delete result.handoff;
    else if (modelFailed && assistant?.stopReason === 'error' && !request.signal?.aborted) {
      const signal = quotaSignal(assistant, now());
      if (signal) result.quota = signal;
    }
    if (attempt) {
      result.routineFailure = attempt.failure({ modelFailed: modelFailed && !child.failure, cancelled: request.signal?.aborted, interrupted: result.status === 'interrupted' });
      if (result.status === 'failed' && crashedInCodeTool(result.error)) result.routineFailure.cause = 'code_tool_crash';
    }
  } finally {
    if (metrics) {
      result.performance = metrics.finish(metricIdentity);
      if (metricsRoot) metrics.record(metricsRoot, metricIdentity);
    }
    if (metricsRoot && promptFacts) recordEvent(metricsRoot, 'turn_prompt', { id: request.id, ...promptFacts });
    takesMessages = false;
    agyApproval.revoke();
    turns++;
    clearTimeout(recheck);
    request.signal?.removeEventListener('abort', cancel);
    // The run keeps its last reading, also when it failed, and its meter tells nothing more.
    const context = await meter?.finish(finalStats);
    if (context) result.context = context;
    holding = false;
    if (durable && result.status === 'completed' && !bindingMutated && !child.failure && !child.exited) {
      released.resolve({ code: null, signal: null });
      keep(request.sessionFile, { child, key, state, lane }, keepIdleMs);
    } else {
      child.terminate();
      await child.closed;
    }
  }
  return result;
}

// Pi's own MCP support is three of its built-in extensions: the servers, and the two ways their tools are reached (076 S1).
const MCP_BUILT_INS = ['mcp', 'codemode', 'tool-search'];
// Pi names a server's tools `mcp__<server>__<tool>`, with every character other than letters, digits and `_` made `_`.
const mcpToolsOf = server => `mcp__${server.replace(/[^A-Za-z0-9_]/g, '_')}__*`;

/**
 * A Ludicrous agent's Pi (076): Pi's own tools and skills with `load_skill` (070), with no other extension: no tasks, teams, subagents,
 * schedules or durable jobs, so it has no tool that starts an agent. It answers its one task and ends, with its session in the run's
 * folder. It reaches no MCP server unless `mcp` is on, which the plan asks for by naming a server the project needs; then the tools of
 * every server in `hideMcp` are left out.
 */
export function ludicrousInvocation({ prompt, system, model, effort, sessionFile, root, skills = [], mcp = false, hideMcp = [], launcher }) {
  if (launcher?.managedExtensions) throw Error('Ludicrous needs a Pi that starts with no extensions, and this launcher loads its own.');
  if (!isAbsolute(sessionFile ?? '')) throw Error('A Ludicrous agent needs a session file in its run.');
  if (typeof prompt !== 'string' || !prompt.trim() || typeof system !== 'string' || !system.trim()) throw Error('A Ludicrous agent needs its directions and its task.');
  if (!efforts.pi.includes(effort) || typeof model !== 'string' || !model.includes('/')) throw Error('A Ludicrous agent needs a model as provider/model and an effort.');
  return piCommand(launcher, [
    '--print', '--mode', 'text', '--session', sessionFile, '--model', model, '--thinking', effort,
    '--no-extensions', '--extension', loadSkillExtension,
    ...(mcp ? MCP_BUILT_INS.flatMap(name => ['--extension', `builtin:${name}`]) : ['--no-mcp']),
    ...(mcp && hideMcp.length ? ['--exclude-tools', hideMcp.map(mcpToolsOf).join(',')] : []),
    ...skillArguments(root, skills),
    '--no-prompt-templates', '--no-themes',
    '--append-system-prompt', system,
    '--', prompt,
  ]);
}
