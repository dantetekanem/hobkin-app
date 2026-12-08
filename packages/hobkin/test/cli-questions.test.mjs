import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuestionTool, readAnswers } from '../src/cli/questions.mjs';
import { HobkinApplication } from '../src/cli/application.mjs';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { openDecisions } from '../src/cli/decisions.mjs';
import { openPiSession } from '../src/cli/pi-session.mjs';
import { fakePi, isolatePiHome } from './helpers/pi-session.mjs';
import { createAgentSession, ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';

const question = {
  question: 'What should happen?',
  choices: [
    { value: 'keep', label: 'Keep paused' },
    { value: 'enable', label: 'Enable this schedule' },
  ],
};

test('generic rebase question is stopped before display and records no answer', async () => {
  const result = await createQuestionTool(() => { throw Error('Must not display'); }).execute('q', { ...question, question: 'Should I rebase this branch?' });
  assert.equal(result.details.status, 'suppressed');
  assert.equal(result.details.answer, undefined);
  const mixed = await createQuestionTool(async request => {
    assert.equal(request.question, question.question);
    assert.equal(request.steps, undefined);
    return 'keep';
  }).execute('q', { questions: [{ ...question, header: 'Rebase', question: 'Should we rebase this branch?' }, { ...question, header: 'Schedule' }] });
  assert.equal(mixed.details.answer.value, 'keep');
  assert.deepEqual(mixed.details.suppressed, ['Should we rebase this branch?']);
});

test('question tool validates choices and returns only the exact selected answer or explicit non-answer', async () => {
  const execute = ask => createQuestionTool(ask).execute('q', question);
  assert.deepEqual((await execute(async () => 'keep')).details, { status: 'answered', answer: question.choices[0] });
  assert.equal((await execute(async () => null)).details.status, 'cancelled');
  assert.equal((await execute(undefined)).details.status, 'unavailable');
  await assert.rejects(execute(async () => 'forged'), /choice/i);
  for (const invalid of [
    { ...question, choices: [question.choices[0]] },
    { ...question, choices: [question.choices[0], question.choices[0]] },
    { ...question, question: '\x1b[2J' },
  ]) {
    await assert.rejects(createQuestionTool(() => { throw Error('Must not display'); }).execute('q', invalid), /Invalid question/);
  }
});

const several = {
  questions: [
    { header: 'Schedule', question: 'What should happen?', choices: question.choices },
    { header: 'Day', question: 'Which day should it run?', choices: [{ value: 'mon', label: 'Monday' }, { value: 'fri', label: 'Friday' }] },
  ],
};

test('several questions go up in a row on one sheet, and every answer comes back beside its question', async () => {
  const asked = [];
  const tool = createQuestionTool(async request => {
    asked.push(request);
    return [{ value: 'enable' }, { typed: 'Every weekday' }];
  });

  const { details, content } = await tool.execute('q', several);

  assert.deepEqual(asked, [{
    question: 'What should happen?',
    choices: question.choices,
    other: true,
    steps: [
      { header: 'Schedule', question: 'What should happen?', choices: question.choices, other: true },
      { header: 'Day', question: 'Which day should it run?', choices: several.questions[1].choices, other: true },
    ],
  }]);
  assert.deepEqual(details, {
    status: 'answered',
    answers: [
      { question: 'What should happen?', answer: question.choices[1] },
      { question: 'Which day should it run?', typed: 'Every weekday' },
    ],
  });
  assert.deepEqual(JSON.parse(content[0].text), details);

  await assert.rejects(createQuestionTool(async () => [{ value: 'enable' }]).execute('q', several), /each/i, 'an answer short');
  await assert.rejects(createQuestionTool(async () => 'enable').execute('q', several), /each/i, 'one answer for several');
  await assert.rejects(createQuestionTool(async () => [{ value: 'enable' }, { value: 'sun' }]).execute('q', several), /choice/i);
  for (const invalid of [
    { ...several, question: 'What should happen?' },
    { questions: [several.questions[0]] },
    { questions: [...several.questions, ...several.questions, { ...several.questions[0], question: 'One more?' }] },
    { questions: [{ ...several.questions[0], header: ' ' }, several.questions[1]] },
    { questions: [several.questions[0], { ...several.questions[1], choices: [several.questions[1].choices[0]] }] },
    { questions: [several.questions[0], { ...several.questions[0], header: 'Again' }] },
    { question: 'What should happen?' },
    {},
  ]) {
    await assert.rejects(createQuestionTool(() => { throw Error('Must not display'); }).execute('q', invalid), /Invalid question/, JSON.stringify(invalid));
  }
});

test('the tool offers Other, and what the user types comes back as their answer', async () => {
  const asked = [];
  const ask = async request => {
    asked.push(request);
    return { typed: 'Neither, ask me tomorrow' };
  };

  const { details, content } = await createQuestionTool(ask).execute('q', question);

  assert.equal(asked[0].other, true);
  assert.deepEqual(details, { status: 'answered', typed: 'Neither, ask me tomorrow' });
  assert.deepEqual(JSON.parse(content[0].text), details);
  await assert.rejects(createQuestionTool(async () => ({ typed: '' })).execute('q', question), /choice/i);
});

test('each answer is kept privately: the question, the label chosen or the words typed, and when, and no answer keeps nothing', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-answers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ask = answer => createQuestionTool(async () => answer, root).execute('q', question);

  await ask('enable');
  await ask({ typed: 'Neither, ask me tomorrow' });
  await ask(null);
  await createQuestionTool(undefined, root).execute('q', question);
  await assert.rejects(ask('forged'), /choice/i);

  const answers = readAnswers(root);
  assert.deepEqual(answers.map(({ at, ...kept }) => kept), [
    { question: 'What should happen?', chose: 'Enable this schedule' },
    { question: 'What should happen?', typed: 'Neither, ask me tomorrow' },
  ]);
  assert.ok(answers.every(({ at }) => Number.isFinite(Date.parse(at))));
  assert.equal(statSync(join(root, 'answers.jsonl')).mode & 0o077, 0);

  const unkept = await createQuestionTool(async () => 'keep', join(root, 'gone')).execute('q', question);
  assert.deepEqual(unkept.details, { status: 'answered', answer: question.choices[0] }, 'the answer reaches the agent even when it cannot be kept');
});

