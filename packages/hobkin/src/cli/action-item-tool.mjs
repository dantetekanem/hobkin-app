import { Type } from 'typebox';
import { Check } from 'typebox/value';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { carryOutAnswer } from './answer.mjs';
import { findActionDecision, isActionItem, markAlways, openDecisions, settleActionItemById, settleWorkQuestions } from './decisions.mjs';
import { runLearningCommand } from './learning/commands.mjs';
import { dismissActionItems, listActionItems, restoreActionItems } from './pending-read.mjs';
import { chooseProject, skipProject } from './work/store.mjs';
import { actionParameters } from './action-parameters.mjs';

const idSchema = Type.String({ minLength: 1, maxLength: 512, pattern: '\\S' });
const idsSchema = Type.Array(idSchema, { minItems: 1, maxItems: 50 });

const normalize = text => String(text ?? '').trim().toLowerCase();

function resolveChoiceValue(choices, raw) {
  const input = String(raw ?? '').trim();
  const exact = choices.find(choice => choice.value === input);
  if (exact) return exact;
  const lower = input.toLowerCase();
  const ciValues = choices.filter(choice => normalize(choice.value) === lower);
  if (ciValues.length === 1) return ciValues[0];
  const ciLabels = choices.filter(choice => normalize(choice.label) === lower);
  if (ciLabels.length === 1) return ciLabels[0];
  return null;
}

function formatChoices(choices) {
  return choices.map(({ value, label }) => `${value} (${label})`).join(', ');
}

function uniqueIds(request) {
  const list = request.ids ?? (request.id !== undefined ? [request.id] : []);
  return [...new Set(list.map(id => id.trim()))];
}

function findPendingReminder(reminders, rawId) {
  const stripped = rawId.startsWith('reminder:') ? rawId.slice('reminder:'.length) : rawId;
  return reminders.find(entry => entry.id === rawId || entry.id === stripped) ?? null;
}

function listPendingReminders(runtime) {
  const raw = runtime.listReminders?.();
  return Array.isArray(raw) ? raw : [];
}

async function resolveReminderStatus(runtime, reminder, status) {
  if (typeof runtime.resolveReminder !== 'function') {
    throw Error('Resolving reminders is not available in this session.');
  }
  await runtime.resolveReminder(reminder.id, status);
  return {
    ok: true,
    id: reminder.id,
    kind: 'reminder',
    status,
    title: reminder.title,
    message: status === 'done' ? `Marked reminder "${reminder.title}" done.` : `Dismissed reminder "${reminder.title}".`,
  };
}

async function dispatchDecisionAnswer(root, id, payload, runtime) {
  if (typeof runtime.answerDecision === 'function') {
    return runtime.answerDecision(id, payload);
  }
  const result = await carryOutAnswer(root, id, payload);
  await runtime.refresh?.();
  return result;
}

async function dispatchGeneratedAnswer(root, card, value, runtime) {
  if (typeof runtime.answerGeneratedCard === 'function') {
    return runtime.answerGeneratedCard(card.id, value);
  }
  const [, target] = card.id.split(':');
  if (card.group === 'project') {
    if (value === 'take') chooseProject(root, target);
    else skipProject(root, target);
    await runtime.refresh?.();
    return { ok: true, message: value === 'take' ? `Added ${target} to Work mode.` : `Skipped ${target}.` };
  }
  if (card.group === 'learning') {
    const result = runLearningCommand(root, ['answer', target, value]);
    await runtime.refresh?.();
    return typeof result === 'object' && result !== null ? { ok: true, ...result } : { ok: true, message: String(result ?? 'Answered.') };
  }
  throw Error(`Unsupported Action Item group "${card.group}".`);
}

