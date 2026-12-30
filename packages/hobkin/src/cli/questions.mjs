import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Type } from 'typebox';
import { Check } from 'typebox/value';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { answerPutOff, filePutOff } from './decisions.mjs';
import { isGenericRebasePrompt, REBASE_STATUS } from './rebase-prompt-policy.mjs';

const LONGEST_TYPED = 1000;
const LATER = 'The user put this off. It waits in Action Items with its choices, and their answer comes to you in Chat. Change nothing for it until then, and do not ask it again.';
const LATER_ALL = 'The user put these off. Each waits in Action Items with its choices, and each answer comes to you in Chat. Change nothing for them until then, and do not ask them again.';
const INVALID = 'Invalid question: give `question` with 2–6 distinct choices, or `questions`, 2–4 different ones each with a header and 2–6 distinct choices, in bounded plain text.';

function requestSchema(text) {
  const choiceList = Type.Array(Type.Object({
    value: text(80),
    label: text(80),
  }, { additionalProperties: false }), { minItems: 2, maxItems: 6 });
  return Type.Object({
    source: Type.Optional(text(160)),
    urgent: Type.Optional(Type.Boolean()),
    question: Type.Optional(text(240)),
    choices: Type.Optional(choiceList),
    questions: Type.Optional(Type.Array(Type.Object({
      header: text(24),
      question: text(240),
      choices: choiceList,
    }, { additionalProperties: false }), { minItems: 2, maxItems: 4 })),
  }, { additionalProperties: false });
}

/** What the model is told on every request. `plainRequest` also holds each text to plain characters, and `INVALID` says so. */
const parameters = requestSchema(maxLength => Type.String({ maxLength }));
const plainRequest = requestSchema(maxLength => Type.String({ minLength: 1, maxLength, pattern: '^[^\\x00-\\x1f\\x7f-\\x9f]+$' }));

const blank = value => typeof value !== 'string' || !value.trim();
const distinct = values => new Set(values).size === values.length;

/** A question with words, a header when it has one, and choices that are all filled in, each with its own value. */
function wellFormed({ header, question, choices }) {
  if (blank(question) || (header !== undefined && blank(header)) || !Array.isArray(choices)) return false;
  if (choices.some(choice => blank(choice.value) || blank(choice.label))) return false;
  return distinct(choices.map(choice => choice.value));
}

/**
 * What a call asks: its one question, or the two to four it asks together in a row. Null when it gives both forms or neither,
 * a part is blank, a question's choices repeat a value, or the same question comes twice.
 */
function askedOf(request) {
  if (!Check(plainRequest, request)) return null;

  const asksOne = request.question !== undefined || request.choices !== undefined;
  const asksInRow = request.questions !== undefined;
  if (asksOne === asksInRow) return null;

  const asked = asksOne ? [{ question: request.question, choices: request.choices }] : request.questions;
  if (!asked.every(wellFormed)) return null;
  return distinct(asked.map(({ question }) => question.trim().toLowerCase())) ? asked : null;
}

const answersPath = root => join(root, 'answers.jsonl');