function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-later-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  config.main.model = 'fixture/local';
  config.background.model = 'fixture/check';
  atomicJson(join(root, 'config.json'), config);
  return root;
}

test('a question the user puts off, or leaves until its time runs out, waits in Action Items with its words and choices', async t => {
  const root = home(t);
  const putOff = createQuestionTool(async () => null, root);

  const { details, content } = await putOff.execute('q', question);

  assert.equal(details.status, 'later');
  assert.match(details.message, /Action Items/);
  assert.deepEqual(JSON.parse(content[0].text), details);
  const [waiting, ...more] = openDecisions(root);
  assert.deepEqual(more, []);
  assert.equal(waiting.id, details.id);
  assert.equal(waiting.from, 'hobkin');
  assert.equal(waiting.question, question.question);
  assert.deepEqual(waiting.choices, question.choices);
  assert.equal(waiting.answerTo.kind, 'chat');
  assert.equal(waiting.shown, true, 'it had its moment on screen, so it never rises on the sheet again');

  const again = await putOff.execute('q2', question);
  assert.equal(again.details.id, details.id, 'the same question put off twice is still one item');
  assert.equal(openDecisions(root).length, 1);
  assert.deepEqual(readAnswers(root), [], 'putting it off is no answer');
});

test('several questions put off each wait in Action Items, and once answered on the sheet each answer is kept and each leaves', async t => {
  const root = home(t);

  const { details } = await createQuestionTool(async () => null, root).execute('q', several);

  assert.equal(details.status, 'later');
  assert.match(details.message, /Action Items/);
  const waiting = openDecisions(root);
  assert.deepEqual(details.ids, waiting.map(({ id }) => id));
  assert.deepEqual(waiting.map(({ question, choices, answerTo }) => ({ question, choices, kind: answerTo.kind })), [
    { question: 'What should happen?', choices: question.choices, kind: 'chat' },
    { question: 'Which day should it run?', choices: several.questions[1].choices, kind: 'chat' },
  ]);

  await createQuestionTool(async () => [{ value: 'keep' }, { value: 'fri' }], root).execute('q2', several);
  assert.deepEqual(openDecisions(root), [], 'answered on the sheet, they do not wait in Action Items as well');
  assert.deepEqual(readAnswers(root).map(({ at, ...kept }) => kept), [
    { question: 'What should happen?', chose: 'Keep paused' },
    { question: 'Which day should it run?', chose: 'Friday' },
  ]);
});

