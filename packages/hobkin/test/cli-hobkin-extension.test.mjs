import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { BRIDGE, callBridge, serveBridge } from '../src/cli/bridge.mjs';
import { readDecided } from '../src/cli/decided.mjs';
import { createCheckMessageTool, createScheduleTool, createSettingsTool, createStopWorkloadTool } from '../src/cli/hobkin-tools.mjs';
import hobkin from '../src/cli/hobkin-extension.mjs';
import { applyHobkinSections, createMemoryTool, readMemory } from '../src/cli/memory.mjs';
import { composePersonaPrompt } from '../src/cli/persona.mjs';
import { createQuestionTool } from '../src/cli/questions.mjs';
import { createOwnedAgentSessionTool } from '../src/cli/owned-agent-tool.mjs';
import { createAgentScheduleTool, createAgentSchedulesTool, createBackgroundTool } from '../src/cli/schedule-tools.mjs';
import { createRecallTool, createRememberTool } from '../src/cli/memory-tools.mjs';
import { createActionItemTool } from '../src/cli/action-item-tool.mjs';
import { createLoadSkillTool } from '../src/cli/load-skill-extension.mjs';
import { initialize, setLearning } from '../src/cli/config.mjs';
import { fileActionItem, fileDecision, handDecision, latestAnswer, openDecisions } from '../src/cli/decisions.mjs';
import { Learner } from '../src/cli/learning/learner.mjs';
import { learningState, readActions, saveState } from '../src/cli/learning/store.mjs';
import { readActionDecisions } from '../src/cli/pending-read.mjs';
import { readStandingRules } from '../src/cli/standing-rules.mjs';
import { recordCardAction } from '../src/cli/work/card-actions.mjs';
import { proposeProject, readProject } from '../src/cli/work/store.mjs';
import { isolatePiHome } from './helpers/pi-session.mjs';

