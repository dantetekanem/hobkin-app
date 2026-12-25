import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as sdk from '@earendil-works/pi-coding-agent';

/**
 * The path hobkin loads with `--extension`, last, into every run with tools (`namingExtensions` in `harnesses.mjs`), and
 * that a user can name in Pi's own settings. A conversation starts with the tools every job uses. The rest wait: the
 * prompt lists them by name, `tool_search` loads them, and a script calls them at once. 103-lean-start.
 */
export const toolLoadingExtension = fileURLToPath(import.meta.url);
/** The prompt section that lists the tools that wait. */
export const MORE_TOOLS = 'more_tools';
/** The prompt section for words an extension added to the end of the whole prompt. */
const ADDED_RULES = 'added_rules';

const listLead = readFileSync(new URL('../prompts/more-tools.md', import.meta.url), 'utf8').trim();
const TOOL_SEARCH = 'tool_search';
const CODEMODE = 'codemode';
/**
 * Loaded from the start: files, the shell and code search, scripts, the tools that load others, the main chat's question,
 * and the ones a run ends with. Anything else that is loaded before the conversation begins waits.
 */
const FROM_THE_START = new Set([
  'read', 'bash', 'powershell', 'edit', 'write', 'agentic_search',
  CODEMODE, TOOL_SEARCH, 'load_skill', 'web_enable', 'ask_question', 'hobkin_done', 'hobkin_quiet',
]);
// The shell does the same, so these wait where there is one.
const IN_THE_SHELL = new Set(['grep', 'find', 'ls']);
// Waiting costs an extra step when a tool is needed, so tools that are shorter than this altogether are just loaded.
const WORTH_WAITING_CHARS = 6000;
const MOST_ABOUT_CHARS = 110;

const declarationChars = ({ name, description, parameters }) => JSON.stringify({ name, description, parameters }).length;
/** A tool the user's MCP settings place already has its own rule for when it is loaded. */
const placedByPi = tool => tool.exposure !== 'direct' || Boolean(tool.namespace) || tool.name.startsWith('mcp__');

