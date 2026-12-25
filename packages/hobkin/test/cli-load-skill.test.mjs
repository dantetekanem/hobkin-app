import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { namingExtensions } from '../src/cli/harnesses.mjs';
import hobkin, { HOBKIN_BRIDGE_TOOLS } from '../src/cli/hobkin-extension.mjs';
import loadSkill, { createLoadSkillTool, loadSkillExtension } from '../src/cli/load-skill-extension.mjs';
import { doneExtension } from '../src/cli/done-extension.mjs';
import { isolatePiHome } from './helpers/pi-session.mjs';

const model = {
  id: 'local', name: 'Synthetic', provider: 'fixture', api: 'openai-completions', baseUrl: 'https://invalid.test',
  reasoning: true, input: ['text'], contextWindow: 32000, maxTokens: 2048,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

/** The model calls each tool in `calls` in turn, then says it is done. The system prompt of each request lands in `prompts`. */
function scriptedModel(session, calls, prompts = []) {
  let index = 0;
  session.agent.streamFunction = () => {
    prompts.push(session.systemPrompt);
    const call = calls[index++];
    const message = {
      role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: call ? [{ type: 'toolCall', id: `call-${index}`, name: call.name, arguments: call.arguments }] : [{ type: 'text', text: 'Done.' }],
      stopReason: call ? 'toolUse' : 'stop',
      timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'done', reason: message.stopReason, message });
      stream.end();
    });
    return stream;
  };
}

/** A skill's folder with its SKILL.md. One `userOnly` is marked so that only the user may start it. */
function writeSkill(root, { name, description, body, userOnly = false }) {
  const folder = join(root, 'skills', name);
  const frontMatter = [`name: ${name}`, `description: ${description}`, ...(userOnly ? ['disable-model-invocation: true'] : [])];
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), `---\n${frontMatter.join('\n')}\n---\n${body}`);
  return folder;
}

/** A real Pi session that loads only the load_skill extension and the skills given as paths, as `--skill` gives them. */
async function piWithSkills(t, { advertise = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-load-skill-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, 'agent');
  isolatePiHome(t, agentDir);

  const humanizer = writeSkill(root, {
    name: 'humanizer',
    description: 'Rewrite text so it reads as a person wrote it.',
    body: '# Humanizer\n\nRead `patterns.md` in this folder first.\n',
  });
  const release = writeSkill(root, { name: 'release', description: 'Cut a release.', body: '# Release\n', userOnly: true });

  const models = await ModelRuntime.create({
    authPath: join(root, 'auth.json'), modelsPath: null, modelsStorePath: join(root, 'models.json'),
    allowModelNetwork: false, refreshOnCreate: false,
  });
  models.getModel = () => model;
  models.streamSimple = () => { throw Error('No provider call allowed'); };
  models.hasConfiguredAuth = () => false;
  models.checkAuth = async () => ({ available: true });

  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd: root, agentDir, settingsManager, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalSkillPaths: advertise ? [join(humanizer, 'SKILL.md'), join(release, 'SKILL.md')] : [],
    extensionFactories: [loadSkill],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: root, agentDir, sessionManager: SessionManager.inMemory(root), resourceLoader, settingsManager, modelRuntime: models, model,
  });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  return { session, root, agentDir, humanizer, release };
}

const toolResults = session => session.messages.filter(message => message.role === 'toolResult');
const textOf = result => result.content.map(part => part.text).join('');

test("load_skill answers a skill's name and folder first, then its instructions without the front matter", async t => {
  const { session, humanizer } = await piWithSkills(t);
  scriptedModel(session, [{ name: 'load_skill', arguments: { name: 'humanizer' } }]);

  await session.prompt('Polish this.', { preflightResult() {} });

  const [result] = toolResults(session);
  assert.notEqual(result.isError, true);
  assert.equal(textOf(result), `Skill: humanizer\nFolder: ${humanizer}\n\n# Humanizer\n\nRead \`patterns.md\` in this folder first.`);
});

