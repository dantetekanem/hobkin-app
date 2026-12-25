import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAgentSession, createCodemodeExtension, createToolSearchExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { stream as streamGemini } from '@earendil-works/pi-ai/api/google-interactions';
import { getModels } from '@earendil-works/pi-ai/compat';
import { Type } from 'typebox';
import { initialize } from '../src/cli/config.mjs';
import { openPiSession } from '../src/cli/pi-session.mjs';
import toolLoading, { MORE_TOOLS } from '../src/cli/tool-loading-extension.mjs';
import { readsAgain, USE_TOOL } from '../src/cli/use-tool.mjs';
import { isolatePiHome } from './helpers/pi-session.mjs';

const model = {
  id: 'local', name: 'Synthetic', provider: 'fixture', api: 'openai-completions', baseUrl: 'https://invalid.test',
  reasoning: true, input: ['text'], contextWindow: 200000, maxTokens: 2048,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  // It takes a new tool where the conversation stands, as OpenAI's and Anthropic's newer models do.
  compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true },
};
/** Google reads the whole conversation again whenever a request's tools change. */
const gemini = { ...model, id: 'gemini-4-neon', provider: 'google-ai-ultra', api: 'google-interactions', compat: undefined };
const LOADED_AT_START = ['read', 'bash', 'edit', 'write', 'codemode', 'tool_search'];

/** A tool whose declaration is as long as the ones agents rarely need, and which says what it was given. */
const longTool = (name, about, extra = {}) => ({
  name, label: name, description: `${about} It has many rules${', which an agent only needs once it uses the tool'.repeat(50)}.`,
  parameters: Type.Object({ words: Type.Optional(Type.String()) }),
  async execute(_id, { words = '' }) { return { content: [{ type: 'text', text: `${name} ran: ${words}` }], details: {} }; },
  ...extra,
});
const people = pi => {
  pi.registerTool(longTool('book_table', 'Book a table at a restaurant.', { promptSnippet: 'Book a table', promptGuidelines: ['Ask how many people before book_table.'] }));
  pi.registerTool(longTool('send_parcel', 'Send a parcel by courier.'));
  pi.registerTool(longTool('read_meter', 'Read the electricity meter.'));
};
const withScripts = pi => pi.on('session_start', () => pi.setActiveTools([...pi.getActiveTools(), 'codemode']));

/** A real Pi session with Pi's own code and search tools, the given extensions, then hobkin's tool loading last. */
async function piWith(t, { extensions = [people], root = mkdtempSync(join(tmpdir(), 'hobkin-tool-loading-')), sessionManager, instructions, tools, on = model, compaction = { enabled: false } } = {}) {
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, 'agent');
  mkdirSync(agentDir, { recursive: true });
  isolatePiHome(t, agentDir);
  if (instructions) writeFileSync(join(agentDir, 'AGENTS.md'), instructions);
  const models = await ModelRuntime.create({
    authPath: join(root, 'auth.json'), modelsPath: null, modelsStorePath: join(root, 'models.json'), allowModelNetwork: false, refreshOnCreate: false,
  });
  models.getModel = () => on;
  models.streamSimple = () => { throw Error('No provider call allowed'); };
  models.hasConfiguredAuth = () => true;
  models.checkAuth = async () => ({ available: true });
  const settingsManager = SettingsManager.inMemory({ compaction, retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd: root, agentDir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: !instructions,
    additionalExtensionPaths: ['builtin:codemode', 'builtin:tool-search'],
    extensionFactories: [
      { name: 'codemode', factory: createCodemodeExtension(), builtin: true, replaceable: true },
      { name: 'tool-search', factory: createToolSearchExtension(), builtin: true, replaceable: true },
      withScripts, ...extensions, toolLoading,
    ],
  });
  await resourceLoader.reload();
  const errors = [];
  const { session } = await createAgentSession({
    cwd: root, agentDir, sessionManager: sessionManager ?? SessionManager.create(root, join(root, 'sessions')), resourceLoader, settingsManager,
    modelRuntime: models, model: on, ...(tools ? { tools } : {}),
  });
  t.after(() => session.dispose());
  await session.bindExtensions({ onError: error => errors.push(error) });
  return { session, root, errors };
}

/**
 * Plays the model: each entry of `steps` is one reply's tool calls, then it says it is done. Answers with what each request
 * carried, and in `contexts` the conversation it was built from. `used` is how many tokens each reply says the conversation has.
 */
