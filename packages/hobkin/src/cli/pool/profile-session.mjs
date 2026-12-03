import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { clampThinkingLevel } from '@earendil-works/pi-ai';
import { createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { CHAT, PACKET } from './profile-wire.mjs';
import { MOST_RESULT_CHARS } from './protocol.mjs';
import { workspaceTools } from './profile-tools.mjs';

// No models.json overrides, virtual routes, extensions or project resource resolution. Only worker-owned credentials for a built-in provider.
const runtimeOf = () => ModelRuntime.create({ modelsPath: null, allowModelNetwork: false });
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
  exactModel(await runtimeOf(), model, effort);
  return true;
}

const resources = system => ({
  getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
  getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
  getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => system, getSystemPromptSource: () => undefined,
  getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {},
});

async function setupOf(workspace, job) {
  if (job.profile.kind === PACKET) return (await import('../ludicrous/packet-worker.mjs')).packetWorkerSetup({ workspace, job });
  const system = job.profile.kind === CHAT
    ? 'This conversation runs on the selected worker. Your workspace and conversation continue across turns here. Your answer goes directly to the user. You can list, read and write workspace files, but cannot run commands, spawn helpers or publish. Your edits remain in this workspace.'
    : 'You are one delegated child on the selected worker. Answer the assigned task for your parent. You can list, read and write workspace files, but cannot run commands, start another agent, or publish. Your final answer returns to your parent; a separate patch may be saved, never applied automatically.';
  return { system, writable: null };
}

function sessionFor(file, cwd, continuation, previousId) {
  if (continuation) {
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!previousId || !info?.isFile() || !info.size || info.nlink !== 1) throw Error('The preceding worker session is unavailable; no replacement was started.');
    // Pi can initialize a new session at a missing/empty file or override a header cwd; refuse before opening instead.
    const first = readFileSync(file, 'utf8').split('\n', 1)[0];
    const header = JSON.parse(first);
    if (header.type !== 'session' || header.id !== previousId || header.cwd !== cwd) throw Error('The worker session identity or working directory has changed.');
  } else if (existsSync(file)) throw Error('A new worker session cannot overwrite an existing one.');
  const manager = SessionManager.open(file, dirname(file), cwd);
  if (continuation && !manager.buildSessionContext().messages.some(message => message.role === 'assistant')) throw Error('The worker session no longer contains its preceding answer.');
  return manager;
}

/** Real Pi history and model execution, never an arbitrary configured command. Only the current turn's user text is prompted. */
export async function runProfileSession({ cwd, workspace, job, brief, sessionFile, previousSessionId, modelRuntime, signal, authorizePrompt }) {
  const sessionManager = sessionFor(sessionFile, cwd, job.profile.kind === CHAT && job.profile.turn > 1, previousSessionId);
  const { system, writable } = await setupOf(workspace, job);
  const runtime = modelRuntime ?? await runtimeOf();
  const model = exactModel(runtime, job.model, job.effort);
  const customTools = workspaceTools(workspace, cwd, writable);
  const names = customTools.map(tool => tool.name);
  const { session } = await createAgentSession({
    cwd, agentDir: dirname(sessionFile), sessionManager,
    resourceLoader: resources(system),
    settingsManager: SettingsManager.inMemory({ cacheWarming: 'off', retry: { enabled: false } }),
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
    return { sessionId: session.sessionId, text };
  } finally {
    signal?.removeEventListener('abort', abort);
    session.dispose();
    await runtime.settleCredentialWrites();
  }
}