async function answerResolvedCard(root, id, card, { value, typed, always = false }, runtime) {
  if (card?.group === 'project' || card?.group === 'learning') {
    if (typed !== undefined) {
      throw Error(card.group === 'project' ? 'A project proposal takes "take" or "skip", not typed words.' : 'A learning proposal takes "yes", "later", or "no", not typed words.');
    }
    if (always) throw Error(`A ${card.group} proposal cannot be saved as a standing rule.`);
    const picked = resolveChoiceValue(card.choices, value);
    if (!picked) throw Error(`"${value}" is not one of its choices: ${formatChoices(card.choices)}.`);
    const result = await dispatchGeneratedAnswer(root, card, picked.value, runtime);
    return {
      ok: result?.ok !== false,
      id: card.id,
      group: card.group,
      choice: picked.value,
      label: picked.label,
      message: result?.message ?? `Answered: ${picked.label}.`,
    };
  }

  if (!card) {
    throw Error(`Action Item "${id}" is not currently open in Action Items.`);
  }

  const decision = findActionDecision(root, id);
  if (decision.evidenceReview) {
    if (typed !== undefined || always) throw Error('Choose Retire or Retain for an evidence review.');
    if (!runtime.answerDecision) throw Error('Evidence reviews must be answered through the desktop Action Items handler.');
  }

  if (typed !== undefined) {
    const words = typed.trim();
    const result = await dispatchDecisionAnswer(root, id, { typed: words }, runtime);
    return {
      ok: result?.ok !== false,
      id,
      group: card.group,
      typed: words,
      handedOff: Boolean(result?.handOff),
      message: result?.message ?? 'Answered in your own words.',
    };
  }

  const picked = resolveChoiceValue(decision.choices ?? [], value);
  if (!picked) {
    throw Error(`"${value}" is not one of its choices: ${formatChoices(decision.choices ?? [])}.`);
  }
  if (always && !(decision.learn && picked.value === 'always')) {
    markAlways(root, [id, picked.value]);
  }
  const result = await dispatchDecisionAnswer(root, id, { value: picked.value }, runtime);
  return {
    ok: result?.ok !== false,
    id,
    group: card.group,
    choice: picked.value,
    label: picked.label,
    ...(always || (decision.learn && picked.value === 'always') ? { always: true } : {}),
    handedOff: Boolean(result?.handOff),
    message: result?.message ?? `Answered: ${picked.label}.`,
  };
}

async function answerSingleItem(root, id, { value, typed, always = false }, runtime) {
  const reminders = listPendingReminders(runtime);
  const reminder = findPendingReminder(reminders, id);
  if (reminder) {
    if (typed !== undefined) throw Error('A reminder takes "done" or "dismissed", not typed words.');
    if (always) throw Error('A reminder cannot be saved as a standing rule.');
    const normalized = normalize(value);
    const status = normalized === 'done' ? 'done' : normalized === 'dismiss' || normalized === 'dismissed' ? 'dismissed' : null;
    if (!status) throw Error('A reminder takes "done" or "dismissed".');
    return resolveReminderStatus(runtime, reminder, status);
  }

  const card = listActionItems(root).items.find(item => item.id === id);
  return answerResolvedCard(root, id, card, { value, typed, always }, runtime);
}

async function markItemsDone(root, ids, evidence, runtime) {
  const results = [];
  for (const id of ids) {
    const reminder = findPendingReminder(listPendingReminders(runtime), id);
    if (reminder) {
      results.push(await resolveReminderStatus(runtime, reminder, 'done'));
      continue;
    }

    const card = listActionItems(root).items.find(item => item.id === id);
    if (card) {
      const doneChoice = resolveChoiceValue(card.choices, 'done');
      if (!doneChoice) {
        const hint = card.takesWords
          ? `Use action "answer" with one of its choices (${formatChoices(card.choices)}) or typed words, or "dismiss" to hide it.`
          : `Use action "answer" with one of its choices (${formatChoices(card.choices)}), or "dismiss" to hide it.`;
        throw Error(`Action Item "${card.title}" does not have a "done" choice. ${hint}`);
      }
      results.push(await answerResolvedCard(root, id, card, { value: doneChoice.value }, runtime));
      continue;
    }

    const handed = openDecisions(root).find(entry => entry.id === id && isActionItem(entry) && entry.handedAt);
    if (handed) {
      const settled = settleActionItemById(root, id, evidence?.trim() || 'Marked done at user request.');
      await runtime.refresh?.();
      results.push({
        ok: settled.settled !== false,
        id,
        group: 'to_do',
        choice: 'done',
        label: 'Done',
        message: settled.message,
      });
      continue;
    }

    throw Error(`Action Item "${id}" is not currently open.`);
  }
  const remaining = listActionItems(root).total;
  const ok = results.every(entry => entry.ok !== false);
  return {
    ok,
    done: results.filter(entry => entry.ok !== false).length,
    remaining,
    results,
    ...(results.length === 1 ? { id: results[0].id, message: results[0].message } : {}),
  };
}

