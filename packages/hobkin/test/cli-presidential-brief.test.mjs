import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { initialize } from '../src/cli/config.mjs';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { durableDirections } from '../src/cli/hobkins.mjs';
import { main } from '../src/cli/main.mjs';
import { takeSessionRequests, startSessionJob, resumeSessionJob } from '../src/cli/session-jobs.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const copies = text => (text.match(/^# Presidential Brief$/gm) ?? []).length;
function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-brief-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('main and durable conversations start with one active brief, without registering a second skill', async t => {
  const root = home(t);
  const config = initialize(root, { cwd: root });
  const main = await fakePi(root).createMain({ root, config });
  t.after(() => main.dispose());
  assert.equal(copies(main.resourceLoader.getAppendSystemPrompt().join('\n')), 1);
  assert.ok(!main.resourceLoader.getSkills().skills.some(skill => skill.name === 'presidential-brief'));
  const request = { id: crypto.randomUUID(), cwd: root, harness: 'pi', model: null, effort: 'medium',
    prompt: 'Write a PR description.', sessionFile: join(root, 'conversation.jsonl') };
  const system = extra => buildInvocation({ ...request, ...extra }).args.join('\n');
  assert.equal(copies(system({ purpose: 'durable', directions: durableDirections('abcd1234') })), 1);
  for (const purpose of [undefined, 'work-do', 'short-report', 'reflection']) assert.equal(copies(system({ purpose })), 0, purpose);
});

test('a session job receives the brief only when its command came from a sidebar conversation', async t => {
  const root = home(t);
  initialize(root, { cwd: root });
  async function invokedFrom(env) {
    await main(['session', '--tier', 'mid', '--cwd', root, '--home', root, '--approved'], { write() {} }, { env, input: Readable.from(['Write a report.']) });
    const [session] = takeSessionRequests(root);
    let tracked;
    const launches = [];
    const runner = {
      inboxes: new Map(),
      startTracked(request, start) {
        tracked = request;
        return { work: start() };
      },
      async runHarness(request) {
        const { args } = buildInvocation({ ...request, launcher: { command: ['pi'] } });
        launches.push(args.join('\n'));
      },
    };
    await startSessionJob({ root, runner, model: null, effort: 'medium' }, session);
    await resumeSessionJob({ root, runner }, { ...tracked, wait: { waits: [] } }, () => 'Carry on.');
    return launches.map(copies);
  }
  assert.deepEqual(await invokedFrom({ PI_SESSION_FILE: join(root, 'sessions/main.jsonl') }), [1, 1]);
  await assert.rejects(invokedFrom({ HOBKIN_TURN: 'a'.repeat(32) }), /hobkin tell main/);
  for (const env of [{}, { PI_SESSION_FILE: join(root, 'jobs/session.jsonl') },
    { PI_SESSION_ID: 'in-memory-child' }, { PI_SESSION_FILE: join(root, 'team/child.jsonl') }]) {
    assert.deepEqual(await invokedFrom(env), [0, 0]);
  }
});
