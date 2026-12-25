import { BRIDGE, callBridge } from './bridge.mjs';
import { guardCodeToolAbort } from './code-tool-crash.mjs';
import { createOwnedAgentSessionTool } from './owned-agent-tool.mjs';
import { decidedSection } from './decided.mjs';
import { directionsSection } from './directions.mjs';
import { applyHobkinSections, createMemoryTool, memorySection } from './memory.mjs';
import { createActionItemTool } from './action-item-tool.mjs';
import { createQuestionTool } from './questions.mjs';
import { createCheckMessageTool, createScheduleTool, createSettingsTool, createStopWorkloadTool } from './hobkin-tools.mjs';
import { createAgentScheduleTool, createAgentSchedulesTool } from './schedule-tools.mjs';
import { createRecallTool, createRememberTool } from './memory-tools.mjs';
import cacheNotices from './cache-notice-extension.mjs';
import loadSkill from './load-skill-extension.mjs';
import { watchSubscriptionUsage } from './work/usage-extension.mjs';

/**
 * Every tool this extension registers, by name, as the main chat's exact list of bridged tools (`pi-session.mjs`) expects
 * them. A tool added here is added to that list in the same change. `load_skill` alone runs in the chat's own Pi rather
 * than in the host, since only that Pi knows its skills (070-load-skill).
 */
export const HOBKIN_BRIDGE_TOOLS = Object.freeze(['ask_question', 'run_routine', 'message_check', 'hobkin_memory', 'model_settings', 'stop_workload',
  'hobkin_schedule', 'hobkin_schedules', 'hobkin_recall', 'hobkin_remember', 'hobkin_action_items', 'owned_agent', 'load_skill']);

// Pi 1.8 retries “Network error” from the last tool result, but does not recognize Bun's bare handshake diagnostic.
// Classify one empty failure per run. Pi still owns backoff, cancellation and the user's retry settings.
function recognizeHandshakeFailure(pi) {
  const handshake = 'EPROTO: The TLS handshake failed. Does the server speak TLS on this port?';
  let classified = false;
  pi.on('agent_settled', () => { classified = false; });
  pi.on('message_end', ({ message }) => {
    if (classified || message.role !== 'assistant' || message.provider !== 'openai-codex' || message.api !== 'openai-codex-responses'
      || message.stopReason !== 'error' || message.content.length !== 0 || message.errorMessage !== handshake) return;
    classified = true;
    return { message: { ...message, errorMessage: `Network error: ${handshake}` } };
  });
}

/** hobkin's memories for the prompt. A host from before has none to give, and that costs the index, never the turn. */
async function memoriesSection(ctx) {
  try {
    const index = await callBridge(ctx, { op: 'memories' });
    return typeof index === 'string' ? index : '';
  } catch {
    return '';
  }
}

/**
 * Loaded with --extension by the Pi child that Hobkin starts for its main chat. The tools keep their
 * names, schemas and descriptions; each call runs in Hobkin, which owns the questions, schedules,
 * settings and memory, the schedules the main agent keeps for itself (056-agent-schedules) and the memories every agent
 * shares (057-shared-memory). The model is Pi's, under whatever launcher started it. The chat's Pi also gets the guard
 * against Pi's code tool crash (`code-tool-crash.mjs`).
 */
export default function hobkin(pi) {
  guardCodeToolAbort();
  cacheNotices(pi);
  recognizeHandshakeFailure(pi);
  watchSubscriptionUsage(pi);
  const tools = [createQuestionTool(), createScheduleTool(), createCheckMessageTool(), createMemoryTool(), createSettingsTool(), createStopWorkloadTool(),
    createAgentScheduleTool(), createAgentSchedulesTool(), createRecallTool(), createRememberTool(), createActionItemTool()];
  for (const tool of tools) {
    pi.registerTool({
      ...tool,
      execute: (id, params, signal, _update, ctx) => callBridge(ctx, { op: 'tool', name: tool.name, id, params }, signal),
    });
  }
  const ownedTool = createOwnedAgentSessionTool(async (params, signal, ctx, id) =>
    (await callBridge(ctx, { op: 'tool', name: 'owned_agent', id, params }, signal)).details);
  tools.push(ownedTool);
  pi.registerTool(ownedTool);
  // Ahead of the prompt below, so a Pi that takes that prompt whole from it still has the list of skills load_skill words.
  tools.push(loadSkill(pi));
  // hobkin's part of the prompt goes to Pi as sections of their own where Pi gives them (`applyHobkinSections`).
  pi.on('before_agent_start', async (event, ctx) => {
    const persona = await callBridge(ctx, { op: 'persona' });
    const sections = [
      directionsSection(await callBridge(ctx, { op: 'directions' })),
      memorySection(await callBridge(ctx, { op: 'memory' })),
      await memoriesSection(ctx),
      decidedSection(await callBridge(ctx, { op: 'decided' })),
    ].filter(Boolean);
    return applyHobkinSections(event, sections, persona);
  });
  // Session start runs before Pi reads its input, so this one record is a status update, never a dialog.
  pi.on('session_start', (_event, ctx) => {
    const names = tools.map(tool => tool.name);
    const current = pi.getActiveTools();
    const currentSet = new Set(current);
    const missing = names.filter(name => !currentSet.has(name));
    if (missing.length) pi.setActiveTools([...current, ...missing]);
    const active = missing.length ? new Set(pi.getActiveTools()) : currentSet;
    ctx.ui.setStatus(BRIDGE, JSON.stringify({ version: 1, tools: names.filter(name => active.has(name)) }));
  });
}