test('an active session can load an installed skill by name and an unlisted skill by file', async t => {
  const { session, root, agentDir } = await piWithSkills(t, { advertise: false });
  const installed = writeSkill(agentDir, { name: 'local-guide', description: 'A local guide.', body: 'Use the local guide.' });
  const nested = join(root, 'guides');
  mkdirSync(nested);
  writeFileSync(join(nested, 'reference.md'), '---\nname: reference\ndescription: A standalone skill.\n---\nUse the reference.');
  scriptedModel(session, [
    { name: 'load_skill', arguments: { name: 'local-guide' } },
    { name: 'load_skill', arguments: { name: join(installed, 'SKILL.md') } },
    { name: 'load_skill', arguments: { name: 'guides/reference.md' } },
  ]);

  await session.prompt('Use the local guides.', { preflightResult() {} });

  const results = toolResults(session);
  assert.deepEqual(results.map(textOf), [
    `Skill: local-guide\nFolder: ${installed}\n\nUse the local guide.`,
    `Skill: local-guide\nFolder: ${installed}\n\nUse the local guide.`,
    `Skill: reference\nFolder: ${nested}\n\nUse the reference.`,
  ]);
});

test('an explicit path does not invoke a user-only skill', async t => {
  const { session, release } = await piWithSkills(t);
  scriptedModel(session, [{ name: 'load_skill', arguments: { name: join(release, 'SKILL.md') } }]);
  await session.prompt('Load what you need.', { preflightResult() {} });
  const [result] = toolResults(session);
  assert.equal(result.isError, true);
  assert.match(textOf(result), /only the user/i);
});

test('a missing name points the agent to file lookup in the same session', async t => {
  const { session } = await piWithSkills(t);
  scriptedModel(session, [
    { name: 'load_skill', arguments: { name: 'tla-plus' } },
    // A skill only the user may start is not offered to the model, so it is not loaded either.
    { name: 'load_skill', arguments: { name: 'release' } },
  ]);

  await session.prompt('Load what you need.', { preflightResult() {} });

  const [unknown, userOnly, ...rest] = toolResults(session);
  assert.deepEqual(rest, []);
  for (const [result, name] of [[unknown, 'tla-plus'], [userOnly, 'release']]) {
    assert.equal(result.isError, true);
    assert.match(textOf(result), new RegExp(name));
    assert.match(textOf(result), /path/i);
  }
});

test("the agent's list of skills advertises load_skill", async t => {
  const { session } = await piWithSkills(t);
  const prompts = [];
  scriptedModel(session, [], prompts);

  await session.prompt('Hello.', { preflightResult() {} });

  const skills = /<skills>\n([\s\S]*?)\n<\/skills>/.exec(prompts[0])?.[1] ?? '';
  assert.match(skills, /load_skill/);
  assert.match(skills, /^- humanizer: /m);
  assert.doesNotMatch(skills, /release/);
});

/** The list an agent with these skills reads. */
function listOf(skills) {
  const handlers = {};
  loadSkill({ registerTool() {}, on: (name, handler) => { handlers[name] = handler; }, getActiveTools: () => ['load_skill'] });
  const event = { systemPromptOptions: { skills, sections: {} } };
  handlers.before_agent_start(event);
  return event.systemPromptOptions.sections.skills;
}
const lineOf = (list, name) => list.split('\n').find(line => line.startsWith(`- ${name}: `));
/** Forty skills whose descriptions are too long to be listed whole. */
const manySkills = () => Array.from({ length: 40 }, (_, at) => ({
  name: `skill-${at}`,
  description: `Paint wall number ${at} in the colours of the house. ${'It knows every brush, every primer and every coat there is. '.repeat(20)}Use when the user asks about wall ${at}. ${'It never paints the floor. '.repeat(10)}`,
}));