test('a question the user stops, or one with nowhere to keep it, is no item; asked again and answered, the one waiting leaves', async t => {
  const root = home(t);
  const stop = new AbortController();
  const stopped = createQuestionTool(async () => {
    stop.abort();
    return null;
  }, root).execute('q', question, stop.signal);
  assert.equal((await stopped).details.status, 'cancelled');
  assert.equal((await createQuestionTool(async () => null).execute('q', question)).details.status, 'cancelled');
  assert.deepEqual(openDecisions(root), [], 'a stop is the user ending the turn, not putting the question off');

  await createQuestionTool(async () => null, root).execute('q', question);
  const answered = await createQuestionTool(async () => 'enable', root).execute('q', question);

  assert.deepEqual(answered.details, { status: 'answered', answer: question.choices[1] });
  assert.deepEqual(openDecisions(root), [], 'answered on the sheet, it does not wait in Action Items as well');
});

test('a question put off is answered in Action Items, and the main agent hears the answer in Chat with the question', async t => {
  const root = home(t);
  const asked = [];
  const shown = [];
  const app = await HobkinApplication.open(root, {
    createMain: fakePi(root).createMain,
    askQuestion: async request => { asked.push(request); return null; },
    showRow: target => shown.push(target),
  });
  try {
    const putOff = createQuestionTool(async () => null, root);
    const chosen = (await putOff.execute('q', question)).details.id;
    const worded = (await putOff.execute('q2', { ...question, question: 'Which day should it run?' })).details.id;

    await app.presentDecision();
    assert.deepEqual(asked, [], 'nothing put off rises on the sheet again');

    await app.workAction('decide', chosen, 'enable');
    await app.workAction('words', worded, 'Only on weekdays');
    await app.outgoing;
    await app.runtime.idle();

    const [first, second] = app.runtime.messages().filter(message => message.role === 'user').map(message => message.content);
    assert.match(first, /^<hobkin-report>\n/);
    assert.match(first, /What should happen\?\n\n- Keep paused\n- Enable this schedule/);
    assert.match(first, /\n\nEnable this schedule$/);
    assert.match(second, /Which day should it run\?/);
    assert.match(second, /\n\nOnly on weekdays$/);
    assert.deepEqual(shown, [{ tab: 'chat' }, { tab: 'chat' }]);
    assert.deepEqual(openDecisions(root), [], 'answered, it leaves Action Items');
    await assert.rejects(app.workAction('decide', chosen, 'keep'), /already answered/);
  } finally {
    await app.close();
  }
});

/**
 * The application's askQuestion, answered the way a front end answers it: the test picks the answer once the question is up, an abort
 * takes it down with no answer, and a quit answers undefined, which is no answer at all.
 */
function questionSheet() {
  const sheet = { asked: [], finish: null, opened: Promise.withResolvers() };
  sheet.ask = (request, signal) => {
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise(resolve => {
      const finish = value => {
        signal?.removeEventListener('abort', takeDown);
        sheet.finish = null;
        resolve(value);
      };
      const takeDown = () => finish(null);
      signal?.addEventListener('abort', takeDown, { once: true });
      sheet.asked.push(request);
      sheet.finish = finish;
      sheet.opened.resolve();
    });
  };
  /** Waits until the next question is up. */
  sheet.shown = async () => {
    await sheet.opened.promise;
    sheet.opened = Promise.withResolvers();
  };
  sheet.answer = value => sheet.finish(value);
  return sheet;
}

