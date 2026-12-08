import { expect, test } from 'bun:test';
import { projectLaunchDefault } from '../src/cli/launch-defaults-projection.mjs';
import { isWritablePreference } from '../src/cli/ui-preferences-contract.mjs';

const target = { name: 'private-worker', workerId: 'aaaaaaaa-1111-2222-3333-444444444444', pairedAt: '2025-10-01T00:02:00.000Z', pairingId: 'f'.repeat(64), token: 'private-token' };

test('launch summary omits models, paths, prompts and execution grants', () => {
  const values = { newHobkin: { cwd: '/private-directory', engine: { kind: 'tier', tier: 'high', model: 'private-model', prompt: 'private-prompt' }, grant: true } };
  const result = projectLaunchDefault('newHobkin', values);
  expect(result).toMatchObject({ status: 'saved', writable: false, summary: { engine: 'tier', tier: 'high', hasFolder: true }, effective: { status: 'not observed' } });
  expect(JSON.stringify(result)).not.toContain('private-directory');
  expect(JSON.stringify(result)).not.toContain('private-model');
  expect(JSON.stringify(result)).not.toContain('private-prompt');
  expect(result.summary).not.toHaveProperty('grant');
  expect(values.newHobkin.cwd).toBe('/private-directory');
  for (const kind of ['pi', 'claude', 'antigravity']) expect(projectLaunchDefault('newHobkin', { newHobkin: { cwd: null, engine: { kind, model: 'private-model' } } }).summary).toEqual({ engine: kind, hasFolder: false });
});

test('compute summary distinguishes recorded destination and workspace choice without identifiers', () => {
  const row = { project: '/private-project', form: 'chat', machine: target, subagents: null, workspace: { name: 'private-workspace', source: 'project', testing: false }, projectSource: '/private-source', permitted: true };
  const values = { lastCompute: [row, { project: null, form: 'chat', machine: null, subagents: null, workspace: { name: 'empty', source: 'empty', testing: true } }] };
  const result = projectLaunchDefault('lastCompute', values);
  expect(result.summary).toEqual({ truncated: false, rows: [
    { form: 'chat', scope: 'named', machine: 'named', subagents: 'local', workspace: 'saved', source: 'project', testing: false, hasProjectSource: true },
    { form: 'chat', scope: 'local', machine: 'local', subagents: 'local', workspace: 'saved', source: 'empty', testing: true, hasProjectSource: 'unset' },
  ] });
  const text = JSON.stringify(result);
  for (const secret of ['/private-project', 'private-worker', 'private-workspace', target.workerId, target.pairingId, target.pairedAt, target.token, '/private-source', 'permitted']) expect(text).not.toContain(secret);
  expect(values.lastCompute[0]).toEqual(row);
});

test('unknown, unset, malformed and unrecognized data are not made into defaults', () => {
  for (const key of ['newHobkin', 'lastCompute']) {
    expect(projectLaunchDefault(key, null).status).toBe('unset');
    expect(projectLaunchDefault(key, {}).status).toBe('unset');
    expect(projectLaunchDefault(key, { [key]: 'private-data' }).status).toBe('invalid');
  }
  expect(projectLaunchDefault('newHobkin', { newHobkin: { engine: { kind: 'tier', tier: 'private-tier' }, cwd: 'private-relative' } }).summary).toEqual({ engine: 'tier', tier: 'unknown', hasFolder: 'unknown' });
  expect(projectLaunchDefault('newHobkin', { newHobkin: { engine: { kind: 'autoresearch' } } }).summary).toEqual({ engine: 'unknown', hasFolder: 'unknown' });
  expect(projectLaunchDefault('lastCompute', { lastCompute: [{ form: 'ludicrous', project: null, machine: { name: 'worker' }, workspace: { name: 'bad/path', source: 'project' } }] }).summary.rows).toEqual([{ form: 'ludicrous', scope: 'unknown', machine: 'unknown', subagents: 'unknown', workspace: 'unknown' }]);
  const bounded = projectLaunchDefault('lastCompute', { lastCompute: Array(40).fill(null) }).summary;
  expect(bounded.truncated).toBe(true);
  expect(bounded.rows).toHaveLength(32);
  expect(bounded.rows[0]).toEqual({ form: 'unknown', scope: 'unknown', machine: 'unknown', subagents: 'unknown', workspace: 'unset' });
});

test('generic preference admission excludes work policy and private launch defaults', () => {
  for (const key of ['agents', 'dailyTokens', 'newHobkin', 'lastCompute', 'newHobkin.cwd', 'usage.upload', 'feedback.outbox', '__proto__']) expect(isWritablePreference(key)).toBe(false);
  for (const key of ['movement', 'usageEvents', 'feedback']) expect(isWritablePreference(key)).toBe(true);
});