test('a long description keeps what the skill is and when to use it, however few skills there are', () => {
  const long = manySkills();
  const short = { name: 'short', description: 'Fold a paper boat. Use when it rains.' };
  const list = listOf([...long, short]);

  assert.ok(list.length < 11_000, `${list.length} characters`);
  assert.equal(lineOf(listOf([long[0]]), 'skill-0'), lineOf(list, 'skill-0'), 'one skill is listed as it is among forty');
  assert.equal(lineOf(list, 'short'), '- short: Fold a paper boat. Use when it rains.', 'only the longest are cut');
  for (const { name } of long) {
    const line = lineOf(list, name);
    const number = name.split('-')[1];
    assert.ok(line.includes(`Paint wall number ${number} in the colours of the house.`), line);
    assert.ok(line.includes(`Use when the user asks about wall ${number}.`), line);
    assert.match(line, /…/, 'it says that something is left out');
  }
  assert.match(list, /`load_skill` with a few words/);
});

test('a long description that opens with when to use it keeps its first words', () => {
  const opening = 'Use this skill whenever the user wants a wall painted, a door varnished, a fence stained, a ceiling plastered or a floor sanded.';
  const long = manySkills();
  long[0].description = `${opening} ${'It knows every brush, every primer and every coat there is. '.repeat(20)}Use it only when a painter is there.`;
  long[1].description = `Read a plan the way a builder does, and say what it would cost (incl. the paint and the doors). ${'It knows every price. '.repeat(40)}Use this when the question is what a plan costs.`;
  const list = listOf(long);
  assert.ok(lineOf(list, 'skill-0').includes(opening), lineOf(list, 'skill-0'));
  assert.ok(lineOf(list, 'skill-1').includes('(incl. the paint and the doors). … Use this when the question is what a plan costs.'), lineOf(list, 'skill-1'));
});

test('short descriptions are given whole, on one line for each skill', () => {
  const list = listOf([{ name: 'boats', description: 'Fold a boat.\n  Use when it rains.' }, { name: 'secret', description: 'Only for the user.', disableModelInvocation: true }]);
  assert.equal(lineOf(list, 'boats'), '- boats: Fold a boat. Use when it rains.');
  assert.doesNotMatch(list, /secret|…/);
});

test('load_skill finds skills by words from their whole descriptions, and a search is never counted as a loaded skill', async () => {
  const tool = createLoadSkillTool(() => manySkills());
  const search = name => tool.execute('call', { name }, undefined, undefined, { cwd: tmpdir() });
  // A load that fails counts for nothing, in the window and in the build pulse (070-load-skill).
  await assert.rejects(search('primer wall 17'), ({ message }) => {
    assert.match(message, /^No skill is named "primer wall 17"\./);
    assert.deepEqual(message.match(/^- [\w-]+(?=: )/gm), ['- skill-17']);
    assert.match(message, /It never paints the floor/, 'a match gives the description whole');
    return true;
  });
  await assert.rejects(search('submarine'), /No installed skill named "submarine"/);
});

test('every Pi run hobkin starts with tools loads load_skill, and the main chat registers it with its own tools', async t => {
  const agentDir = mkdtempSync(join(tmpdir(), 'hobkin-agent-'));
  isolatePiHome(t, agentDir);
  t.after(() => rmSync(agentDir, { recursive: true, force: true }));
  const started = [];
  const run = namingExtensions(async job => { started.push(job); });
  const base = { harness: 'pi', cwd: agentDir };

  for (const purpose of [undefined, 'work-do', 'durable']) await run({ ...base, purpose });
  await run({ ...base, untilDone: true });

  const [routine, work, durable, living, ...rest] = started;
  assert.deepEqual(rest, []);
  for (const [job, kind] of [[routine, 'routine'], [work, 'work'], [durable, 'durable'], [living, 'living']]) {
    assert.ok(job.extensions.includes(loadSkillExtension), `a ${kind} run loads load_skill`);
  }
  assert.ok(living.extensions.includes(doneExtension), 'the living job is one');

  const registered = [];
  const mainChatPi = {
    registerTool: tool => registered.push(tool.name),
    on() {},
    getActiveTools: () => [],
    setActiveTools() {},
  };
  hobkin(mainChatPi);
  assert.ok(registered.includes('load_skill'));
  assert.ok(HOBKIN_BRIDGE_TOOLS.includes('load_skill'), "the main chat's exact tool list expects it");
});
