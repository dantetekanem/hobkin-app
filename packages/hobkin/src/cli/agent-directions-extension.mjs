import { fileURLToPath } from 'node:url';
import { guardCodeToolAbort } from './code-tool-crash.mjs';
import folderChanges from './folder-changes-extension.mjs';
import { defaultRoot } from './config.mjs';
import { directionsSection, readDirections } from './directions.mjs';
import { runIndex } from './memories.mjs';

/**
 * Loaded by every agent a Hobkin run spawns with pi-extended-teams, and by the agents those spawn: teams loads what
 * `PI_EXTENDED_TEAMS_AGENT_EXTENSIONS` names into each agent it starts, and each inherits the variable from the run.
 * The run itself does not load it, since its directions come with its request.
 */
export const directionsExtension = fileURLToPath(import.meta.url);

/** What every Hobkin run's Pi is started with. The same for every run, so a kept process's start never differs by it. */
export const AGENTS_ENVIRONMENT = Object.freeze({ PI_EXTENDED_TEAMS_AGENT_EXTENSIONS: directionsExtension });

/**
 * The main chat's directions section, read once as the agent starts, so an edit reaches the next agent and never
 * changes one mid-task, followed by the index of Hobkin's shared memories when there are any (057-shared-memory),
 * never a private one: a teams agent has no tool to read one whole, since its tools are an exact list. The home is the
 * one a `hobkin` command the agent runs would use (`defaultRoot`): Hobkin on any home but the real one names it in
 * `HOBKIN_HOME` for every process it starts. Where Pi gives its prompt's sections, they go in one of their own,
 * `hobkin_directions`, and Pi keeps its prompt and its cached start; a Pi without them gets the prompt whole. Each agent
 * also gets the guard against Pi's code tool crash (`code-tool-crash.mjs`).
 */
export default function agentDirections(pi, { root = defaultRoot() } = {}) {
  guardCodeToolAbort();
  folderChanges(pi);
  let section;
  pi.on('before_agent_start', event => {
    section ??= [directionsSection(readDirections(root)), runIndex(root)].filter(Boolean).join('\n\n');
    const sections = event.systemPromptOptions?.sections;
    if (!sections || typeof sections !== 'object') return { systemPrompt: `${event.systemPrompt}\n\n${section}` };
    sections.hobkin_directions = section;
    return undefined;
  });
}
