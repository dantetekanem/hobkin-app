import { randomBytes } from 'node:crypto';
import { appendEvent, GOAL_ID, paths, readItems, readWorkRecords, updateManyItems } from './store.mjs';

/**
 * A project's goals (080-project-goals): what the user wants one project to reach, in their own words. A durable hobkin
 * plans each with the user, files its tasks as the project's items, and Work mode builds them as it builds any item.
 * They are kept beside the project's items, as events that only grow; the last event for a goal wins.
 */

export const GOAL_STATES = ['active', 'paused', 'removed'];
const MOST_WORDS = 4000;
// A task is finished once it is done or has merged. One dropped or declined never counts toward its goal.
const FINISHED = ['done', 'merged'];
const LEFT = ['dropped', 'declined'];
// What a removed goal drops: its tasks that wait in the queue. One running finishes, and the plan never starts it again.
const WAITING = ['open', 'stuck'];

export const readGoals = (root, slug) => readWorkRecords(paths(root, slug).goals, 'id');

function goalOf(root, slug, id) {
  const goal = readGoals(root, slug).find(each => each.id === id);
  if (!goal) throw Error(`${slug} has no goal ${id}.`);
  return goal;
}

/** A goal that can still take a task or a change: one its project has, and not removed. */
export function openGoal(root, slug, id) {
  const goal = goalOf(root, slug, id);
  if (goal.state === 'removed') throw Error(`The goal ${id} of ${slug} was removed, so it takes nothing more.`);
  return goal;
}

/** A new goal, active, in the user's words as they wrote them, without the space around them. */
export function addGoal(root, slug, words, now = Date.now()) {
  const said = typeof words === 'string' ? words.trim() : '';
  if (!said) throw Error('A goal needs your words: what the project should reach.');
  if (said.length > MOST_WORDS) throw Error(`A goal is at most ${MOST_WORDS} characters.`);

  const taken = new Set(readGoals(root, slug).map(goal => goal.id));
  let id;
  do id = randomBytes(3).toString('hex');
  while (taken.has(id) || !GOAL_ID.test(id));

  const goal = { id, words: said, state: 'active', hobkin: null, at: new Date(now).toISOString() };
  appendEvent(paths(root, slug).goals, goal);
  return goal;
}

/** The durable hobkin that plans the goal with the user, for the project's page to open its conversation. */
export function linkGoal(root, slug, id, hobkin, now = Date.now()) {
  openGoal(root, slug, id);
  appendEvent(paths(root, slug).goals, { id, hobkin, updatedAt: new Date(now).toISOString() });
  return goalOf(root, slug, id);
}

/**
 * Pauses, resumes or removes a goal, and answers with it and the titles of the tasks a removal dropped. A paused goal's
 * tasks wait in the queue; a removed goal's waiting tasks are dropped, and it stays removed.
 */
export function changeGoal(root, slug, id, state, now = Date.now()) {
  if (!GOAL_STATES.includes(state)) throw Error(`A goal is active, paused or removed, not ${state}.`);
  openGoal(root, slug, id);

  appendEvent(paths(root, slug).goals, { id, state, updatedAt: new Date(now).toISOString() });
  const dropped = state === 'removed' ? dropWaitingTasks(root, slug, id, now) : [];
  return { goal: goalOf(root, slug, id), dropped };
}

function dropWaitingTasks(root, slug, id, now) {
  const waiting = readItems(root, slug).filter(item => item.goal === id && WAITING.includes(item.state));
  if (waiting.length) updateManyItems(root, slug, waiting.map(item => ({ id: item.id, change: { state: 'dropped' } })), now);
  return waiting.map(item => item.title);
}

const EMPTY_TASKS = Object.freeze({ total: 0, finished: 0, working: 0 });

/** Where a goal stands: paused as the user said, else planning until it has tasks, building until all are finished, then done. */
function phaseOf(goal, tasks) {
  if (goal.state === 'paused') return 'paused';
  if (!tasks.total) return 'planning';
  return tasks.finished === tasks.total ? 'done' : 'building';
}

/** A project's goals as Work's status lists them, oldest first, without the removed ones. */
export function goalRows(root, slug, items = readItems(root, slug)) {
  const goals = readGoals(root, slug).filter(goal => goal.state !== 'removed');
  if (!goals.length) return [];
  const countsByGoal = new Map();
  for (const item of items) {
    if (!item.goal || LEFT.includes(item.state)) continue;
    let counts = countsByGoal.get(item.goal);
    if (!counts) {
      counts = { total: 0, finished: 0, working: 0 };
      countsByGoal.set(item.goal, counts);
    }
    counts.total += 1;
    if (FINISHED.includes(item.state)) counts.finished += 1;
    if (item.state === 'doing') counts.working += 1;
  }
  return goals.map(goal => {
    const counts = countsByGoal.get(goal.id);
    const tasks = counts ? { ...counts } : { ...EMPTY_TASKS };
    return {
      id: goal.id,
      words: goal.words,
      state: goal.state,
      phase: phaseOf(goal, tasks),
      hobkin: goal.hobkin ?? null,
      tasks,
      at: goal.at,
    };
  });
}

/** The goals whose tasks the plan holds, by id: a paused one's tasks wait, and a removed one's never start. */
export function heldGoals(root, slug) {
  const held = readGoals(root, slug).filter(goal => goal.state !== 'active');
  return new Map(held.map(goal => [goal.id, goal.state]));
}