/** What the user answered the main agent, private beside decisions.jsonl: the question, the label they chose or the words they typed, and when. */
function keepAnswer(root, question, { answer, typed }, source) {
  const record = {
    at: new Date().toISOString(),
    question,
    ...(source ? { source } : {}),
    ...(typed ? { typed: typed.slice(0, LONGEST_TYPED) } : { chose: answer.label }),
  };
  try {
    appendFileSync(answersPath(root), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    // The answer still reaches the agent, and only this record of it is lost.
  }
}

/** Oldest first. A line cut short by a crash costs that line and nothing else. */
export function readAnswers(root) {
  const file = answersPath(root);
  if (!existsSync(file)) return [];

  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  return lines.flatMap(line => {
    try {
      const answer = JSON.parse(line);
      return answer && typeof answer === 'object' ? [answer] : [];
    } catch {
      return [];
    }
  });
}

/**
 * Put off, each question waits in Action Items on its own, and its answer there comes to the agent on its own. A log that cannot be
 * written leaves them a plain non-answer, as it was.
 */
function putOff(root, asked, source) {
  if (!root) return { status: 'cancelled' };
  try {
    const ids = asked.map(({ question, choices }) => filePutOff(root, { question, choices, source }).id);
    return ids.length === 1 ? { status: 'later', id: ids[0], message: LATER } : { status: 'later', ids, message: LATER_ALL };
  } catch {
    return { status: 'cancelled' };
  }
}

/** Answered on the sheet, it leaves Action Items if it was waiting there from an earlier time it was put off. */
function settleWaiting(root, question, { answer, typed }, source) {
  try {
    answerPutOff(root, question, { value: answer?.value, typed, source });
  } catch {
    // The answer still reaches the agent, and the item waits until it is answered there.
  }
}

/** One question's answer: the user's own words, or the choice they picked, which must be one of its own. */
function answerOf({ choices }, selected) {
  if (typeof selected?.typed === 'string' && selected.typed) return { typed: selected.typed };
  const value = typeof selected === 'string' ? selected : selected?.value;
  const answer = choices.find(choice => choice.value === value);
  if (!answer) throw Error('Selected choice does not belong to this question.');
  return { answer: { ...answer } };
}

/** The answers to questions asked in a row: one for each, in order, beside its question. */
function answersOf(asked, selected) {
  if (!Array.isArray(selected) || selected.length !== asked.length) throw Error('The answers do not match each of the questions asked.');
  return asked.map((each, index) => ({ question: each.question, ...answerOf(each, selected[index]) }));
}

async function askOnSheet(askQuestion, root, asked, signal, source) {
  // Questions in a row go up as steps of one, the first of them in the words a plain question has.
  const inRow = asked.length > 1;
  const ask = inRow
    ? {
      question: asked[0].question,
      choices: asked[0].choices,
      other: true,
      steps: asked.map(({ header, question, choices }) => ({ header, question, choices, other: true })),
    }
    : { question: asked[0].question, choices: asked[0].choices, other: true };
  const selected = await askQuestion?.(structuredClone(ask), signal);

  let details;
  if (selected === undefined) details = { status: 'unavailable' };
  else if (signal?.aborted) details = { status: 'cancelled' };
  else if (selected === null) details = putOff(root, asked, source);
  else if (inRow) details = { status: 'answered', answers: answersOf(asked, selected) };
  else details = { status: 'answered', ...answerOf(asked[0], selected) };

  if (root && details.status === 'answered') {
    const answered = inRow ? details.answers : [{ question: asked[0].question, ...details }];
    for (const { question, ...given } of answered) {
      keepAnswer(root, question, given, source);
      settleWaiting(root, question, given, source);
    }
  }
  return details;
}

/**
 * With a data root, each answer is kept there, so it outlasts the conversation that asked, and a question the user put off, or left until
 * its time on screen ran out, waits in Action Items instead of being lost. A stopped turn is the user's own end to it, and files nothing.
 * Questions asked together go up in a row on one sheet and come back together; put off, each waits in Action Items on its own.
 */
export function createQuestionTool(askQuestion, root = null) {
  return defineTool({
    name: 'ask_question',
    label: 'Ask a question',
    description: 'Present the findings in Chat first. On an agent wake, set `source` to the exact job routineId, message from or session name. Only use `urgent` for immediate safety risks. A suppressed or recheck result is not an answer. Ask the user one question with selectable answers: `question` and its `choices`. To ask two to four related questions together, give `questions` instead, each with a short `header` such as "Deploy": the user answers them in a row on one sheet, and they come back together as `answers`, each beside its question. The user can type their own answer instead of a choice, returned as `typed`, or put the question off, returned as `later`: it then waits in Action Items, and their answer comes to you in Chat.',
    parameters,
    async execute(_id, request, signal) {
      const original = askedOf(request);
      if (!original) throw Error(INVALID);
      const asked = original.filter(each => !isGenericRebasePrompt(each));
      const suppressed = original.filter(each => isGenericRebasePrompt(each)).map(each => each.question);
      if (!asked.length) {
        const details = { status: 'suppressed', message: REBASE_STATUS };
        return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
      }

      const handoff = askQuestion?.handoff?.();
      const show = async (source, remaining = asked) => {
        const details = await askOnSheet(askQuestion, root, remaining, signal, source);
        if (remaining.length === asked.length) return details;
        const skipped = asked.filter(item => !remaining.includes(item)).map(item => item.question);
        return { ...details, suppressed: skipped, message: [details.message, 'Skipped pending or previously replied-to questions. No permission for those.'].filter(Boolean).join(' ') };
      };
      let details = signal?.aborted ? { status: 'cancelled' } : handoff ? await handoff.ask(request, asked, signal, show) : await show();
      if (suppressed.length) details = { ...details, suppressed: [...suppressed, ...(details.suppressed ?? [])], message: [details.message, REBASE_STATUS].filter(Boolean).join(' ') };
      return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
    },
  });
}