function script(session, steps, { used = 2 } = {}) {
  const requests = [];
  requests.contexts = [];
  session.agent.streamFunction = (asked, context) => {
    const calls = steps[requests.length] ?? [];
    requests.contexts.push(structuredClone(context));
    requests.push(structuredClone(context.messages.filter(message => message.role === 'system').map(({ toolsAdded, toolsRemoved, sections, content }) => (
      { added: (toolsAdded ?? []).map(tool => tool.name), removed: (toolsRemoved ?? []).map(tool => tool.name), sections: sections ?? {}, content }))));
    const message = {
      role: 'assistant', api: asked.api, provider: asked.provider, model: asked.id,
      content: calls.length ? calls.map(([name, args], at) => ({ type: 'toolCall', id: `call-${requests.length}-${at}`, name, arguments: args })) : [{ type: 'text', text: 'Done.' }],
      stopReason: calls.length ? 'toolUse' : 'stop', timestamp: Date.now(),
      usage: { input: used - 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: used, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => { stream.push({ type: 'done', reason: message.stopReason, message }); stream.end(); });
    return stream;
  };
  return requests;
}
const declared = request => {
  const names = new Set();
  for (const { added, removed } of request) { removed.forEach(name => names.delete(name)); added.forEach(name => names.add(name)); }
  return [...names];
};
const listed = request => request.map(message => message.sections[MORE_TOOLS]).findLast(text => typeof text === 'string') ?? '';
const results = session => session.messages.filter(message => message.role === 'toolResult');
const textOf = result => result.content.map(part => part.text ?? '').join('');
const say = (session, words) => session.prompt(words, { preflightResult() {} });

test('a conversation starts with the tools every job uses, and lists the rest by name', async t => {
  const { session, errors } = await piWith(t);
  const requests = script(session, []);
  await say(session, 'hi');

  assert.deepEqual(declared(requests[0]).sort(), [...LOADED_AT_START].sort());
  assert.match(listed(requests[0]), /^- book_table: Book a table at a restaurant\.$/m);
  assert.match(listed(requests[0]), /^- send_parcel: Send a parcel by courier\.$/m);
  assert.doesNotMatch(JSON.stringify(requests[0]), /Ask how many people/, 'a waiting tool keeps its rules until it is loaded');
  assert.deepEqual(errors, []);
});

test("Pi's documentation is named by its folder, which has every file Pi names one by one", async t => {
  const { session } = await piWith(t);
  const whole = session.systemPrompt.match(/<docs>\n([\s\S]*?)\n<\/docs>/)[1];
  const requests = script(session, []);
  await say(session, 'hi');

  const docs = requests[0][0].sections.docs;
  const folder = docs.match(/^- Additional docs: (.+)$/m)[1];
  const files = [...whole.matchAll(/\bdocs\/([\w-]+\.md)\b/g)].map(([, file]) => file);
  assert.ok(files.length > 5 && files.every(file => existsSync(join(folder, file))), files.join(' '));
  assert.doesNotMatch(docs, /[\w-]+\.md\)/);
  assert.ok(docs.length < whole.length - 400, `${whole.length} characters, now ${docs.length}`);
});

test('grep, find and ls wait only where the shell does the same', async t => {
  const withShell = await piWith(t, { tools: ['read', 'bash', 'grep', 'find', 'ls', 'codemode', 'tool_search', 'book_table', 'send_parcel', 'read_meter'] });
  const first = script(withShell.session, []);
  await say(withShell.session, 'hi');
  assert.deepEqual(declared(first[0]).sort(), ['bash', 'codemode', 'read', 'tool_search']);
  assert.match(listed(first[0]), /^- grep: /m);

  const readOnly = await piWith(t, { tools: ['read', 'grep', 'find', 'ls', 'codemode', 'tool_search', 'book_table', 'send_parcel', 'read_meter'] });
  const second = script(readOnly.session, []);
  await say(readOnly.session, 'hi');
  assert.deepEqual(declared(second[0]).sort(), ['codemode', 'find', 'grep', 'ls', 'read', 'tool_search']);
});

test('the list says in one short line what a waiting tool does', async t => {
  const described = (name, description) => pi => pi.registerTool({ ...longTool(name, ''), description });
  const { session } = await piWith(t, { extensions: [
    people,
    described('start_helper', 'Start a helper. Choose it by how hard the job is. Then give it the goal, the decisions made so far, the files it may change, and what you expect back.'),
    described('stop_job', '# Stopping\n- Stops a job by its ID\n- Takes the job ID\n- Answers whether it worked'),
    described('paint', `Paint ${'a very long picture '.repeat(20)}`),
  ] });
  const requests = script(session, []);
  await say(session, 'hi');

  assert.match(listed(requests[0]), /^- start_helper: Start a helper\. Choose it by how hard the job is\.$/m);
  assert.match(listed(requests[0]), /^- stop_job: Stops a job by its ID\. Takes the job ID\. Answers whether it worked$/m);
  assert.match(listed(requests[0]), /^- paint: Paint a very long picture .{60,100}…$/m);
});

test('tool_search loads exactly the tools it is given by name, and what was sent before stays as it was', async t => {
  const { session } = await piWith(t);
  const requests = script(session, [[['tool_search', { query: 'book_table, read_meter' }]], [['book_table', { words: 'for two' }]]]);
  await say(session, 'Book me a table.');

  const [loaded, booked] = results(session);
  assert.match(textOf(loaded), /book_table/);
  assert.equal(textOf(booked), 'book_table ran: for two');
  assert.deepEqual(declared(requests[1]).sort(), [...LOADED_AT_START, 'book_table', 'read_meter'].sort());
  assert.deepEqual(requests[1][0], requests[0][0], 'loading adds to the conversation and rewrites none of it');
  assert.match(JSON.stringify(requests[1].slice(1)), /Ask how many people before book_table/);
});

test('tool_search finds a tool from words, among the waiting ones and those Pi itself defers', async t => {
  const later = pi => pi.registerTool(longTool('weather_radar', 'Show the rain radar for a city.', { exposure: 'deferred' }));
  const { session } = await piWith(t, { extensions: [people, later] });
  const requests = script(session, [[['tool_search', { query: 'courier parcel', limit: 1 }]], [['tool_search', { query: 'rain radar', limit: 1 }]]]);
  await say(session, 'Send this and tell me if it rains.');

  assert.deepEqual(declared(requests[2]).filter(name => !LOADED_AT_START.includes(name)), ['send_parcel', 'weather_radar']);
});

test('asking for a tool that is already loaded says so instead of finding nothing', async t => {
  const { session } = await piWith(t);
  script(session, [[['tool_search', { query: 'send_parcel' }]], [['tool_search', { query: 'send_parcel' }]]]);
  await say(session, 'Send it.');
  assert.match(textOf(results(session)[1]), /already loaded/i);
});