const model = {
  id: 'local',
  name: 'Synthetic',
  provider: 'fixture',
  api: 'openai-completions',
  baseUrl: 'https://invalid.test',
  reasoning: true,
  input: ['text'],
  contextWindow: 32000,
  maxTokens: 2048,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const question = {
  question: 'What should happen?',
  choices: [{ value: 'keep', label: 'Keep paused' }, { value: 'enable', label: 'Enable' }],
};

function scriptedModel(session, calls, requests = []) {
  let index = 0;
  session.agent.streamFunction = (model, context) => {
    requests.push(JSON.stringify(context));
    const call = calls[index++];
    const message = {
      role: 'assistant',
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: call ? [{ type: 'toolCall', id: `call-${index}`, name: call.name, arguments: call.arguments }] : [{ type: 'text', text: 'Done.' }],
      stopReason: call ? 'toolUse' : 'stop',
      timestamp: Date.now(),
      usage: {
        input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      if (call instanceof Error) {
        stream.push({ type: 'error', reason: 'error', error: { ...message, content: [], stopReason: 'error', errorMessage: call.message } });
      } else stream.push({ type: 'done', reason: message.stopReason, message });
      stream.end();
    });
    return stream;
  };
}

async function fixture(t, { mode = 'rpc', selectedModel = model, retry = { enabled: false }, customTools = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-extension-'));
  initialize(root, { cwd: root });
  const agentDir = join(root, 'agent');
  isolatePiHome(t, agentDir);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const models = await ModelRuntime.create({
    authPath: join(root, 'auth.json'),
    modelsPath: null,
    modelsStorePath: join(root, 'models.json'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  models.getModel = () => selectedModel;
  models.streamSimple = () => { throw Error('No provider call allowed'); };
  models.hasConfiguredAuth = () => false;
  models.checkAuth = async () => ({ available: true });
  const asked = [];
  const scheduled = [];
  const host = {
    tools: {
      ask_question: createQuestionTool(async (request, signal) => {
        asked.push({ request, signal });
        return 'enable';
      }),
      run_routine: createScheduleTool(async (scheduleId, id) => {
        scheduled.push({ scheduleId, id });
        return { status: 'admitted', scheduleId };
      }),
      stop_workload: createStopWorkloadTool(async request => ({ action: request.action, running: [] })),
      message_check: createCheckMessageTool(async ({ scheduleId }) => ({ scheduleId, status: 'delivered' })),
      hobkin_memory: createMemoryTool(root),
      model_settings: createSettingsTool(async request => ({ action: request.action, scope: request.scope })),
      hobkin_action_items: createActionItemTool(root),
    },
    memory: () => readMemory(root),
    directions: () => 'Keep reports short.',
    decided: () => readDecided(root),
  };
  const statuses = [];
  const dialogs = [];
  const ui = new Proxy({
    setStatus: (key, text) => statuses.push({ key, text }),
    input: async (title, placeholder, options) => {
      dialogs.push({ title, placeholder });
      if (options?.signal?.aborted) return undefined;
      return JSON.stringify(await serveBridge(placeholder, host, options?.signal));
    },
  }, { get: (target, name) => (name in target ? target[name] : () => undefined) });
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry });
  const resourceLoader = new DefaultResourceLoader({
    cwd: root, agentDir, settingsManager, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: [hobkin],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: root, agentDir, sessionManager: SessionManager.inMemory(root), resourceLoader, settingsManager, modelRuntime: models, model: selectedModel, customTools,
  });
  t.after(() => session.dispose());
  await session.bindExtensions({ uiContext: ui, mode });
  return { root, session, statuses, dialogs, asked, scheduled };
}

const toolResults = session => session.messages.filter(message => message.role === 'toolResult');

test('Pi registers the Hobkin tools with their ordinary definitions and reports them on start', async t => {
  const { session, statuses } = await fixture(t);
  const originals = [createQuestionTool(), createScheduleTool(), createCheckMessageTool(), createMemoryTool(), createSettingsTool(), createStopWorkloadTool(),
    createAgentScheduleTool(), createAgentSchedulesTool(), createBackgroundTool(), createRecallTool(), createRememberTool(), createActionItemTool(),
    createOwnedAgentSessionTool(), createLoadSkillTool(() => [])];
  const registered = session.agent.state.tools;
  for (const tool of originals) {
    const found = registered.find(item => item.name === tool.name);
    assert.ok(found, `${tool.name} is a real agent tool`);
    assert.equal(found.description, tool.description);
    assert.deepEqual(found.parameters, tool.parameters);
    assert.ok(session.getActiveToolNames().includes(tool.name));
  }
  assert.deepEqual(statuses.map(status => status.key), [BRIDGE]);
  assert.deepEqual(JSON.parse(statuses[0].text), { version: 1, tools: originals.map(tool => tool.name) });
});

test('a tool the model calls runs in the host through the input dialog and its result returns unchanged', async t => {
  const { session, dialogs, asked, scheduled, root } = await fixture(t);
  scriptedModel(session, [
    { name: 'ask_question', arguments: question },
    { name: 'run_routine', arguments: { routineId: 'daily-check' } },
    { name: 'hobkin_memory', arguments: { action: 'add', text: 'Rent is due November 1' } },
    { name: 'model_settings', arguments: { action: 'inspect', scope: 'main' } },
    { name: 'message_check', arguments: { routineId: 'daily-check', message: 'Hurry.' } },
  ]);
  await session.prompt('Use every Hobkin tool.', { preflightResult() {} });

  const results = toolResults(session);
  assert.equal(results.length, 5);
  assert.deepEqual(JSON.parse(results[0].content[0].text), { status: 'answered', answer: question.choices[1] });
  assert.deepEqual(JSON.parse(results[1].content[0].text), { status: 'admitted', routineId: 'daily-check' });
  assert.match(results[2].content[0].text, /Memory holds 1 of 20 items\.\n- Rent is due November 1/);
  assert.deepEqual(JSON.parse(results[3].content[0].text), { action: 'inspect', scope: 'main' });
  assert.deepEqual(JSON.parse(results[4].content[0].text), { routineId: 'daily-check', status: 'delivered' });
  assert.ok(results.every(result => result.isError !== true));
  assert.deepEqual(asked.map(item => item.request), [{ ...question, other: true }]);
  assert.deepEqual(scheduled, [{ scheduleId: 'daily-check', id: 'call-2' }]);
  assert.ok(dialogs.filter(dialog => dialog.title === BRIDGE).length >= 4);
  assert.equal(readMemory(root)[0], 'Rent is due November 1');
});

const handshake = 'EPROTO: The TLS handshake failed. Does the server speak TLS on this port?';
const responsesModel = { ...model, provider: 'openai-codex', api: 'openai-codex-responses' };
const quickRetry = { enabled: true, maxRetries: 3, baseDelayMs: 1 };

test('main retries the reply once after a handshake failure without resending queued mail', async t => {
  const state = { hobkins: { recipient: { title: 'Fixture', state: 'working' } } };
  const recipients = new Hobkins({ runtime: { change: update => update(state) }, runner: {} });
  const client = { name: 'client', label: 'Fixture client', description: 'Send fixture mail',
    parameters: Type.Object({ id: Type.String(), text: Type.String() }),
    execute: async (_id, { id, text }) => ({ content: [{ type: 'text', text: JSON.stringify(await recipients.tell(id, { text })) }], details: {} }) };
  const { session } = await fixture(t, { selectedModel: responsesModel, retry: quickRetry, customTools: [client] });
  const requests = [], retries = [];
  session.subscribe(event => { if (event.type === 'auto_retry_start') retries.push(event.attempt); });
  scriptedModel(session, [{ name: 'client', arguments: { id: 'recipient', text: 'fixture note' } }, Error(handshake)], requests);
  await session.prompt('Send the note and confirm.');
  assert.equal(session.messages.at(-1).content[0]?.text, 'Done.');
  assert.deepEqual(retries, [1]);
  assert.equal(requests.length, 3);
  const resultsIn = request => JSON.parse(request).messages.filter(message => message.role === 'toolResult');
  const [receipt] = resultsIn(requests[1]);
  assert.deepEqual(JSON.parse(receipt.content[0].text), { started: false, queued: true, run: null });
  assert.deepEqual(resultsIn(requests[2]), [receipt]);
  assert.deepEqual(Object.values(state.hobkinMail).map(mail => mail.text), ['fixture note']);
});

for (const [reason, error, retry, attempts] of [
  ['the handshake keeps failing', handshake, quickRetry, 1],
  ['the certificate is invalid', 'CERT_HAS_EXPIRED: certificate has expired', quickRetry, 0],
  ['Pi retry is disabled', handshake, { enabled: false }, 0],
]) test(`main leaves a visible error when ${reason}`, async t => {
  const { session } = await fixture(t, { selectedModel: responsesModel, retry });
  const requests = [];
  scriptedModel(session, [Error(error), Error(error)], requests);
  await session.prompt('Answer locally.');
  assert.equal(requests.length, attempts + 1);
  assert.equal(session.messages.at(-1).stopReason, 'error');
  assert.ok(session.messages.at(-1).errorMessage.includes(error));
});

test('handshake retry resets after a successful assistant step and ignores errors with a responseId', async t => {
  const client = { name: 'noop', label: 'Noop', description: 'Noop', parameters: Type.Object({}),
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }) };
  const { session } = await fixture(t, { selectedModel: responsesModel, retry: quickRetry, customTools: [client] });
  const requests = [], retries = [];
  session.subscribe(event => { if (event.type === 'auto_retry_start') retries.push(event.attempt); });
  scriptedModel(session, [Error(handshake), { name: 'noop', arguments: {} }, Error(handshake)], requests);
  await session.prompt('Recover twice across separate steps.');
  assert.equal(session.messages.at(-1).content[0]?.text, 'Done.');
  assert.deepEqual(retries, [1, 1]);
  assert.equal(requests.length, 4);

  // An error that already received a responseId from the server must never be retried.
  let seen = 0;
  session.agent.streamFunction = selected => {
    seen++;
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'error', reason: 'error', error: {
        role: 'assistant', api: selected.api, provider: selected.provider, model: selected.id,
        content: [], stopReason: 'error', errorMessage: handshake, responseId: 'resp_123', timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      } });
      stream.end();
    });
    return stream;
  };
  await session.prompt('Do not retry after responseId.');
  assert.equal(seen, 1);
  assert.equal(session.messages.at(-1).errorMessage, handshake);
});

