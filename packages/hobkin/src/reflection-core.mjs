import { isDeepStrictEqual } from 'node:util';
import { Type } from 'typebox';
import { Check } from 'typebox/value';

const id = () => Type.String({ pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$' });
const text = () => Type.String({ minLength: 1, maxLength: 2000, pattern: '^[^\\x00-\\x08\\x0b-\\x1f\\x7f-\\x9f]+$' });
const ids = () => Type.Array(id(), { minItems: 1, maxItems: 12, uniqueItems: true });
const values = items => Type.Unsafe({ type: 'string', enum: items });
const object = fields => Type.Object(fields, { additionalProperties: false });
export const ReflectionSchema = object({
  assessments: Type.Array(object({
    taskId: id(),
    signal: values(['helpful', 'dismissed', 'completed', 'no_observed_response', 'unknown']),
    basis: values(['explicit', 'observed', 'inferred']),
    reason: text(),
    evidenceIds: ids(),
  }), { maxItems: 10 }),
  lessons: Type.Array(object({
    id: id(),
    action: values(['upsert', 'remove']),
    text: text(),
    confidence: values(['tentative', 'supported']),
    evidenceIds: ids(),
  }), { maxItems: 5 }),
  decisions: Type.Array(object({
    id: id(),
    action: values(['create', 'revise', 'pause', 'retire', 'ask']),
    taskId: Type.Optional(id()),
    proposal: text(),
    successSignal: text(),
    evidenceIds: ids(),
  }), { maxItems: 5 }),
  answers: Type.Array(object({ questionId: id(), evidenceIds: ids() }), { maxItems: 5 }),
});

function resolveReferences(evidenceById, visibleSet, ids) {
  return ids.map(id => {
    const evidence = evidenceById.get(id);
    if (!evidence || (visibleSet && !visibleSet.has(id))) throw Error(`Unknown or non-visible evidence: ${id}`);
    return evidence;
  });
}

function indexEvidence(list) {
  const byId = new Map();
  for (const item of list) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return byId;
}

/** @param {object} state @param {string[]} ids @param {string[]} [visible] */
export function references(state, ids, visible) {
  if (ids.length > 1) {
    return resolveReferences(indexEvidence(state.evidence), visible ? new Set(visible) : null, ids);
  }
  return ids.map(id => {
    const evidence = state.evidence.find(item => item.id === id);
    if (!evidence || (visible && !visible.includes(id))) throw Error(`Unknown or non-visible evidence: ${id}`);
    return evidence;
  });
}
/** @param {object} state @param {string} questionId @param {string[]} evidenceIds @param {string[]} [visible] */
export function answer(state, questionId, evidenceIds, visible) {
  const question = state.questions.find(item => item.id === questionId);
  if (!question) throw Error('Unknown question.');
  if (!references(state, evidenceIds, visible).every(item => item.kind === 'user')) {
    throw Error('Answers require recorded user evidence, not agent guesses.');
  }
  question.status = 'answered';
  question.answerIds = [...new Set([...question.answerIds, ...evidenceIds])];
}
/** @param {object} state @param {object} result @param {string[]} visibleIds */
export function curate(state, result, visibleIds, at = new Date().toISOString()) {
  if (!Check(ReflectionSchema, result)) throw Error('Invalid reflection output.');
  const evidenceById = indexEvidence(state.evidence);
  const visibleSet = visibleIds ? new Set(visibleIds) : null;
  const lessonsById = new Map();
  for (const lesson of state.lessons) lessonsById.set(lesson.id, lesson);
  const decisionsById = new Map();
  for (const decision of state.decisions) {
    if (!decisionsById.has(decision.id)) decisionsById.set(decision.id, decision);
  }
  const questionsById = new Map();
  for (const question of state.questions) {
    if (!questionsById.has(question.id)) questionsById.set(question.id, question);
  }
  for (const item of result.assessments) {
    const evidence = resolveReferences(evidenceById, visibleSet, item.evidenceIds);
    if (item.basis === 'explicit' && !evidence.some(source => source.kind === 'user')) {
      throw Error('Explicit feedback requires user evidence.');
    }
    if (['helpful', 'dismissed', 'completed'].includes(item.signal) && !evidence.some(source => ['user', 'outcome'].includes(source.kind))) {
      throw Error('Usefulness needs feedback or an outcome, not delivery or silence.');
    }
    state.assessments.push({ ...item, at });
  }
  for (const item of result.lessons) {
    const evidence = resolveReferences(evidenceById, visibleSet, item.evidenceIds);
    if (item.confidence === 'supported' && !evidence.some(source => ['user', 'outcome'].includes(source.kind))) {
      throw Error('Supported lessons require feedback or outcomes.');
    }
    const previous = lessonsById.get(item.id);
    if (!previous || !isDeepStrictEqual({ ...previous, at }, { ...item, at })) {
      const entry = { ...item, at };
      state.lessons.push(entry);
      lessonsById.set(item.id, entry);
    }
  }
  for (const item of result.decisions) {
    resolveReferences(evidenceById, visibleSet, item.evidenceIds);
    if (!['create', 'ask'].includes(item.action) && !item.taskId) throw Error('Schedule changes require a task identity.');
    const previous = decisionsById.get(item.id);
    if (previous) {
      const { at: _at, appliedEvidenceIds: _applied, ...saved } = previous;
      if (!isDeepStrictEqual(saved, item)) throw Error('Decision ID conflicts with a previous decision.');
    } else {
      const entry = { ...item, at };
      state.decisions.push(entry);
      decisionsById.set(item.id, entry);
    }
  }
  for (const item of result.answers) {
    const question = questionsById.get(item.questionId);
    if (!question) throw Error('Unknown question.');
    if (!resolveReferences(evidenceById, visibleSet, item.evidenceIds).every(source => source.kind === 'user')) {
      throw Error('Answers require recorded user evidence, not agent guesses.');
    }
    question.status = 'answered';
    question.answerIds = [...new Set([...question.answerIds, ...item.evidenceIds])];
  }
}
/** @param {object} state */
export function view(state) {
  const latest = new Map(state.lessons.map(item => [item.id, item]));
  return {
    evidence: state.evidence,
    questions: state.questions,
    lessons: [...latest.values()].filter(item => item.action !== 'remove'),
    decisions: state.decisions.filter(item => !item.appliedEvidenceIds),
    appliedDecisions: state.decisions.filter(item => item.appliedEvidenceIds),
    assessments: state.assessments.slice(-20),
  };
}
/** @param {object} state @param {string} provider */
export function experienceContext(state, provider, maxBytes = 32000) {
  const memory = view(state);
  const permitted = new Set(state.evidence.filter(item => item.provider === provider).map(item => item.id));
  const withinProvider = item => item.evidenceIds.every(id => permitted.has(id));
  let omittedHistory = false;
  const take = (items, limit) => {
    if (items.length > limit) omittedHistory = true;
    return items.slice(-limit);
  };
  const context = {
    evidence: take(memory.evidence.filter(item => permitted.has(item.id)), 80),
    questions: take(memory.questions.filter(item => permitted.has(item.id)), 12),
    lessons: take(memory.lessons.filter(withinProvider), 12),
    decisions: take(memory.decisions.filter(withinProvider), 10),
    appliedDecisions: take(memory.appliedDecisions.filter(item =>
      withinProvider(item) && item.appliedEvidenceIds.every(id => permitted.has(id))), 10),
    assessments: take(memory.assessments.filter(withinProvider), 10),
    omittedHistory,
  };
  let bytes = Buffer.byteLength(JSON.stringify(context));
  if (bytes > maxBytes) {
    const keys = ['evidence', 'assessments', 'appliedDecisions', 'decisions', 'lessons', 'questions'];
    let keyIndex = 0;
    let offset = 0;
    while (bytes > maxBytes) {
      while (keyIndex < keys.length && offset >= context[keys[keyIndex]].length) {
        if (offset > 0) context[keys[keyIndex]] = [];
        keyIndex += 1;
        offset = 0;
      }
      if (keyIndex >= keys.length) throw Error('Hobkin review context cannot fit its bound.');
      const collection = context[keys[keyIndex]];
      const remaining = collection.length - offset;
      bytes -= Buffer.byteLength(JSON.stringify(collection[offset])) + (remaining > 1 ? 1 : 0);
      offset += 1;
      if (!context.omittedHistory) {
        context.omittedHistory = true;
        bytes -= 1;
      }
    }
    if (offset > 0 && keyIndex < keys.length) {
      context[keys[keyIndex]] = context[keys[keyIndex]].slice(offset);
    }
  }
  return context;
}