test('a waiting tool called before it is loaded is loaded for the next step, and the answer says to call it again', async t => {
  const { session, errors } = await piWith(t);
  const requests = script(session, [[['book_table', { words: 'a guess' }]], [['book_table', { words: 'for two' }]], [['no_such_tool', {}]]]);
  await say(session, 'Book me a table.');

  const [early, booked, unknown] = results(session);
  assert.equal(early.isError, true);
  assert.match(textOf(early), /book_table .*call it again/i);
  assert.doesNotMatch(textOf(early), /not found/);
  assert.ok(declared(requests[1]).includes('book_table'));
  assert.equal(textOf(booked), 'book_table ran: for two', 'its first call was a guess from one line, so only the second one runs');
  assert.match(textOf(unknown), /not found/);
  assert.deepEqual(errors, []);
});

test('a tool loaded and called in the same step is called again in the next one', async t => {
  const { session } = await piWith(t);
  script(session, [[['tool_search', { query: 'book_table' }], ['book_table', { words: 'early' }]], [['book_table', { words: 'for two' }]]]);
  await say(session, 'Book me a table.');
  assert.match(textOf(results(session)[1]), /call it again/i);
  assert.equal(textOf(results(session)[2]), 'book_table ran: for two');
});

test('a script calls a waiting tool by name without loading it first', async t => {
  const { session } = await piWith(t);
  script(session, [[['codemode', { code: 'const said = await tools.read_meter({ words: "now" }); return said;' }]]]);
  await say(session, 'Read the meter.');
  const [ran] = results(session);
  assert.notEqual(ran.isError, true, textOf(ran));
  assert.match(textOf(ran), /read_meter ran: now/);
});

test('a script that only builds the name of a waiting tool can still call it', async t => {
  const { session } = await piWith(t);
  script(session, [[['codemode', { code: 'const out = []; for (const name of ["book_table", "send_parcel"]) out.push(await tools[name]({ words: "x" })); return out;' }]]]);
  await say(session, 'Do both.');
  const [ran] = results(session);
  assert.match(textOf(ran), /book_table ran: x/);
  assert.match(textOf(ran), /send_parcel ran: x/);
});

test('a reopened conversation keeps the tools it loaded, and the others still wait', async t => {
  const first = await piWith(t);
  script(first.session, [[['tool_search', { query: 'book_table' }]]]);
  await say(first.session, 'Book a table.');
  const file = first.session.sessionFile;
  first.session.dispose();

  const second = await piWith(t, { root: first.root, sessionManager: SessionManager.open(file) });
  const requests = script(second.session, []);
  await say(second.session, 'Thanks.');

  assert.deepEqual(declared(requests[0]).sort(), [...LOADED_AT_START, 'book_table'].sort());
  const lists = requests[0].filter(message => MORE_TOOLS in message.sections);
  assert.equal(lists.length, 1, 'the list is the same text after a restart, so it is not sent again');
});

test('a reopened conversation sends nothing again: the tools it loaded come back in the order it loaded them', async t => {
  const ruled = pi => {
    for (const [name, rule] of [['water_plants', 'Water the plants in the morning.'], ['feed_cat', 'Feed the cat twice.']]) {
      pi.registerTool(longTool(name, `Do ${name}.`, { promptSnippet: `Do ${name}`, promptGuidelines: [rule] }));
    }
  };
  const first = await piWith(t, { extensions: [people, ruled] });
  const before = script(first.session, [[['tool_search', { query: 'feed_cat' }]], [['tool_search', { query: 'water_plants' }]]]);
  await say(first.session, 'Look after the house.');
  const file = first.session.sessionFile;
  first.session.dispose();

  const second = await piWith(t, { extensions: [people, ruled], root: first.root, sessionManager: SessionManager.open(file) });
  const after = script(second.session, []);
  await say(second.session, 'Thanks.');
  assert.deepEqual(after[0], before.at(-1));
  assert.doesNotMatch(JSON.stringify(after.contexts), /use_tool/);
});

test('a waiting tool that its own extension hides when the conversation is reopened can still be loaded', async t => {
  // As pi-web-access does on a model that cannot add tools cheaply: on at first, and off in a conversation that never declared it.
  const radio = pi => {
    pi.registerTool(longTool('play_radio', 'Play a radio station.'));
    pi.on('session_start', (_event, ctx) => {
      const declaredTools = ctx.sessionManager.getBranch().flatMap(entry => entry.message?.toolsAdded ?? []);
      if (declaredTools.length && !declaredTools.some(tool => tool.name === 'play_radio')) pi.setActiveTools(pi.getActiveTools().filter(name => name !== 'play_radio'));
    });
  };
  const first = await piWith(t, { extensions: [people, radio] });
  const before = script(first.session, []);
  await say(first.session, 'hi');
  assert.match(listed(before[0]), /^- play_radio: /m);
  const file = first.session.sessionFile;
  first.session.dispose();

  const second = await piWith(t, { extensions: [people, radio], root: first.root, sessionManager: SessionManager.open(file) });
  const after = script(second.session, [[['tool_search', { query: 'play_radio' }]], [['play_radio', { words: 'jazz' }]]]);
  await say(second.session, 'Play some jazz.');
  assert.deepEqual(after[0], before[0], 'the list is the same text as before');
  assert.equal(textOf(results(second.session).at(-1)), 'play_radio ran: jazz');
});

