import { fileURLToPath } from 'node:url';
import { callBridge } from './bridge.mjs';
import { createOwnedAgentSessionTool } from './owned-agent-tool.mjs';

export const ownedParentExtension = fileURLToPath(import.meta.url);

// Only the durable parent loads this bridge. The host decides admission against its live run, not the Pi arguments.
export default function ownedParent(pi) {
  const tool = createOwnedAgentSessionTool(async (params, signal, ctx, id) =>
    (await callBridge(ctx, { op: 'tool', name: 'owned_agent', id, params }, signal)).details);
  pi.registerTool({ ...tool, description: 'Use this tool to delegate a task to the external worker selected for this turn. Give only the task-specific brief, never private context. Each helper is a leaf. List, inspect or cancel it by its owned ID; its result returns to this parent.' });
}
