import { appendFileSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { atomicJson, learningEnabled } from '../config.mjs';
import { writePrivate } from '../reports.mjs';
import { isLesson, isProposal, lessonsMarkdown, renderLessons } from './lessons.mjs';

const MAX_STATE_BYTES = 1048576;
const MAX_ACTIONS_BYTES = 1048576;
const EMPTY = { judged: null, lessons: [], proposals: [], pullRequests: {} };

const statePath = root => join(root, 'runtime', 'learning.json');
const actionsPath = root => join(root, 'runtime', 'learning-actions.jsonl');
const viewPath = root => join(root, 'runtime', 'lessons.md');
const generationPath = root => join(root, 'runtime', 'learning-generation.json');

// Whatever can write this file can speak to every agent, so a link or a shared file counts as no file at all.
function readPrivate(file, limit) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || (stat.mode & 0o077) || stat.size > limit) return '';
  return readFileSync(file, 'utf8');
}

/** Everything here can be worked out again from the runs, so a damaged file costs one pass, never a session. */
export function readState(root) {
  try {
    const saved = JSON.parse(readPrivate(statePath(root), MAX_STATE_BYTES));
    if (saved?.version !== 1 || !Array.isArray(saved.lessons)) return EMPTY;
    const { judged = null, lessons, proposals, pullRequests } = saved;
    return {
      judged,
      lessons: lessons.filter(isLesson),
      proposals: Array.isArray(proposals) ? proposals.filter(isProposal) : [],
      pullRequests: pullRequests && typeof pullRequests === 'object' ? pullRequests : {},
    };
  } catch {
    return EMPTY;
  }
}

export const saveState = (root, state) => atomicJson(statePath(root), { version: 1, ...state });

function keepNewestLines(file) {
  const text = readFileSync(file, 'utf8');
  writePrivate(file, text.slice(text.indexOf('\n', text.length - MAX_ACTIONS_BYTES / 2) + 1));
}

/** A derived index can outlive the bounded actions log. Bind it to this generation instead of
 * replaying that log. A first writer must never overwrite a concurrent clear. */
export function learningGeneration(root, create = false) {
  const file = generationPath(root);
  const text = readPrivate(file, 128);
  if (!text) {
    if (!create) return null;
    const id = randomUUID();
    atomicJson(file, id, { exclusive: true });
    return id;
  }
  const id = JSON.parse(text);
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid learning generation.');
  return id;
}

/** What cannot be worked out again: the user's answers and clears. */
export function appendAction(root, action) {
  const file = actionsPath(root);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...action })}\n`, { mode: 0o600 });
  if (action.type === 'clear' && action.all === true) atomicJson(generationPath(root), randomUUID());
  if (statSync(file).size > MAX_ACTIONS_BYTES) keepNewestLines(file);
}

export function readActions(root) {
  let text = '';
  try {
    text = readPrivate(actionsPath(root), MAX_ACTIONS_BYTES);
  } catch {
    // No answers can be read, so none are assumed.
  }
  const clears = [];
  const answers = [];
  const covered = [];
  const posted = [];
  const rejected = new Set();
  for (const entry of text.split('\n')) {
    if (!entry) continue;
    let event;
    try {
      event = JSON.parse(entry);
    } catch {
      continue;
    }
    if (!event?.type || !Number.isFinite(Date.parse(event.at))) continue;
    if (event.type === 'clear') clears.push(event);
    else if (event.type === 'answer') answers.push(event);
    else if (event.type === 'covered') {
      if (typeof event.id === 'string' && typeof event.evidence === 'string' && event.evidence.trim()) covered.push(event);
    } else if (event.type === 'posted') posted.push(event);
    else if (event.type === 'reply') rejected.add(event.id);
  }
  return { clears, answers, covered, posted, rejected };
}

export function clearedLookup(clears) {
  let globalCleared = 0;
  const byScope = new Map();
  for (const clear of clears) {
    const at = Date.parse(clear.at);
    if (clear.all) {
      if (at > globalCleared) globalCleared = at;
    } else if (clear.scope !== undefined) {
      const prev = byScope.get(clear.scope) ?? 0;
      if (at > prev) byScope.set(clear.scope, at);
    }
  }
  return scope => {
    const scoped = byScope.get(scope) ?? 0;
    return scoped > globalCleared ? scoped : globalCleared;
  };
}

export const clearedAt = (clears, scope) => Math.max(0, ...clears
  .filter(clear => clear.all || clear.scope === scope)
  .map(clear => Date.parse(clear.at)));

/** A clear or an answer shows at once, even with no owner running to work everything out again. The proposal from Pi's AGENTS.md waits with the others. */
export function learningStateWithActions(root, preloadedActions = null) {
  const state = readState(root);
  const actions = preloadedActions ?? readActions(root);
  const { clears, answers, covered } = actions;
  const clearedFor = clearedLookup(clears);
  const stands = ({ scope, latest }) => Date.parse(latest) > clearedFor(scope);
  const permanentAnswered = new Set();
  const latestLater = new Map();
  for (const answer of answers) {
    if (answer.answer !== 'later') {
      permanentAnswered.add(answer.id);
    } else {
      const at = Date.parse(answer.at);
      const prev = latestLater.get(answer.id) ?? -Infinity;
      if (at > prev) latestLater.set(answer.id, at);
    }
  }
  const coveredIds = new Set(covered.map(({ id }) => id));
  // A later hides a proposal only until the learner raises it again, which gives it a newer time.
  const answered = ({ id, at }) => permanentAnswered.has(id)
    || (latestLater.has(id) && latestLater.get(id) >= Date.parse(at));
  return {
    state: {
      ...state,
      lessons: state.lessons.filter(stands),
      proposals: state.proposals
        .filter(proposal => stands(proposal) && !answered(proposal) && !coveredIds.has(proposal.id)),
    },
    actions,
  };
}

export function learningState(root) {
  return learningStateWithActions(root).state;
}

/** What a session started now is given. Read each time, so turning learning off reaches the next session. */
export const injectedLessons = (root, scope) => (learningEnabled(root) ? renderLessons(learningState(root).lessons, scope) : []);

/** With learning off, search finds as little as a session gets. qmd keeps the last text of an empty file, so nothing to show removes the file. */
export function writeLessonsView(root) {
  const file = viewPath(root);
  const text = learningEnabled(root) ? lessonsMarkdown(learningState(root).lessons) : '';
  if (!text) rmSync(file, { force: true });
  else if (readPrivate(file, MAX_STATE_BYTES) !== text) writePrivate(file, text);
}
