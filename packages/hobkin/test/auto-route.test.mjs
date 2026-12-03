import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { classifyFirstPrompt } from '../src/cli/auto-route.mjs';

const config = { tiers: { fast: { model: 'mock/fast', effort: 'low' } } };
const input = { root: '/unused', text: 'Fix the tests in Alpha', projects: [{ id: 'alpha', label: 'Alpha' }] };
const work = { kind: 'work', tier: 'mid', projectIds: ['alpha'], scratch: false, testing: true };
const mocked = output => ({ config, run: async () => ({ status: 'completed', text: JSON.stringify(output) }) });

test('asks the configured Fast model once with no tools or project cwd', async () => {
  let calls = 0;
  const result = await classifyFirstPrompt(input, { config, run: async request => {
    calls++;
    assert.equal(request.model, 'mock/fast');
    assert.equal(request.effort, 'low');
    assert.notEqual(request.cwd, input.root);
    assert.deepEqual(JSON.parse(request.prompt), { text: input.text, projects: input.projects });
    const args = buildInvocation(request).args;
    for (const arg of ['--no-tools', '--no-mcp', '--no-context-files', '--no-skills', '--no-extensions', '--no-approve']) assert.ok(args.includes(arg));
    return { status: 'completed', text: JSON.stringify(work) };
  } });
  assert.deepEqual(result, work);
  assert.equal(calls, 1);
});

test('accepts conversational answers and explicit scratch work', async () => {
  const answer = { kind: 'answer', text: 'Which project do you mean?' };
  assert.deepEqual(await classifyFirstPrompt(input, mocked(answer)), answer);
  const scratch = { ...work, projectIds: [], scratch: true };
  assert.deepEqual(await classifyFirstPrompt(input, mocked(scratch)), scratch);
});

test('malformed, ambiguous or excessive suggestions cannot become work', async () => {
  for (const invalid of [
    { ...work, projectIds: ['unknown'] }, { ...work, projectIds: ['alpha', 'alpha'] },
    { ...work, scratch: true }, { ...work, tier: 'super' },
    { ...work, testing: 1 }, { ...work, machine: 'worker' }, { kind: 'answer', text: ' ' },
    { kind: 'answer', text: 'a'.repeat(16001) },
  ]) assert.equal((await classifyFirstPrompt(input, mocked(invalid))).kind, 'answer');
});

test('a project task without a clear name remains a routing question, not a new scratch task', async () => {
  const unspecified = { ...work, projectIds: [], scratch: false };
  assert.deepEqual(await classifyFirstPrompt(input, mocked(unspecified)), unspecified);
});

test('honors a supported launcher but never relaxes Auto’s no-extensions boundary', async () => {
  const launcher = { command: ['company-pi'] };
  const settings = { ...config, launcher };
  await classifyFirstPrompt(input, { config: settings, run: async request => {
    assert.deepEqual(request.launcher, launcher);
    assert.ok(buildInvocation(request).args.includes('--no-extensions'));
    return { status: 'completed', text: JSON.stringify(work) };
  } });
  await assert.rejects(classifyFirstPrompt(input, { config: { ...settings, launcher: { ...launcher, managedExtensions: true } }, run: assert.fail }), /launcher/i);
});

test('missing or failed model and cancellation do not create a work suggestion', async () => {
  await assert.rejects(classifyFirstPrompt(input, { config, run: async () => ({ status: 'failed' }) }));
  await assert.rejects(classifyFirstPrompt(input, { config: { background: {} }, run: assert.fail }));
  await assert.rejects(classifyFirstPrompt({ ...input, signal: AbortSignal.abort() }, { config, run: assert.fail }));
});