test('a tool switched on by hand stays on, whether or not the list names it, and never changes the list', async t => {
  const spare = pi => {
    pi.registerTool(longTool('play_radio', 'Play a radio station.'));
    pi.on('session_start', () => pi.setActiveTools(pi.getActiveTools().filter(name => name !== 'play_radio')));
  };
  const first = await piWith(t, { extensions: [people, spare] });
  const before = script(first.session, []);
  await say(first.session, 'hi');
  assert.doesNotMatch(listed(before[0]), /play_radio/, 'its own extension keeps it off');
  const file = first.session.sessionFile;
  first.session.dispose();

  const second = await piWith(t, { extensions: [people, spare], root: first.root, sessionManager: SessionManager.open(file) });
  second.session.setActiveToolsByName([...second.session.getActiveToolNames(), 'play_radio']);
  const after = script(second.session, []);
  await say(second.session, 'Now with music.');
  assert.ok(declared(after[0]).includes('play_radio'));
  second.session.dispose();

  const third = await piWith(t, { extensions: [people, spare], root: first.root, sessionManager: SessionManager.open(file) });
  third.session.setActiveToolsByName([...third.session.getActiveToolNames().filter(name => name !== 'send_parcel'), 'play_radio']);
  third.session.setActiveToolsByName([...third.session.getActiveToolNames(), 'send_parcel']);
  const last = script(third.session, []);
  await say(third.session, 'Send it.');
  assert.ok(declared(last[0]).includes('play_radio'));
  assert.equal(listed(last[0]), listed(before[0]));
});

test('a conversation that already declared every tool keeps them all, and gets no list', async t => {
  const before = await piWith(t, { extensions: [people] });
  const manager = SessionManager.create(before.root, join(before.root, 'older'));
  const every = before.session.getAllTools().filter(tool => [...LOADED_AT_START, 'book_table', 'send_parcel', 'read_meter'].includes(tool.name));
  manager.appendMessage({ role: 'system', content: '', sections: { preamble: 'Before.' }, toolsAdded: every.map(({ name, description, parameters }) => ({ name, description, parameters })), timestamp: 1 });
  manager.appendMessage({ role: 'user', content: 'Before.', timestamp: 2 });
  before.session.dispose();

  const { session } = await piWith(t, { root: before.root, sessionManager: manager });
  const requests = script(session, []);
  await say(session, 'Go on.');
  assert.deepEqual(declared(requests[0]).sort(), [...LOADED_AT_START, 'book_table', 'send_parcel', 'read_meter'].sort());
  assert.equal(listed(requests[0]), '');
});

test('a few short tools are not worth an extra step, so they stay loaded', async t => {
  const small = pi => pi.registerTool({ ...longTool('tell_time', 'x'), description: 'Tell the time.' });
  const { session } = await piWith(t, { extensions: [small] });
  const requests = script(session, []);
  await say(session, 'hi');
  assert.ok(declared(requests[0]).includes('tell_time'));
  assert.equal(listed(requests[0]), '');
});

test('without a way to load them, every tool is loaded from the start', async t => {
  const { session } = await piWith(t, { tools: ['read', 'bash', 'book_table', 'send_parcel', 'read_meter'] });
  const requests = script(session, []);
  await say(session, 'hi');
  assert.deepEqual(declared(requests[0]).sort(), ['bash', 'book_table', 'read', 'read_meter', 'send_parcel']);
  assert.equal(listed(requests[0]), '');
});

test('a tool switched on after the start, by a command or an extension, stays on', async t => {
  let api;
  const trial = pi => { api = pi; pi.registerTool({ ...longTool('run_trial', 'Run a trial.'), defaultActive: false }); };
  const { session } = await piWith(t, { extensions: [people, trial] });
  api.setActiveTools([...api.getActiveTools(), 'run_trial']);
  const requests = script(session, []);
  await say(session, 'Try it.');
  assert.ok(declared(requests[0]).includes('run_trial'));
  assert.ok(!declared(requests[0]).includes('book_table'));
});

test('words another extension adds to the end of the prompt become a section, so loading a tool never re-sends the conversation', async t => {
  const pushy = pi => pi.on('before_agent_start', event => ({ systemPrompt: `${event.systemPrompt}\n\nAlways say please.` }));
  const { session } = await piWith(t, { extensions: [people, pushy] });
  const requests = script(session, [[['tool_search', { query: 'book_table' }]]]);
  await say(session, 'Book.');

  assert.match(JSON.stringify(requests[0][0].sections), /Always say please\./);
  assert.equal(requests[0].length, 1);
  assert.deepEqual(requests[1][0], requests[0][0]);
});

test('a prompt another extension wrote whole is left as it is, with the list of waiting tools at its end', async t => {
  const own = pi => pi.on('before_agent_start', () => ({ systemPrompt: 'You are a parrot.' }));
  const { session } = await piWith(t, { extensions: [people, own] });
  const requests = script(session, []);
  await say(session, 'hi');
  assert.match(requests[0][0].content, /^You are a parrot\./);
  assert.match(requests[0][0].content, /- book_table: Book a table at a restaurant\./);
});

/** What Pi would send Google for each request, as text in the order Google reads it, with its tools. Nothing is sent. */
async function sentToGoogle({ contexts }) {
  const bodies = [];
  for (const context of contexts) {
    await streamGemini(gemini, context, { headers: { authorization: 'none' }, onPayload: body => { bodies.push(body); throw Error('Not sent.'); } }).result();
  }
  return bodies.map(({ tools, system_instruction: prompt, input }) => (
    { tools: tools.map(tool => tool.name), prompt, text: `${JSON.stringify(tools)}\n${prompt}\n${JSON.stringify(input).slice(0, -1)}` }));
}
/** Each request starts with the whole one before it, so Google reads only what was added. */
const onlyAdds = sent => sent.slice(1).forEach(({ text }, at) => {
  assert.ok(text.startsWith(sent[at].text), `request ${at + 2} changes what request ${at + 1} sent`);
});
const useTool = (name, input = {}) => [USE_TOOL, { name, input: JSON.stringify(input) }];

