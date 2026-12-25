/**
 * Runs a tool whose instructions reached the model as words. When a request's tools change, some providers read the whole
 * conversation again at the full price, Google's among them. There a tool that waits is never put on the list:
 * `tool_search` answers with what it takes, and this one, on the list from the start, runs it. 103-lean-start.
 */
export const USE_TOOL = 'use_tool';
export const USE_TOOL_DESCRIPTION = 'Run a tool that `tool_search` described to you. `name` is its exact name, and `input` is what it takes, as the text of a JSON object.';
/** What `tool_search` says of itself where it answers in words. */
export const SEARCH_IN_WORDS = `# Tool discovery

Finds the tools you were not given at the start, such as those of MCP servers, and answers with what each one does and takes. Run them with \`${USE_TOOL}\` from your next step on.

\`query\` takes the exact names of the tools, several at once, or words to search for.`;

/**
 * Whether the provider reads the whole conversation again when a tool is added to it. Pi writes the tool where the
 * conversation stands only for a model it knows takes it there, as pi-ai builds each API's requests. For any other it
 * goes at the top. A model that picks another for each request (`pi-virtual`) has no answer of its own, so it counts as one that does not.
 */
export function readsAgain(model) {
  if (!model?.api || model.api === 'pi-virtual') return false;
  const takes = model.compat ?? {};
  if (!takes.supportsMidConvoSystemMessages) return true;
  switch (model.api) {
    case 'anthropic-messages': return !takes.supportsMidConvoToolChanges;
    case 'openai-completions': return !takes.supportsMidConvoToolAdditions;
    case 'openai-responses':
    case 'openai-codex-responses':
    case 'azure-openai-responses': return !takes.supportsAdditionalTools && !takes.supportsToolSearch;
    default: return true;
  }
}

const heading = name => `## ${name}\n`;

/** A tool's instructions in words: all that its place on the list and its rules in the prompt would have said. */
export const inWords = ({ name, description = '', parameters, promptGuidelines = [] }) => [
  `${heading(name)}${description.trim()}`,
  ...(promptGuidelines.length ? [promptGuidelines.map(rule => `- ${rule}`).join('\n')] : []),
  `Its \`input\`: ${JSON.stringify(parameters)}`,
].join('\n\n');

/** The tools these messages describe in words. An extension may cut an old answer short, so only what is still there counts. */
export function describedIn(messages) {
  const described = new Set();
  for (const { role, details, content } of messages) {
    if (role !== 'toolResult' || !Array.isArray(details?.described) || !Array.isArray(content)) continue;
    const words = content.map(part => part.text ?? '').join('');
    for (const name of details.described) if (words.includes(heading(name))) described.add(name);
  }
  return described;
}

/** What `use_tool` was given for the tool it runs, or a failure that says what is wrong with it. */
export function readInput(name, input) {
  let given;
  try {
    given = JSON.parse(input.trim() || '{}');
  } catch (error) {
    throw Error(`\`input\` is not JSON (${error.message}), so ${name} did not run. Give what it takes as the text of a JSON object.`);
  }
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw Error(`\`input\` has to be a JSON object, so ${name} did not run.`);
  return given;
}

/** The call that a `use_tool` call stands for, for a reader that shows or counts calls, or null when it names none. */
export function callInside(args) {
  if (typeof args?.name !== 'string' || !args.name) return null;
  try {
    return { name: args.name, args: readInput(args.name, args.input ?? '') };
  } catch {
    return { name: args.name, args: args.input };
  }
}
