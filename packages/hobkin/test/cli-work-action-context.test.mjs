import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workActionContext } from '../src/cli/work/action-context.mjs';

const project = { slug: 'api', name: 'API' };
const branch = 'hobkin/measure';
const pr = 'https://github.com/acme/api/pull/42';
const units = [
  { kind: 'pr', branch, url: 'https://github.com/acme/api/pull/41', title: 'Unrelated' },
  { kind: 'pr', branch, url: pr, title: 'Measure latency' },
];

test('Work action metadata snapshots only the exact linked pull request', () => {
  assert.deepEqual(workActionContext(project, { branch, pr }, units), {
    project: 'API', branch, pullRequest: { number: 42, url: pr, title: 'Measure latency' },
  });
  assert.deepEqual(workActionContext(project, { branch, pr }, units.slice(0, 1)), {
    project: 'API', branch, pullRequest: { number: 42, url: pr },
  });
  assert.deepEqual(workActionContext(project, { branch }, units), { project: 'API', branch });
  assert.deepEqual(workActionContext(project), { project: 'API' });
});