test('on a model that reads the chat again when its tools change, a tool comes as words and one tool runs it', async t => {
  const { session, errors } = await piWith(t, { on: gemini });
  const requests = script(session, [[['tool_search', { query: 'book_table, read_meter' }]], [useTool('book_table', { words: 'for "two" people' })], [useTool('read_meter')]]);
  await say(session, 'Book me a table and read the meter.');

  const [described, booked, read] = results(session);
  assert.match(textOf(described), /Book a table at a restaurant\. It has many rules/);
  assert.match(textOf(described), /Ask how many people before book_table\./);
  assert.match(textOf(described), /"words":\{"type":"string"\}/);
  assert.match(textOf(described), /use_tool/);
  assert.equal(textOf(booked), 'book_table ran: for "two" people');
  assert.equal(textOf(read), 'read_meter ran: ');
  const sent = await sentToGoogle(requests);
  onlyAdds(sent);
  assert.deepEqual(sent[0].tools.toSorted(), [...LOADED_AT_START, USE_TOOL].toSorted());
  assert.match(sent[0].prompt, /- book_table: Book a table at a restaurant\./);
  assert.match(sent[0].prompt, /run it with `use_tool`/);
  assert.deepEqual(errors, []);
});

test('what a tool answers comes back whole through use_tool: a picture, its details, a failure and a wrong input', async t => {
  const camera = pi => {
    pi.registerTool({ ...longTool('take_picture', 'Take a picture.'), async execute() {
      return { content: [{ type: 'text', text: 'Here.' }, { type: 'image', data: 'aGk=', mimeType: 'image/png' }], details: { taken: 1 }, terminate: false };
    } });
    pi.registerTool({ ...longTool('open_gate', 'Open the gate.'), async execute() { throw Error('The gate is stuck.'); } });
  };
  const { session } = await piWith(t, { extensions: [people, camera], on: gemini });
  script(session, [[['tool_search', { query: 'take_picture open_gate book_table' }]], [
    useTool('take_picture'), useTool('open_gate'), useTool('book_table', { words: ['for', 'two'] }),
    [USE_TOOL, { name: 'book_table', input: '{words' }], [USE_TOOL, { name: 'book_table', input: '["for two"]' }], [USE_TOOL, { name: 'book_table', input: { words: 'for two' } }],
  ]]);
  await say(session, 'Look at the gate.');

  const [, picture, gate, wrong, broken, list, whole] = results(session);
  assert.deepEqual(picture.content.map(part => part.type), ['text', 'image']);
  assert.deepEqual(picture.details, { taken: 1 });
  assert.equal(picture.isError, false);
  assert.deepEqual([gate.isError, textOf(gate)], [true, 'The gate is stuck.']);
  assert.deepEqual([wrong, broken, list].map(result => result.isError), [true, true, true]);
  assert.match(textOf(wrong), /Validation failed for tool "book_table"[\s\S]*words/, 'the words a direct call gets');
  assert.match(textOf(broken), /not JSON[\s\S]*book_table did not run/);
  assert.match(textOf(list), /has to be a JSON object/);
  assert.equal(textOf(whole), 'book_table ran: for two', 'an object is as good as its text');
  assert.deepEqual(picture.nestedCalls.calls.map(call => call.name), ['take_picture'], 'Pi keeps what it ran, as it does for a script');
});

test('use_tool runs nothing before the model has read what it takes', async t => {
  const { session } = await piWith(t, { on: gemini });
  const requests = script(session, [
    [useTool('book_table', { words: 'a guess' })],
    [useTool('book_table', { words: 'for two' })],
    [['tool_search', { query: 'send_parcel' }], useTool('send_parcel', { words: 'too soon' })],
    [useTool('send_parcel', { words: 'now' }), useTool('no_such_tool'), useTool('codemode', { code: '1' }), useTool('read', { path: 'none.txt' })],
  ]);
  await say(session, 'Book and send.');

  const [guess, booked, , soon, sent, unknown, script_, read] = results(session);
  assert.equal(guess.isError, true);
  assert.match(textOf(guess), /did not run[\s\S]*Ask how many people before book_table/);
  assert.equal(textOf(booked), 'book_table ran: for two');
  assert.equal(soon.isError, true);
  assert.match(textOf(soon), /did not run/);
  assert.equal(textOf(sent), 'send_parcel ran: now');
  assert.match(textOf(unknown), /no tool named no_such_tool/i);
  assert.match(textOf(script_), /call codemode directly/i);
  assert.match(textOf(read), /none\.txt/, 'a tool on the list runs too, whichever way it was called');
  onlyAdds(await sentToGoogle(requests));
});

test('use_tool reaches only what tool_search could load, so a tool that was switched off stays off', async t => {
  const strict = pi => {
    pi.registerTool({ ...longTool('open_safe', 'Open the safe.'), defaultActive: false });
    pi.registerTool({ ...longTool('spare_key', 'Copy a key.'), exposure: 'hidden' });
    pi.on('session_start', () => pi.setActiveTools(pi.getActiveTools().filter(name => name !== 'write')));
  };
  const { session } = await piWith(t, { extensions: [people, strict], on: gemini });
  const requests = script(session, [[useTool('write', { path: 'a.txt', content: 'x' }), useTool('open_safe'), useTool('spare_key'), ['tool_search', { query: 'open_safe write spare_key' }]], [useTool('open_safe')]]);
  await say(session, 'Open the safe.');

  assert.equal(results(session).length, 5);
  for (const result of results(session)) assert.match(textOf(result), /no tool named|No matching tools/i);
  assert.ok(!session.getActiveToolNames().some(name => ['write', 'open_safe', 'spare_key'].includes(name)));
  onlyAdds(await sentToGoogle(requests));
});