async function dropItems(root, ids, runtime) {
  const results = [];
  for (const id of ids) {
    const card = listActionItems(root).items.find(item => item.id === id);
    if (!card) throw Error(`Action Item "${id}" is not currently open in Action Items.`);
    const dropChoice = resolveChoiceValue(card.choices, 'drop');
    if (!dropChoice) {
      throw Error(`Action Item "${card.title}" does not have a "drop" ("Not doing it") choice. Available choices: ${formatChoices(card.choices)}. Use "answer" or "dismiss".`);
    }
    results.push(await answerResolvedCard(root, id, card, { value: dropChoice.value }, runtime));
  }
  const remaining = listActionItems(root).total;
  const ok = results.every(entry => entry.ok !== false);
  return {
    ok,
    dropped: results.filter(entry => entry.ok !== false).length,
    remaining,
    results,
    ...(results.length === 1 ? { id: results[0].id, message: results[0].message } : {}),
  };
}

/** Shared Action Items controller used by Main Hobkin's tool, HobkinApplication, and Voice Mode. */
export async function runActionItemRequest(root, request, runtime = {}) {
  switch (request.action) {
    case 'list': {
      const listed = listActionItems(root, { includeDismissed: request.includeDismissed === true });
      const reminders = listPendingReminders(runtime);
      return reminders.length ? { ...listed, reminders } : listed;
    }
    case 'done': {
      const ids = uniqueIds(request);
      if (request.project === undefined) return markItemsDone(root, ids, request.evidence, runtime);
      settleWorkQuestions(root, request.project, ids);
      await runtime.refresh?.();
      const results = ids.map(id => ({ ok: true, id, group: 'question', status: 'done' }));
      return { ok: true, done: results.length, remaining: listActionItems(root).total, results };
    }
    case 'drop':
      return dropItems(root, uniqueIds(request), runtime);
    case 'answer': {
      const answered = await answerSingleItem(root, request.id.trim(), {
        value: request.value,
        typed: request.typed,
        always: request.always === true,
      }, runtime);
      return { ...answered, remaining: listActionItems(root).total };
    }
    case 'dismiss': {
      const targetIds = uniqueIds(request);
      const reminders = listPendingReminders(runtime);
      const reminderTargets = [];
      const actionIds = [];
      for (const id of targetIds) {
        const reminder = findPendingReminder(reminders, id);
        if (reminder) reminderTargets.push(reminder);
        else actionIds.push(id);
      }
      let remindersDismissed = 0;
      for (const reminder of reminderTargets) {
        await resolveReminderStatus(runtime, reminder, 'dismissed');
        remindersDismissed++;
      }
      const result = actionIds.length
        ? dismissActionItems(root, { ids: actionIds })
        : { dismissed: 0, remaining: listActionItems(root).total };
      if (result.dismissed > 0) await runtime.refresh?.();
      return remindersDismissed
        ? { dismissed: result.dismissed + remindersDismissed, remindersDismissed, remaining: result.remaining }
        : result;
    }
    case 'dismiss_all': {
      const result = dismissActionItems(root, { all: true });
      let remindersDismissed = 0;
      if (request.includeReminders === true) {
        for (const reminder of listPendingReminders(runtime)) {
          await resolveReminderStatus(runtime, reminder, 'dismissed');
          remindersDismissed++;
        }
      }
      if (result.dismissed > 0) await runtime.refresh?.();
      return remindersDismissed
        ? { dismissed: result.dismissed + remindersDismissed, remindersDismissed, remaining: result.remaining }
        : result;
    }
    case 'restore': {
      const selector = request.all === true
        ? { all: true }
        : request.ids
          ? { ids: uniqueIds(request) }
          : { id: request.id.trim() };
      const result = restoreActionItems(root, selector);
      if (result.restored > 0) await runtime.refresh?.();
      return result;
    }
    default:
      throw Error(`Unknown Action Item action "${request.action}".`);
  }
}

