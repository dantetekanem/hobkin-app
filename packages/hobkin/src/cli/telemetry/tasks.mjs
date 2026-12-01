import { join } from 'node:path';
import { taskActivities } from './models.mjs';
import { acceptanceCriteria, passedCriteria } from '../work/controls.mjs';
import { readRecords } from '../work/metrics.mjs';
import { itemStates, paths } from '../work/store.mjs';

const closed = new Set(['done', 'merged', 'declined', 'dropped']);

// Read the whole item history: an ask can predate the window and its last metadata edit is not its finish.
function currentTasks(records, project, now) {
  const tasks = new Map();
  for (const line of records) {
    const at = line.updatedAt ?? line.at;
    if (typeof line.id !== 'string' || !(Date.parse(at) <= now)) continue;
    if (typeof line.key === 'string' && !line.updatedAt) {
      tasks.set(line.id, { project, item: line.id, filedAt: at, state: null, stateAt: null, deploy: null, landed: null, criteria: acceptanceCriteria(typeof line.brief === 'string' ? line.brief : '') });
    }
    const task = tasks.get(line.id);
    if (!task) continue;
    task.updatedAt = at;
    if (itemStates.includes(line.state) && task.state !== line.state) Object.assign(task, { state: line.state, stateAt: at });
    if ('acceptance' in line) task.checksPassed = task.criteria.length > 0 && passedCriteria(task.criteria, line.acceptance).length === task.criteria.length;
    if ('deploy' in line) task.deploy = line.deploy;
    if ('landed' in line) task.landed = line.landed;
  }
  return [...tasks.values()];
}

function taskRow({ project, item, filedAt, state, stateAt, landed, deploy, checksPassed }) {
  const rollout = ['live', 'regressed', 'deploying', 'waiting'].includes(deploy?.state) ? deploy.state : null;
  const verifiedMerge = state === 'merged' && landed?.route === 'proof' && landed.sha;
  const evidence = rollout === 'live' ? 'live-deploy' : rollout === 'regressed' ? 'deployment-regression'
    : !rollout && verifiedMerge ? 'proof-merge' : !rollout && state === 'done' && checksPassed ? 'acceptance-checks' : null;
  const outcome = evidence === 'deployment-regression' ? 'failed' : evidence ? 'succeeded' : 'unknown';
  const endedAt = rollout ? (['live', 'regressed'].includes(rollout) ? deploy.at : null) : closed.has(state) ? stateAt : null;
  const elapsed = Date.parse(endedAt) - Date.parse(filedAt);
  return { project, item, filedAt, state, rollout, outcome, evidence, endedAt, elapsedMs: elapsed >= 0 ? elapsed : null };
}

export function taskView(events, { root, since, now }) {
  const activityOf = taskActivities(events.filter(event => Date.parse(event.at) <= now));
  const gaps = [];
  const projects = readRecords(join(root, 'work', 'projects.jsonl'), 'the project list', gaps);
  const tasks = [];
  for (const slug of new Set(projects.map(project => project.slug))) {
    if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) continue;
    const records = readRecords(paths(root, slug).items, `${slug}'s items`, gaps);
    for (const task of currentTasks(records, slug, now)) {
      if (Date.parse(task.updatedAt) >= since) tasks.push({ ...taskRow(task), activity: activityOf(task) });
    }
  }
  const succeeded = tasks.filter(task => task.outcome === 'succeeded').length;
  const failed = tasks.filter(task => task.outcome === 'failed').length;
  return { tasks, outcomes: { succeeded, failed, unknown: tasks.length - succeeded - failed,
    successRate: succeeded + failed ? succeeded / (succeeded + failed) : null }, gaps };
}