test('main workload Stop uses the same definition through the extension bridge', async t => {
  const { session } = await fixture(t);
  scriptedModel(session, [{ name: 'stop_workload', arguments: { action: 'list' } }]);
  await session.prompt('List owned parents.', { preflightResult() {} });
  assert.deepEqual(toolResults(session)[0].details, { action: 'list', running: [] });
});

test('a host error becomes an ordinary failed tool result, and an aborted call is cancelled', async t => {
  const { session, dialogs } = await fixture(t);
  // Pi's own schema check passes; the host's tool rejects the repeated choice.
  scriptedModel(session, [{ name: 'ask_question', arguments: { question: 'Twice', choices: [question.choices[0], question.choices[0]] } }]);
  await session.prompt('Ask a malformed question.', { preflightResult() {} });
  const [failed] = toolResults(session);
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /Invalid question/);

  const abort = new AbortController();
  abort.abort();
  const tool = session.agent.state.tools.find(item => item.name === 'run_routine');
  await assert.rejects(tool.execute('late', { routineId: 'daily-check' }, abort.signal, undefined, { mode: 'rpc', ui: { input: async () => undefined } }), /Cancelled/);
  assert.ok(dialogs.length > 0);
});

test('the current memory is added to every turn’s system prompt through the host, so a change applies at once', async t => {
  const { session, root } = await fixture(t);
  const requests = [];
  scriptedModel(session, [], requests);
  writeFileSync(join(root, 'memory.md'), '- Rent is due November 1\n');
  await session.prompt('First.', { preflightResult() {} });
  assert.match(requests[0], /## Current memory\\n\\n- Rent is due November 1/);
  writeFileSync(join(root, 'memory.md'), '');
  await session.prompt('Second.', { preflightResult() {} });
  assert.match(requests.at(-1), /## Current memory\\n\\nMemory is empty\./);
});

test("Hobkin's part of the prompt goes to Pi as a section of its own, so a change reaches the model as a patch after the prompt it already has", async t => {
  const { session, root } = await fixture(t);
  const requests = [];
  scriptedModel(session, [], requests);
  writeFileSync(join(root, 'memory.md'), '- Rent is due November 1\n');
  await session.prompt('First.', { preflightResult() {} });
  writeFileSync(join(root, 'memory.md'), '- Rent is paid\n');
  await session.prompt('Second.', { preflightResult() {} });

  const systems = requests.map(request => JSON.parse(request).messages.filter(message => message.role === 'system'));
  const [opening] = systems[0];
  assert.match(opening.sections.hobkin_context, /^<hobkin_context>\n## Directions\n[\s\S]*## Current memory\n\n- Rent is due November 1/);
  assert.equal(opening.sections.hobkin_persona, undefined, 'the Normal persona adds nothing');
  assert.deepEqual(systems.at(-1)[0], opening, 'the start the model has cached stays as it was');
  const patch = systems.at(-1).at(-1);
  assert.deepEqual(Object.keys(patch.sections), ['hobkin_context']);
  assert.match(patch.sections.hobkin_context, /## Current memory\n\n- Rent is paid/);
});

test('with no sections from Pi the whole prompt comes back as before, and with them the persona goes in a section of its own', () => {
  const parts = ['## Directions\n\nKeep reports short.', '## Current memory\n\nMemory is empty.'];
  assert.deepEqual(applyHobkinSections({ systemPrompt: 'Base.' }, parts, 'hal'), { systemPrompt: composePersonaPrompt(`Base.\n\n${parts.join('\n\n')}`, 'hal') });

  const event = { systemPrompt: 'Base.', systemPromptOptions: { sections: { skills: 'Pi skills.' } } };
  assert.equal(applyHobkinSections(event, parts, 'hal'), undefined, 'Pi keeps its own prompt');
  const { sections } = event.systemPromptOptions;
  assert.equal(sections.hobkin_context, parts.join('\n\n'));
  // Pi wraps each section in a tag of its name, so the persona's own tag is left off.
  assert.equal(composePersonaPrompt('', 'hal'), `\n\n<hobkin-persona>\n${sections.hobkin_persona}\n</hobkin-persona>`);

  assert.equal(applyHobkinSections(event, [], 'Normal'), undefined);
  assert.deepEqual(sections, { skills: 'Pi skills.' }, 'an empty part leaves Pi nothing to send');
  assert.throws(() => applyHobkinSections(event, parts, 'unknown'), /persona/i);
});

test('what the user decided lately ends every turn’s system prompt through the host, so a new answer applies at once', async t => {
  const { session, root } = await fixture(t);
  const requests = [];
  scriptedModel(session, [], requests);
  await session.prompt('First.', { preflightResult() {} });
  assert.match(requests[0], /## What the user decided lately\\n\\n.+\\n\\nNothing in the last 14 days\./);

  recordCardAction(root, {
    did: 'said no',
    project: 'api',
    item: 'item-7f3a',
    title: 'Fix the login timeout',
    line: 'Said no to "Fix the login timeout" on api.',
  });
  await session.prompt('Second.', { preflightResult() {} });
  const part = requests.at(-1).slice(requests.at(-1).indexOf('## What the user decided lately'));
  assert.match(part, /for \\"Fix the login timeout\\" on api, they said no\./);
  assert.ok(!part.includes('item-7f3a'));
});

test('registered Action Item tool dismisses exact IDs without answering decisions and preserves arrivals', async t => {
  const { session, root, asked, scheduled } = await fixture(t);
  const first = fileDecision(root, question);
  async function invoke(arguments_) {
    const before = toolResults(session).length;
    scriptedModel(session, [{ name: 'hobkin_action_items', arguments: arguments_ }]);
    await session.prompt('Manage Action Items.', { preflightResult() {} });
    return toolResults(session)[before];
  }
  const listed = (await invoke({ action: 'list' })).details;
  assert.equal(listed.total, 1);
  assert.equal(listed.items.length, 1);
  assert.deepEqual(
    { id: listed.items[0].id, group: listed.items[0].group, title: listed.items[0].title, choices: listed.items[0].choices, takesWords: listed.items[0].takesWords },
    { id: first.id, group: 'question', title: question.question, choices: question.choices, takesWords: true },
  );
  const { id } = listed.items[0];
  const later = fileDecision(root, { ...question, question: 'New arrival?' });

  assert.deepEqual((await invoke({ action: 'dismiss', id })).details, { dismissed: 1, remaining: 1 });
  assert.deepEqual((await invoke({ action: 'dismiss', id })).details, { dismissed: 0, remaining: 1 });
  assert.deepEqual(readActionDecisions(root).map(decision => decision.id), [later.id]);
  assert.deepEqual((await invoke({ action: 'dismiss_all' })).details, { dismissed: 1, remaining: 0 });
  assert.deepEqual((await invoke({ action: 'dismiss_all' })).details, { dismissed: 0, remaining: 0 });
  assert.deepEqual(readActionDecisions(root), []);

  // Previously dismissed unanswered items can be inspected and restored cleanly.
  const withDismissed = (await invoke({ action: 'list', includeDismissed: true })).details;
  assert.equal(withDismissed.total, 0);
  assert.deepEqual(withDismissed.dismissed.map(item => item.id).sort(), [first.id, later.id].sort());
  assert.deepEqual((await invoke({ action: 'restore', id })).details, { restored: 1, remaining: 1 });
  assert.deepEqual((await invoke({ action: 'dismiss', id })).details, { dismissed: 1, remaining: 0 });

  fileDecision(root, { ...question, question: 'After dismissal?' });
  assert.equal((await invoke({ action: 'list' })).details.total, 1);
  assert.equal(openDecisions(root).length, 3);
  assert.ok(openDecisions(root).some(item => item.id === first.id));
  assert.deepEqual(asked, []);
  assert.deepEqual(scheduled, []);
  for (const request of [{}, { action: 'dismiss' }, { action: 'dismiss', id: '' }, { action: 'dismiss_all', id }, { action: 'list', all: true }, { action: 'dismiss', id, all: true }]) {
    assert.equal((await invoke(request)).isError, true, JSON.stringify(request));
  }
  assert.equal((await invoke({ action: 'list' })).details.total, 1);
});

test('registered Action Item tool gives full control: done, drop, answer (choice/typed/always/project/learning), and handed-off settle', async t => {
  const { session, root } = await fixture(t);
  async function invoke(arguments_) {
    const before = toolResults(session).length;
    scriptedModel(session, [{ name: 'hobkin_action_items', arguments: arguments_ }]);
    await session.prompt('Manage Action Items.', { preflightResult() {} });
    return toolResults(session)[before];
  }

  const todoDone = fileActionItem(root, { title: 'Pay invoice', detail: 'Pay the quarterly invoice.', from: 'Routine bills', key: 'action:bills:pay', answerTo: { kind: 'action', id: 'bills' } });
  const todoDrop = fileActionItem(root, { title: 'Archive old drafts', from: 'Routine mail', key: 'action:mail:archive', answerTo: { kind: 'action', id: 'mail' } });
  const todoHanded = fileActionItem(root, { title: 'Renew license', from: 'Routine admin', key: 'action:admin:renew', answerTo: { kind: 'action', id: 'admin' } });
  handDecision(root, todoHanded.id);
  const ruled = fileDecision(root, {
    from: 'Routine inbox-sweep',
    question: 'Unsubscribe from store newsletters?',
    choices: [{ value: 'yes', label: 'Unsubscribe' }, { value: 'no', label: 'Keep it' }],
    answerTo: { kind: 'routine', id: 'inbox-sweep' },
    kind: 'newsletter-unsubscribe',
    reversible: true,
    recommended: 'yes',
  });
  const freeText = fileDecision(root, {
    from: 'Routine inbox-sweep',
    question: 'Which folder for receipts?',
    choices: [{ value: 'a', label: 'Finance' }, { value: 'b', label: 'Taxes' }],
    answerTo: { kind: 'routine', id: 'inbox-sweep' },
  });
  proposeProject(root, { name: 'Sidecar', path: root, level: 'casual', summary: 'Try Sidecar' });
  setLearning(root, true);
  const learner = new Learner({ root, telemetry: {}, now: () => Date.now() });
  const lesson = { scope: 'repo-spec-rollout', title: 'Spec rollout', conclusion: 'rethink', code: 'blocked', seen: 5, runs: 6, days: 3, latest: new Date().toISOString() };
  const [proposal] = learner.proposalsFrom([lesson], { proposals: [], lessons: [lesson], pullRequests: {} }, readActions(root));
  saveState(root, { proposals: [proposal], lessons: [lesson], pullRequests: {} });

  const listed = (await invoke({ action: 'list' })).details;
  assert.equal(listed.total, 6);
  const projectCard = listed.items.find(item => item.group === 'project');
  const learningCard = listed.items.find(item => item.group === 'learning');
  assert.ok(projectCard);
  assert.ok(learningCard);

  // Mark to-do done
  const doneRes = (await invoke({ action: 'done', id: todoDone.id })).details;
  assert.equal(doneRes.ok, true);
  assert.equal(doneRes.done, 1);
  assert.equal(latestAnswer(root, 'action:bills:pay')?.answer, 'done');

  // Settle already handed-off to-do done with evidence
  const handedRes = (await invoke({ action: 'done', id: todoHanded.id, evidence: 'Renewed in portal.' })).details;
  assert.equal(handedRes.ok, true);
  assert.equal(latestAnswer(root, 'action:admin:renew')?.answer, 'done');

  // Mark to-do "Not doing it" (drop)
  const dropRes = (await invoke({ action: 'drop', id: todoDrop.id })).details;
  assert.equal(dropRes.ok, true);
  assert.equal(latestAnswer(root, 'action:mail:archive')?.answer, 'drop');

  // Calling done on a non-done decision refuses with choices instead of guessing
  const badDone = await invoke({ action: 'done', id: ruled.id });
  assert.equal(badDone.isError, true);

  // Answer with choice label match + always: true (creates standing rule)
  const ruledRes = (await invoke({ action: 'answer', id: ruled.id, value: 'Unsubscribe', always: true })).details;
  assert.equal(ruledRes.ok, true);
  assert.equal(ruledRes.choice, 'yes');
  assert.equal(ruledRes.always, true);
  assert.equal(readStandingRules(root).length, 1);

  // Answer in user's own words
  const typedRes = (await invoke({ action: 'answer', id: freeText.id, typed: 'Put under 2026 Receipts' })).details;
  assert.equal(typedRes.ok, true);
  assert.equal(typedRes.typed, 'Put under 2026 Receipts');

  // Answer project & learning cards
  const projRes = (await invoke({ action: 'answer', id: projectCard.id, value: 'skip' })).details;
  assert.equal(projRes.ok, true);
  assert.equal(readProject(root, 'sidecar').state, 'skipped');

  const learnRes = (await invoke({ action: 'answer', id: learningCard.id, value: 'no' })).details;
  assert.equal(learnRes.ok, true);
  assert.deepEqual(learningState(root).proposals, []);

  assert.equal((await invoke({ action: 'list' })).details.total, 0);
});

test('outside an RPC host the tools refuse to ask anyone, and a missing answer is an error', async () => {
  await assert.rejects(callBridge({ mode: 'tui', ui: { input: async () => '{}' } }, { op: 'memory' }), /only under a Hobkin host/);
  await assert.rejects(callBridge({ mode: 'rpc', ui: { input: async () => undefined } }, { op: 'memory' }), /did not answer/);
  await assert.rejects(callBridge({ mode: 'rpc', ui: { input: async () => '{"ok":false,"error":"Nope."}' } }, { op: 'memory' }), /Nope\./);
  assert.deepEqual(await callBridge({ mode: 'rpc', ui: { input: async () => '{"ok":true,"result":[1]}' } }, { op: 'memory' }), [1]);
});