/** What a tool does, in one line: the sentences its description starts with, as many as fit. */
function about(description = '') {
  const words = description.replace(/^#+ .*$/gm, '').trim().replace(/^[-*] /, '').replace(/([^\s.!?:;])\s*\n\s*[-*] /g, '$1. ')
    .replace(/\s+/g, ' ');
  const sentences = words.match(/.+?(?:[.!?](?=\s|$)|$)\s*/g) ?? [];
  let line = '';
  for (const sentence of sentences) {
    if (line && line.length + sentence.trimEnd().length > MOST_ABOUT_CHARS) break;
    line += sentence;
  }
  line = line.trimEnd();
  if (line.length <= MOST_ABOUT_CHARS) return line;
  return `${line.slice(0, MOST_ABOUT_CHARS).replace(/\s+\S*$/, '').replace(/[,;:(]$/, '')}…`;
}

/** Every system message on the conversation's branch, those from before a compaction included. */
const systemMessages = ctx => ctx.sessionManager.getBranch()
  .flatMap(entry => (entry.type === 'message' && entry.message.role === 'system' ? [entry.message] : []));

const names = tools => (tools ?? []).map(tool => tool.name);

/** The tools the conversation has declared and not taken back, in the order it declared them. */
function declaredBy(messages) {
  const declared = new Set();
  for (const { toolsAdded, toolsRemoved } of messages) {
    for (const name of names(toolsRemoved)) declared.delete(name);
    for (const name of names(toolsAdded)) declared.add(name);
  }
  return declared;
}

/** The tools the conversation's own list names. */
function listedBy(messages) {
  const list = messages.map(({ sections }) => sections?.[MORE_TOOLS]).findLast(words => typeof words === 'string') ?? '';
  return new Set([...list.matchAll(/^- ([\w.-]+): /gm)].map(([, name]) => name));
}

const quotedOrMember = /\btools\s*(?:\?\.|\.)\s*([\w$]+)|(["'`])([\w.-]+)\2/g;
const destructured = /\{([^{}]*)\}\s*=\s*tools\b/g;
/** The names a script may call: members of `tools`, names it takes out of it, and any text that is only a name. */
function namesInScript(code) {
  const found = new Set();
  for (const [, member, , quoted] of code.matchAll(quotedOrMember)) found.add(member ?? quoted);
  for (const [, inside] of code.matchAll(destructured)) for (const name of inside.match(/[\w$]+/g) ?? []) found.add(name);
  return found;
}

/**
 * An extension that only added words after Pi's prompt has set the whole prompt, so Pi would send the conversation again
 * from its first word each time a tool is loaded. Its words become a section instead, and Pi keeps what it already sent.
 */
function keepSections(event) {
  const options = event.systemPromptOptions;
  const whole = options.forceSystemPrompt;
  if (whole === undefined) return;
  options.forceSystemPrompt = undefined;
  const own = event.systemPrompt;
  if (whole.startsWith(own)) {
    const added = whole.slice(own.length).trim();
    if (added) options.sections[ADDED_RULES] = added;
  } else {
    options.forceSystemPrompt = whole;
  }
}

/** Pi names a dozen files of its documentation on every request. Each is named for its subject, so the folder's own listing says the same. */
function shortenDocs({ systemPrompt, systemPromptOptions: options }) {
  if (options.forceSystemPrompt !== undefined) return;
  const [, whole] = systemPrompt.match(/<docs>\n([\s\S]*?)\n<\/docs>/) ?? [];
  const docs = whole?.replace(/^- When asked about: .*$/m, '- Additional docs has a file for each subject, such as extensions, models or mcp: list it to choose');
  if (docs !== whole) options.sections.docs = docs;
}

/** The extension, and whether a tool waits in its conversation, for a chat that checks its own tools (`pi-session.mjs`). */
export function createToolLoading() {
  // The tools this conversation does not load by itself, and the text that lists them.
  let waiting = new Set();
  let list = '';

  function extension(pi) {
    // A launcher may start an older Pi, which has no search of its own to build on. Its tools all stay loaded.
    if (typeof sdk.createToolSearchExtension !== 'function') return;
    // What was registered and loaded when the conversation opened, until its first turn decides what waits.
    let opened = null;

    const load = asked => {
      const active = pi.getActiveTools();
      const missing = [...asked].filter(name => waiting.has(name) && !active.includes(name));
      if (missing.length) pi.setActiveTools([...active, ...missing]);
      return missing;
    };

    // Pi's own search, which also finds the tools that wait here. It ranks words; exact names are loaded as given.
    sdk.createToolSearchExtension()({
      getActiveTools: () => pi.getActiveTools(),
      setActiveTools: active => pi.setActiveTools(active),
      getAllTools: () => pi.getAllTools().map(tool => (waiting.has(tool.name) ? { ...tool, exposure: 'deferred' } : tool)),
      registerTool: search => pi.registerTool({
        ...search,
        defaultActive: true,
        description: `${search.description}\n\n\`query\` takes the exact names of the tools to load, several at once, or words to search for.`,
        async execute(id, params, ...rest) {
          const asked = [...new Set(params.query.match(/[\w.-]+/g) ?? [])].filter(name => waiting.has(name));
          if (!asked.length) return search.execute(id, params, ...rest);
          const loaded = load(asked);
          const before = asked.filter(name => !loaded.includes(name));
          const described = new Map(pi.getAllTools().map(tool => [tool.name, about(tool.description)]));
          const text = [
            ...(loaded.length ? [`Loaded ${loaded.length} tool${loaded.length === 1 ? '' : 's'}. They are available from your next call:`, ...loaded.map(name => `- ${name}: ${described.get(name)}`)] : []),
            ...(before.length ? [`Already loaded: ${before.join(', ')}. Call ${before.length === 1 ? 'it' : 'them'} directly.`] : []),
          ].join('\n');
          return { content: [{ type: 'text', text }], details: { loaded } };
        },
      }),
    });

    // Pi loads every tool it registers, and does so again for the ones a reopened conversation never mentioned.
    const reopen = () => {
      opened = { registered: new Set(names(pi.getAllTools())), active: new Set(pi.getActiveTools()) };
      waiting = new Set();
      list = '';
    };
    pi.on('session_start', reopen);
    pi.on('session_tree', reopen);

    /**
     * Decides once, as the conversation's first turn here begins, so it sees every tool the other extensions registered.
     * Only what Pi loaded by itself waits: a tool the conversation has declared stays loaded, and so does one switched on
     * since it opened. After a restart the prompt reads as it did: the list names the tools it named before, one its own
     * extension hides on reopening included, and the loaded tools come back in the order they were declared.
     */
    const decide = ctx => {
      const { registered, active: loadedAtOpen } = opened;
      opened = null;
      const active = pi.getActiveTools();
      if (!active.includes(TOOL_SEARCH)) return;
      const history = systemMessages(ctx);
      const declaredFirst = new Set(names(history[0]?.toolsAdded));
      const declared = declaredBy(history);
      const listed = listedBy(history);
      const shell = active.includes('bash') || active.includes('powershell');
      const always = name => FROM_THE_START.has(name) || (!shell && IN_THE_SHELL.has(name));
      const switchedOn = name => registered.has(name) && !loadedAtOpen.has(name);
      const loadedByPi = name => active.includes(name) && !switchedOn(name) && !declared.has(name);
      const could = pi.getAllTools().filter(tool => !always(tool.name) && !placedByPi(tool) && !declaredFirst.has(tool.name)
        && (listed.has(tool.name) || loadedByPi(tool.name)));
      if (could.reduce((sum, tool) => sum + declarationChars(tool), 0) < WORTH_WAITING_CHARS) return;
      waiting = new Set(names(could));
      list = `${listLead}\n\n${could.map(tool => `- ${tool.name}: ${about(tool.description)}`).join('\n')}`;
      const kept = active.filter(name => !waiting.has(name) || declared.has(name) || switchedOn(name));
      // Pi leaves the tools that are on where they are, so only starting from none puts them in another order.
      if (declared.size) pi.setActiveTools([]);
      pi.setActiveTools([...[...declared].filter(name => kept.includes(name)), ...kept.filter(name => !declared.has(name))]);
    };

    pi.on('before_agent_start', (event, ctx) => {
      keepSections(event);
      shortenDocs(event);
      if (opened) decide(ctx);
      if (!list) return;
      const options = event.systemPromptOptions;
      if (options.forceSystemPrompt === undefined) options.sections[MORE_TOOLS] = list;
      else options.forceSystemPrompt = `${options.forceSystemPrompt}\n\n${list}`;
    });

    // A script reaches only loaded tools, so the ones it names are loaded before it runs.
    pi.on('tool_call', event => {
      if (event.toolName === CODEMODE && typeof event.input?.code === 'string') load(namesInScript(event.input.code));
    });

    // A tool called too early, from its line in the list, does not run: the model has not seen what it takes. It is
    // loaded, and Pi's answer that there is no such tool becomes one that says to call it again.
    pi.on('message_end', ({ message }) => {
      const { role, toolName, content } = message;
      if (role !== 'toolResult' || !waiting.has(toolName) || content?.[0]?.text !== `Tool ${toolName} not found`) return undefined;
      load([toolName]);
      const text = `${toolName} was not loaded yet, so this call did not run. It is loaded now: read what it takes and call it again.`;
      return { message: { ...message, content: [{ type: 'text', text }] } };
    });
  }

  return { extension, waits: name => waiting.has(name) };
}

export default pi => createToolLoading().extension(pi);