function semanticRefusal(request) {
  const hasId = request.id !== undefined;
  const hasIds = request.ids !== undefined;
  switch (request.action) {
    case 'done':
    case 'drop':
    case 'dismiss':
      if (!hasId && !hasIds) return `The ${request.action} action needs id or ids.`;
      if (hasId && hasIds) return `The ${request.action} action takes id or ids, not both.`;
      return '';
    case 'answer': {
      const hasValue = request.value !== undefined;
      const hasTyped = request.typed !== undefined;
      if (hasValue === hasTyped) return 'The answer action needs value or typed, and only one of them.';
      if (request.always === true && !hasValue) return 'The always flag requires value, not typed.';
      return '';
    }
    case 'restore': {
      if (request.all === false) return 'The restore action needs id, ids, or all: true.';
      const selectors = Number(hasId) + Number(hasIds) + Number(request.all === true);
      if (selectors !== 1) return 'The restore action needs exactly one of id, ids, or all: true.';
      return '';
    }
    default:
      return '';
  }
}

export function createActionItemTool(root, handler) {
  const { parameters, refusal } = actionParameters({
    list: { includeDismissed: Type.Optional(Type.Boolean()) },
    done: {
      project: Type.Optional(idSchema),
      id: Type.Optional(idSchema),
      ids: Type.Optional(idsSchema),
      evidence: Type.Optional(Type.String({ minLength: 1, maxLength: 500, pattern: '\\S' })),
    },
    drop: {
      id: Type.Optional(idSchema),
      ids: Type.Optional(idsSchema),
    },
    answer: {
      id: idSchema,
      value: Type.Optional(Type.String({ minLength: 1, maxLength: 120, pattern: '\\S' })),
      typed: Type.Optional(Type.String({ minLength: 1, maxLength: 4000, pattern: '\\S' })),
      always: Type.Optional(Type.Boolean()),
    },
    dismiss: {
      id: Type.Optional(idSchema),
      ids: Type.Optional(idsSchema),
    },
    dismiss_all: {
      includeReminders: Type.Optional(Type.Boolean()),
    },
    restore: {
      id: Type.Optional(idSchema),
      ids: Type.Optional(idsSchema),
      all: Type.Optional(Type.Boolean()),
    },
  });
  return defineTool({
    name: 'hobkin_action_items',
    label: 'Manage Action Items',
    description: [
      'Full control over Action Items (to-dos, decisions/questions, project proposals, learning proposals) and pending Home reminders.',
      'Use list (optionally includeDismissed: true) to read current items with IDs, groups, titles, sources, details, offered choices, recommendations, and pending reminders.',
      'Only on explicit user request: use done (id or ids) to mark to-do items or reminders done (and settle handed-off items with optional evidence);',
      'For Work questions only, use done with project (the exact listed slug) and explicit id or ids when the user asks to mark them handled. This closes the questions without selecting a choice, approving anything, or completing the linked work.',
      'drop (id or ids) to mark to-do items "Not doing it" so routines will not re-file them;',
      'answer (id plus value or typed, optional always: true to keep as a standing rule) to answer any decision, to-do, project proposal (take/skip), learning proposal (yes/later/no), or reminder, or hand a to-do to hobkin ("hobkin");',
      'dismiss (id or ids) or dismiss_all (optional includeReminders: true) to hide cards unanswered without approving or starting work;',
      'restore (id, ids, or all: true) to bring back previously dismissed (unanswered) items.',
    ].join(' '),
    parameters,
    async execute(_id, request, signal) {
      if (!Check(parameters, request)) {
        throw Error('Invalid Action Item request. Choose list, done, drop, answer, dismiss, dismiss_all, or restore with valid fields.');
      }
      const unfit = refusal(request) || semanticRefusal(request);
      if (unfit) throw Error(`Invalid Action Item request. ${unfit}`);
      signal?.throwIfAborted();
      if (!root && !handler) throw Error('Action Items are unavailable.');
      const details = handler
        ? await handler(request)
        : await runActionItemRequest(root, request);
      return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
    },
  });
}
