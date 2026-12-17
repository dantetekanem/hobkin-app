import assert from 'node:assert/strict';
import test from 'node:test';
import { routineBrowserForAgent, routineBrowserForToken } from '../src/cli/routine-browser.mjs';
import { formatSchedule, parseSchedule } from '../src/cli/schedules.mjs';
import { parseWorkflow } from '../src/cli/workflows.mjs';

const origins = ['https://example.org', 'https://jobs.example.org'];
const schedule = {
  id: 'daily', title: 'Daily check', cadence: 'daily', at: '09:00', timezone: 'UTC', enabled: true,
  harness: 'pi', effort: 'high', cwd: '/test', context: [], prompt: 'Check approved sources.', browserOrigins: origins,
};

test('native browser opt-in accepts only 1–8 distinct canonical HTTPS origins, with implicit port 443', () => {
  const parse = browserOrigins => parseSchedule(formatSchedule({ ...schedule, browserOrigins }), 'daily', 'daily.md');
  const eight = Array.from({ length: 8 }, (_, i) => `https://site-${i}.example.org`);
  assert.equal(parse(undefined).browserOrigins, undefined);
  assert.deepEqual(parse([origins[0]]).browserOrigins, [origins[0]]);
  assert.deepEqual(parse(eight).browserOrigins, eight);
  for (const bad of [null, false, origins[0], [], [null], [...origins, origins[0]], [...eight, origins[0]]]) {
    assert.throws(() => parse(bad), /browserOrigins/);
  }
  for (const bad of [
    'http://example.org', 'HTTPS://example.org', 'https://EXAMPLE.org', 'https://example.org/',
    'https://example.org/path', 'https://example.org?query', 'https://example.org#part', 'https://user@example.org',
    'https://example.org:443', 'https://example.org:8443', 'https://*.example.org', ' https://example.org',
    'https://localhost', 'https://app.localhost', 'https://app.local', 'https://intranet', 'https://example.org.',
    'https://127.0.0.1', 'https://127.1', 'https://2130706433', 'https://[::1]', 'https://[2001:db8::1]',
    'https://.example.org', 'https://-app.example.org', 'https://example..org', `https://${'a'.repeat(64)}.org`,
    `https://${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}`,
  ]) assert.throws(() => parse([...origins, bad]), /browserOrigins/, bad);
});

test('integration workflows cannot opt in through their routine-shaped metadata', () => {
  const { enabled, ...workflow } = schedule;
  assert.throws(() => parseWorkflow(formatSchedule(workflow), { name: schedule.id, path: 'daily.md', integration: 'example' }, {}), /browserOrigins/);
});

test('the host asks the same runner, without inferring grants from a run record or a title', () => {
  const grant = { run: 'daily:2026-01-02', origins: ['https://example.org'], signal: new AbortController().signal };
  const app = { runner: {
    routineBrowserForAgent: agent => agent === grant.run ? grant : undefined,
    routineBrowserForToken: token => token === 'private' ? grant : undefined,
  } };
  assert.equal(routineBrowserForAgent(app, grant.run), grant);
  assert.equal(routineBrowserForToken(app, 'private'), grant);
  assert.equal(routineBrowserForToken(app, grant.run), undefined);
  assert.equal(routineBrowserForAgent(undefined, grant.run), undefined);
  assert.equal(routineBrowserForToken({ runner: { jobs: new Map([[grant.run, grant]]) } }, grant.run), undefined);
});