test('a waiting tool called by its own name on such a model answers with what it takes, and runs by either name after that', async t => {
  const { session, errors } = await piWith(t, { on: gemini });
  const requests = script(session, [[['book_table', { words: 'a guess' }]], [useTool('book_table', { words: 'for two' })], [['book_table', { words: 'for three' }]]]);
  await say(session, 'Book me a table.');

  const [early, booked, again] = results(session);
  assert.equal(early.isError, true);
  assert.match(textOf(early), /did not run[\s\S]*Ask how many people before book_table/);
  assert.equal(textOf(booked), 'book_table ran: for two');
  assert.equal(textOf(again), 'book_table ran: for three');
  onlyAdds(await sentToGoogle(requests));
  assert.deepEqual(errors, []);
});

test('a script on such a model borrows a waiting tool, and the next request keeps its list', async t => {
  const { session } = await piWith(t, { on: gemini });
  const code = 'return await tools.read_meter({ words: "now" });';
  const requests = script(session, [
    [['codemode', { code }], ['codemode', { code }], ['tool_search', { query: 'read_meter' }]],
    [['codemode', { code: 'return await tools.send_parcel({ words: "x" });' }]],
    [useTool('read_meter', { words: 'again' }), useTool('send_parcel', { words: 'unread' })],
  ]);
  await say(session, 'Read the meter twice.');

  const [first, second, described, parcel, again, unread] = results(session);
  assert.match(textOf(first), /read_meter ran: now/);
  assert.match(textOf(second), /read_meter ran: now/);
  assert.match(textOf(described), /Read the electricity meter/);
  assert.match(textOf(parcel), /send_parcel ran: x/);
  assert.equal(textOf(again), 'read_meter ran: again');
  assert.match(textOf(unread), /did not run/, 'a script that called it did not show the model what it takes');
  onlyAdds(await sentToGoogle(requests));
});

test('on such a model a search by words describes what it finds, the tools Pi itself defers included', async t => {
  const later = pi => pi.registerTool(longTool('weather_radar', 'Show the rain radar for a city.', { exposure: 'deferred' }));
  const { session } = await piWith(t, { extensions: [people, later], on: gemini });
  const requests = script(session, [
    [useTool('weather_radar', { words: 'a guess' })], [['tool_search', { query: 'courier parcel', limit: 1 }], ['tool_search', { query: 'nothing like this qqq' }]],
    [useTool('weather_radar', { words: 'London' }), useTool('send_parcel', { words: 'a book' })], [['tool_search', { query: 'weather_radar' }]],
  ]);
  await say(session, 'Send this and tell me if it rains.');

  const [guess, found, nothing, radar, parcel, again] = results(session);
  assert.match(textOf(guess), /did not run[\s\S]*Show the rain radar/);
  assert.match(textOf(found), /Send a parcel by courier\. It has many rules/);
  assert.match(textOf(nothing), /No matching tools/);
  assert.equal(textOf(radar), 'weather_radar ran: London');
  assert.equal(textOf(parcel), 'send_parcel ran: a book');
  assert.match(textOf(again), /Show the rain radar/, 'asked again, it says again what the tool takes');
  onlyAdds(await sentToGoogle(requests));
});

test('reopened on such a model, a conversation sends what it sent before and still knows the tools it read about', async t => {
  const first = await piWith(t, { on: gemini });
  const before = script(first.session, [[['tool_search', { query: 'read_meter' }]], [['tool_search', { query: 'book_table' }]]]);
  await say(first.session, 'Look after the house.');
  const file = first.session.sessionFile;
  first.session.dispose();

  const second = await piWith(t, { root: first.root, sessionManager: SessionManager.open(file), on: gemini });
  const after = script(second.session, [[useTool('book_table', { words: 'for two' }), useTool('send_parcel')]]);
  await say(second.session, 'Book a table.');

  const [booked, parcel] = results(second.session).slice(-2);
  assert.equal(textOf(booked), 'book_table ran: for two');
  assert.match(textOf(parcel), /did not run/);
  onlyAdds([...await sentToGoogle(before), ...await sentToGoogle(after)]);
  second.session.dispose();

  const without = await piWith(t, { extensions: [], root: first.root, sessionManager: SessionManager.open(file), on: gemini });
  script(without.session, [[['tool_search', { query: 'book_table' }], useTool('book_table', { words: 'for two' })]]);
  await say(without.session, 'Again, now that its extension is gone.');
  assert.match(textOf(results(without.session).at(-2)), /No matching tools/);
  assert.match(textOf(results(without.session).at(-1)), /no tool named book_table/i);
});

