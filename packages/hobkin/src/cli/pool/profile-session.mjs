import { closeSync, existsSync, lstatSync, openSync, readSync } from 'node:fs';
import { dirname } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { clampThinkingLevel } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { loadPiSdk } from '../pi-installation.mjs';
import { TEST_CHAT, isChatKind, PACKET } from './profile-wire.mjs';
import { MOST_RESULT_CHARS } from './protocol.mjs';
import { workspaceTools } from './profile-tools.mjs';
import { runProjectCommand } from './project-runner.mjs';

// No models.json overrides, virtual routes, extensions or project resource resolution. Only worker-owned credentials for a built-in provider.
const runtimeOf = ({ ModelRuntime }) => ModelRuntime.create({ modelsPath: null, allowModelNetwork: false });
function exactModel(runtime, name, effort) {
  const split = name.indexOf('/');
  const model = runtime.getPhysicalModel(name.slice(0, split), name.slice(split + 1));
  if (!model || `${model.provider}/${model.id}` !== name
    || !runtime.hasConfiguredAuth(model.provider) || clampThinkingLevel(model, effort) !== effort) {
    throw Error('The requested model, login or thinking level is unavailable on this worker.');
  }
  return model;
}
export async function checkProfileModel(model, effort) {
  const sdk = await loadPiSdk();
  exactModel(await runtimeOf(sdk), model, effort);
  return true;
}

const resources = (system, { createExtensionRuntime }) => ({
  getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
  getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
  getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => system, getSystemPromptSource: () => undefined,
  getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {},
});

async function setupOf(workspace, job) {
  if (job.profile.kind === PACKET) return (await import('../ludicrous/packet-worker.mjs')).packetWorkerSetup({ workspace, job });
  if (job.profile.kind === TEST_CHAT) return {
    system: 'This conversation and its files continue in this worker workspace. You can list, read and write files, and use project_test to run a command on an isolated copy of the workspace. Commands have no network and their changes are not saved. You cannot spawn helpers or publish.',
    writable: null,
  };
  const system = isChatKind(job.profile.kind)
    ? 'This conversation runs on the selected worker. Your workspace and conversation continue across turns here. Your answer goes directly to the user. You can list, read and write workspace files, but cannot run commands, spawn helpers or publish. Your edits remain in this workspace.'
    : 'You are one delegated child on the selected worker. Answer the assigned task for your parent. You can list, read and write workspace files, but cannot run commands, start another agent, or publish. Your final answer returns to your parent; a separate patch may be saved, never applied automatically.';
  return { system, writable: null };
}