test('real SDK registers the main question tool and application delivers selection and cancellation to it', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-questions-'));
  isolatePiHome(t, join(root, 'agent'));
  initialize(root, { cwd: root });
  const sheet = questionSheet();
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
  const models = await ModelRuntime.create({
    authPath: join(root, 'auth.json'),
    modelsPath: null,
    modelsStorePath: join(root, 'models.json'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  models.getModel = () => model;
  models.streamSimple = () => { throw Error('No provider call allowed'); };
  const app = await HobkinApplication.open(root, {
    askQuestion: sheet.ask,
    createMain: options => openPiSession(options, {
      agentDir: join(root, 'agent'),
      createSession: options => createAgentSession({
        ...options,
        modelRuntime: models,
        model,
        agentDir: join(root, 'agent'),
        settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } }),
      }),
    }),
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const tool = app.runtime.main.agent.state.tools.find(tool => tool.name === 'ask_question');
  assert.ok(tool, 'registered as a real SDK agent tool');
  const answered = tool.execute('choice-one', question);
  await sheet.shown();
  assert.deepEqual([sheet.asked[0].question, sheet.asked[0].choices], [question.question, question.choices], 'the front end gets the question and its choices');
  sheet.answer('enable');
  assert.deepEqual((await answered).details, { status: 'answered', answer: question.choices[1] });
  assert.deepEqual(readAnswers(root).map(({ question: asked, chose }) => [asked, chose]), [['What should happen?', 'Enable this schedule']]);
  const abort = new AbortController();
  const cancelled = tool.execute('choice-two', question, abort.signal);
  await sheet.shown();
  abort.abort();
  assert.equal((await cancelled).details.status, 'cancelled');
  models.hasConfiguredAuth = () => false;
  models.checkAuth = async () => ({ available: true });
  let toolId = 0;
  const requests = [];
  app.runtime.main.agent.streamFunction = (_model, context) => {
    requests.push(JSON.stringify(context));
    const answered = context.messages.at(-1).role === 'toolResult';
    const message = {
      role: 'assistant',
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: answered ? [{ type: 'text', text: 'Received your selection.' }]
        : [{ type: 'toolCall', id: `ask-${++toolId}`, name: 'ask_question', arguments: question }],
      stopReason: answered ? 'stop' : 'toolUse',
      timestamp: Date.now(),
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'done', reason: message.stopReason, message });
      stream.end();
    });
    return stream;
  };
  await app.send('Ask a question using the synthetic provider.');
  await sheet.shown();
  sheet.answer('keep');
  await app.runtime.idle();
  const result = app.runtime.messages().find(message => message.role === 'toolResult');
  assert.deepEqual(JSON.parse(result.content[0].text), { status: 'answered', answer: question.choices[0] });
  await app.runtime.send('Ask again, then cancel.', 'cancel-question');
  await sheet.shown();
  await app.runtime.cancel('cancel-question');
  assert.equal((await app.runtime.state()).runs['cancel-question'].status, 'interrupted');
  assert.equal(sheet.finish, null, 'the stop took the question down');
  const nextTurn = requests.at(-1).slice(requests.at(-1).indexOf('## What the user decided lately'));
  for (const label of ['Keep paused', 'Enable this schedule']) assert.ok(nextTurn.includes(label), `the next turn carries ${label}`);
  const closed = tool.execute('choice-three', question);
  await sheet.shown();
  sheet.answer(undefined);
  assert.equal((await closed).details.status, 'unavailable', 'a quit is no answer, and the question was not put off');
  assert.equal(readAnswers(root).length, 2, 'a cancelled question keeps nothing');
  assert.deepEqual(openDecisions(root), [], 'a stopped turn or a quit leaves nothing in Action Items');
  const events = join(root, 'runtime', 'events');
  const written = readdirSync(events).map(name => readFileSync(join(events, name), 'utf8')).join('');
  assert.doesNotMatch(written, /What should happen|Keep paused|Enable this schedule/, 'events hold facts and none of the words');
});