test('a compaction puts the tools whose instructions it dropped on the list, and leaves the others in words', async t => {
  let keptFrom;
  const compactor = pi => {
    pi.on('session_before_compact', ({ preparation, branchEntries }) => {
      const parcel = branchEntries.findLast(({ message }) => message?.content?.some?.(part => part.arguments?.query === 'send_parcel'));
      keptFrom = parcel?.id;
      return keptFrom ? { compaction: { summary: 'A table was booked.', firstKeptEntryId: keptFrom, tokensBefore: preparation.tokensBefore } } : { cancel: true };
    });
  };
  const { session, errors } = await piWith(t, { extensions: [people, compactor], on: gemini, compaction: { enabled: true, keepRecentTokens: 1 } });
  const steps = [[['tool_search', { query: 'book_table' }]], [useTool('book_table', { words: 'for two' })], [['tool_search', { query: 'send_parcel' }]], [['book_table', { words: 'for three' }], useTool('send_parcel', { words: 'a book' })]];
  const requests = script(session, steps, { used: 199_000 });
  await say(session, 'Book a table, then send a parcel.');

  assert.ok(keptFrom, 'the conversation was compacted in the middle of the work');
  const sent = await sentToGoogle(requests);
  onlyAdds(sent.slice(0, 3));
  assert.ok(!sent[2].tools.includes('book_table'));
  assert.ok(sent[3].tools.includes('book_table'), 'the chat is read again anyway, so the tool goes on the list');
  assert.ok(!sent[3].tools.includes('send_parcel'), 'its instructions are still in the conversation');
  assert.deepEqual(results(session).slice(-2).map(textOf), ['book_table ran: for three', 'send_parcel ran: a book']);
  assert.deepEqual(errors, []);
});

test('a change of model keeps every loaded tool, on the list of one and in the words of the other', async t => {
  const { session } = await piWith(t, { on: gemini });
  const first = script(session, [[['tool_search', { query: 'book_table' }]]]);
  await say(session, 'Find the booking tool.');
  assert.ok(!declared(first[1]).includes('book_table'));

  await session.setModel(model);
  const second = script(session, [[['book_table', { words: 'for two' }], ['tool_search', { query: 'read_meter' }], useTool('book_table', { words: 'as before' })]]);
  await say(session, 'Book it.');
  assert.ok(declared(second[0]).includes('book_table'), 'what was in words is on the list');
  assert.ok(!declared(second[0]).includes(USE_TOOL));
  assert.match(listed(second[0]), /load it with `tool_search`/);
  assert.equal(textOf(results(session)[1]), 'book_table ran: for two');
  assert.match(textOf(results(session)[2]), /^Loaded 1 tool\./);
  assert.equal(textOf(results(session)[3]), 'book_table ran: as before', 'a call copied from earlier in the chat still works');

  await session.setModel(gemini);
  const third = script(session, [[['read_meter', { words: 'now' }], ['tool_search', { query: 'read_meter' }], ['tool_search', { query: 'send_parcel' }]], [useTool('send_parcel', { words: 'a book' })]]);
  await say(session, 'Now the meter.');
  const sent = await sentToGoogle(third);
  assert.ok(sent[0].tools.includes('read_meter'), 'what was on the list stays there, and is read once with the change of model');
  assert.ok(sent[0].tools.includes(USE_TOOL));
  assert.ok(!sent[0].tools.includes('book_table'), 'its instructions are in the conversation');
  onlyAdds(sent);
  const [meter, loaded, , parcel] = results(session).slice(-4);
  assert.equal(textOf(meter), 'read_meter ran: now');
  assert.match(textOf(loaded), /already loaded/i);
  assert.equal(textOf(parcel), 'send_parcel ran: a book');
});

test('a change of model in the middle of a step keeps what the step loaded', async t => {
  const switcher = to => pi => pi.registerTool({ ...longTool('switch_model', 'Change the model.'), async execute() {
    await pi.setModel(to);
    return { content: [{ type: 'text', text: 'Changed.' }], details: {} };
  } });
  const away = await piWith(t, { extensions: [people, switcher(model)], on: gemini });
  const left = script(away.session, [[useTool('switch_model')], [useTool('switch_model'), ['tool_search', { query: 'book_table' }], ['codemode', { code: 'return await tools.send_parcel({});' }]], [['book_table', { words: 'for two' }], ['tool_search', { query: 'book_table' }]]]);
  await say(away.session, 'Change the model, then book.');
  assert.ok(declared(left[2]).includes('book_table'), 'on the list, since this model takes it in place');
  assert.deepEqual(results(away.session).slice(-2).map(textOf), ['book_table ran: for two', 'Already loaded: book_table. Call it directly.']);

  const back = await piWith(t, { extensions: [people, switcher(gemini)] });
  const came = script(back.session, [[['tool_search', { query: 'switch_model book_table' }]], [['switch_model', {}], ['tool_search', { query: 'send_parcel' }]], [['book_table', { words: 'for two' }], useTool('send_parcel', { words: 'a book' })]]);
  await say(back.session, 'Change the model, then book.');
  assert.ok(declared(came[2]).includes('book_table'));
  assert.ok(declared(came[2]).includes(USE_TOOL));
  assert.ok(results(back.session).slice(-2).map(textOf).every(words => / ran: /.test(words)), results(back.session).slice(-2).map(textOf).join(' | '));
});

test('a model that takes a tool in place is never shown use_tool', async t => {
  const { session } = await piWith(t);
  const requests = script(session, [[['tool_search', { query: 'book_table' }]]]);
  await say(session, 'Book.');
  assert.doesNotMatch(JSON.stringify(requests.contexts), /use_tool/);
});

test('where use_tool was left out, a tool loads as it does on any other model', async t => {
  const { session } = await piWith(t, { on: gemini, tools: [...LOADED_AT_START, 'book_table', 'send_parcel', 'read_meter'] });
  const requests = script(session, [[['tool_search', { query: 'book_table' }]], [['book_table', { words: 'for two' }]]]);
  await say(session, 'Book.');
  assert.ok(declared(requests[1]).includes('book_table'));
  assert.doesNotMatch(listed(requests[0]), /use_tool/);
  assert.equal(textOf(results(session)[1]), 'book_table ran: for two');
});