function readFirstLine(file) {
  const fd = openSync(file, 'r');
  try {
    const chunks = [];
    const chunkSize = 64 * 1024;
    for (;;) {
      const buf = Buffer.allocUnsafe(chunkSize);
      const read = readSync(fd, buf, 0, chunkSize, null);
      if (read <= 0) break;
      const slice = buf.subarray(0, read);
      const nl = slice.indexOf(10);
      if (nl >= 0) {
        chunks.push(slice.subarray(0, nl));
        break;
      }
      chunks.push(slice);
    }
    return (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function sessionFor(file, cwd, continuation, previousId, { SessionManager }) {
  if (continuation) {
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!previousId || !info?.isFile() || !info.size || info.nlink !== 1) throw Error('The preceding worker session is unavailable; no replacement was started.');
    // Pi can initialize a new session at a missing/empty file or override a header cwd; refuse before opening instead.
    const first = readFirstLine(file);
    const header = JSON.parse(first);
    if (header.type !== 'session' || header.id !== previousId || header.cwd !== cwd) throw Error('The worker session identity or working directory has changed.');
  } else if (existsSync(file)) throw Error('A new worker session cannot overwrite an existing one.');
  const manager = SessionManager.open(file, dirname(file), cwd);
  if (continuation && !manager.buildSessionContext().messages.some(message => message.role === 'assistant')) throw Error('The worker session no longer contains its preceding answer.');
  return manager;
}

/** Worker output is data: indent every line, including possible Markdown fences, and bound both streams. */
function testReceipt(argv, result) {
  const status = result?.timedOut ? 'timed out' : result?.truncated ? 'stopped at the output limit'
    : Number.isInteger(result?.exitCode) ? `exit ${result.exitCode}` : 'no exit status received';
  const lines = [`${JSON.stringify(argv).slice(0, 256)} — ${status}`];
  for (const stream of ['stdout', 'stderr']) {
    if (!result?.[stream]) continue;
    const value = stripVTControlCharacters(result[stream]).replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    lines.push(`${stream}:`, value.length > 2048 ? value.slice(0, 2048) + '\n[output shortened]' : value);
  }
  return lines.join('\n').split('\n').map(line => `    ${line}`).join('\n');
}

/** Real Pi history and model execution, never an arbitrary configured command. Only the current turn's user text is prompted. */
export async function runProfileSession({ cwd, workspace, job, brief, sessionFile, previousSessionId, modelRuntime, signal, authorizePrompt }, runTest = runProjectCommand) {
  const sdk = await loadPiSdk();
  const sessionManager = sessionFor(sessionFile, cwd, isChatKind(job.profile.kind) && job.profile.turn > 1, previousSessionId, sdk);
  const { system, writable } = await setupOf(workspace, job);
  const runtime = modelRuntime ?? await runtimeOf(sdk);
  const model = exactModel(runtime, job.model, job.effort);
  const customTools = workspaceTools(workspace, cwd, writable);
  const receipts = [];
  let total = 0;
  if (job.profile.kind === TEST_CHAT) customTools.push({
    name: 'project_test', label: 'Run project test',
    description: 'Run a command in an isolated, offline copy of the workspace at the current working directory. Pass the executable and its arguments separately.',
    parameters: Type.Object({ argv: Type.Array(Type.String(), { minItems: 1 }) }, { additionalProperties: false }),
    async execute(_, { argv }, toolSignal) {
      let result;
      try {
        authorizePrompt();
        result = await runTest({ workspace, cwd: job.profile.relativeCwd, image: job.testImage, argv,
          signal: signal && toolSignal ? AbortSignal.any([signal, toolSignal]) : signal ?? toolSignal });
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: {} };
      } finally {
        total++;
        if (receipts.length === 4) receipts.shift();
        receipts.push(testReceipt(argv, result));
      }
    },
  });
  const names = customTools.map(tool => tool.name);
  const { session } = await sdk.createAgentSession({
    cwd, agentDir: dirname(sessionFile), sessionManager,
    resourceLoader: resources(system, sdk),
    settingsManager: sdk.SettingsManager.inMemory({ cacheWarming: 'off', retry: { enabled: false } }),
    tools: names, noTools: 'all', customTools,
    model, modelRuntime: runtime, thinkingLevel: job.effort,
  });
  const abort = () => { void session.abort(); };
  try {
    if (session.model?.id !== model.id || session.model?.provider !== model.provider || session.thinkingLevel !== job.effort
      || session.getCallableToolNames().sort().join(',') !== [...names].sort().join(',')) {
      throw Error('Pi did not activate the exact external worker profile.');
    }
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    authorizePrompt?.();
    await session.prompt(brief, { expandPromptTemplates: false });
    const last = session.messages.at(-1);
    if (last?.role !== 'assistant' || ['error', 'aborted'].includes(last.stopReason)) {
      if (job.profile.kind === PACKET && last?.stopReason === 'error') {
        const { usageLimitIn } = await import('../work/usage.mjs');
        const now = Date.now(), limit = usageLimitIn(last.errorMessage, now);
        if (limit) {
          const minutes = Math.ceil((limit.retryAt - now) / 60000);
          throw Error('Worker usage limit' + (Number.isSafeInteger(minutes) && minutes > 0 && minutes <= 10080 ? `; try again in ~${minutes} min.` : '.'));
        }
      }
      throw Error('The worker model did not complete its reply.');
    }
    const text = session.getLastAssistantText();
    if (!text?.trim() || text.length > MOST_RESULT_CHARS) throw Error('The worker produced no complete answer within the return limit.');
    const checks = receipts.length ? `Worker test results${total > receipts.length ? ` (last ${receipts.length} of ${total})` : ''}:\n\n${receipts.join('\n\n')}\n\n` : '';
    const room = MOST_RESULT_CHARS - checks.length;
    return { sessionId: session.sessionId, text: checks + (text.length > room ? text.slice(0, room - 1) + '…' : text) };
  } finally {
    signal?.removeEventListener('abort', abort);
    session.dispose();
    await runtime.settleCredentialWrites();
  }
}