test('use_tool is for exactly the models whose requests Pi writes anew when a tool is added', async () => {
  const tool = name => ({ name, description: `Do ${name}.`, parameters: { type: 'object', properties: {} } });
  const start = [{ role: 'system', content: 'You help.', toolsAdded: [tool('first')], timestamp: 1 }, { role: 'user', content: 'hi', timestamp: 2 }];
  const claims = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'none' } })).toString('base64url');
  const body = async (asked, messages) => {
    let sent;
    const { stream } = await import(`@earendil-works/pi-ai/api/${asked.api}`);
    await stream(asked, { messages }, { apiKey: `none.${claims}.none`, headers: { authorization: 'none' }, transport: 'sse', onPayload: payload => { sent = payload; throw Error('Not sent.'); } }).result();
    assert.ok(sent, `${asked.provider}/${asked.id} was not built`);
    const { tools, config } = sent;
    return { head: JSON.stringify([tools, config?.tools, sent.system, sent.instructions, sent.system_instruction, config?.systemInstruction]), chat: JSON.stringify(sent.input ?? sent.messages ?? sent.contents) };
  };
  const seen = new Set();
  for (const [provider, id] of [['openai-codex', 'gpt-5.6-luna'], ['openai', 'gpt-5.6-sol'], ['openai', 'gpt-4.1'], ['anthropic', 'claude-fable-5-2'], ['anthropic', 'claude-haiku-4-5'],
    ['kimi-coding', 'kimi-for-coding-highspeed'], ['fireworks', 'accounts/fireworks/models/kimi-k3'], ['deepseek', 'deepseek-flash'], ['google', 'gemini-4-neon'], ['google-ai-ultra', 'gemini-4-carbon']]) {
    const asked = getModels(provider).find(known => known.id === id);
    assert.ok(asked, `${provider}/${id}`);
    const said = { role: 'assistant', content: [{ type: 'text', text: 'Hello.' }], api: asked.api, provider, model: id, stopReason: 'stop', timestamp: 3, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const before = await body(asked, start);
    const after = await body(asked, [...start, said, { role: 'system', content: '', toolsAdded: [tool('second')], timestamp: 4 }, { role: 'user', content: 'go on', timestamp: 5 }]);
    assert.equal(before.head !== after.head, readsAgain(asked), `${provider}/${id}`);
    seen.add(readsAgain(asked));
  }
  assert.equal(seen.size, 2);
  assert.equal(readsAgain({ id: 'auto', provider: 'router', api: 'pi-virtual' }), false, 'it picks another model for each request');
  assert.equal(readsAgain(undefined), false);
});

/** The main chat on a new home, as `openPiSession` opens it, without the user's own directions, memories or extensions. */
async function mainChat(t, on = model) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-main-tools-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, 'agent');
  isolatePiHome(t, agentDir);
  const config = initialize(root, { cwd: root });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(root, 'auth.json'), modelsPath: null, modelsStorePath: join(root, 'models.json'), allowModelNetwork: false, refreshOnCreate: false,
  });
  modelRuntime.hasConfiguredAuth = () => true;
  const { session, services } = await openPiSession({ root, config, askQuestion: async () => undefined, triggerSchedule: async () => ({}) }, {
    agentDir, modelRuntime, deferExtensionBinding: true,
    createSession: options => createAgentSession({
      ...options, agentDir, modelRuntime, model: on, settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } }),
    }),
  });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  return { session, services };
}

test("the main chat's check of its own tools allows the ones that wait, and still refuses one that is missing", async t => {
  const { session, services } = await mainChat(t);
  const requests = script(session, [[['tool_search', { query: 'model_settings' }]]]);
  await say(session, 'hi');

  assert.ok(declared(requests[0]).includes('ask_question'), 'a question never waits');
  assert.ok(!session.getActiveToolNames().includes(USE_TOOL), 'this model loads a tool in place, so it needs no other way to run one');
  assert.ok(!declared(requests[0]).includes('model_settings'));
  assert.match(listed(requests[0]), /^- model_settings: /m);
  assert.ok(declared(requests[1]).includes('model_settings'));
  assert.doesNotThrow(() => services.assertMainInvariants());

  const active = session.getActiveToolNames();
  session.setActiveToolsByName(active.filter(name => name !== 'ask_question'));
  assert.throws(() => services.assertMainInvariants(), /tools missing/);
});

test('the main chat runs a tool it read about where the model needs that, and its check of its own tools allows it', async t => {
  const { session, services } = await mainChat(t, gemini);
  const requests = script(session, [[['tool_search', { query: 'model_settings' }]], [useTool('model_settings', { action: 'get', target: 'main' })]]);
  await say(session, 'hi');

  const [described, settings] = results(session);
  assert.match(textOf(described), /Inspect or update model and effort/);
  assert.doesNotMatch(textOf(settings), /did not run|no tool named/i);
  onlyAdds(await sentToGoogle(requests));
  assert.doesNotThrow(() => services.assertMainInvariants());
});

test('the main chat starts with under 40,000 characters of its own', async t => {
  const { session } = await mainChat(t);
  const requests = script(session, []);
  await say(session, 'hi');
  const [{ added, sections }] = requests[0];
  const tools = session.getAllTools().filter(tool => added.includes(tool.name)).map(({ name, description, parameters }) => ({ name, description, parameters }));
  const { length } = Object.values(sections).join('') + JSON.stringify(tools);
  // About 230 tokens a thousand, before the user's own words. Over it, move what only some turns need to a guide.
  assert.ok(length > 10_000 && length < 40_000, `${length} characters`);
});
