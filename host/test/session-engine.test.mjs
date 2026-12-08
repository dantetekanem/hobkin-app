import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { HobkinApplication } from 'hobkin/src/cli/application.mjs';
import { atomicJson, initialize } from 'hobkin/src/cli/config.mjs';
import { main } from 'hobkin/src/cli/main.mjs';
import { sessionsToWake } from 'hobkin/src/cli/session-log.mjs';
import { fakePi } from '../../packages/hobkin/test/helpers/pi-session.mjs';
import { CLAUDE_CODE_DEFAULTS } from '../../shared/protocol/claude-code.ts';
import { agentHarness } from '../src/claude-code/agents.ts';
import { ClaudeRuns } from '../src/claude-code/runs.ts';

// No account or real model. Record the native argv, await a steering message, then report a model different from the alias.
const standIn = `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const value = flag => args[args.indexOf(flag) + 1];
const session_id = value('--session-id');
let started = false;
for await (const line of console) {
  const input = JSON.parse(line);
  if (input.type !== 'user') continue;
  if (!started) {
    appendFileSync('launches', JSON.stringify([value('--model'), value('--effort'), value('--permission-mode'), process.env.HOBKIN_CANVAS_RUN]) + '\\n');
    started = true;
  } else {
    console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id, model: 'observed-model' }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id, result: 'Useful: Fixture finished.' }));
  }
}`;

const pin = ['--engine', 'claude', '--model', 'fable', '--effort', 'xhigh'];

test('one owned high job pins Claude without changing high=Astra, its permissions, or its parent wake', { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-session-choice-'));
  const claude = join(root, 'claude');
  let app;
  try {
    const config = initialize(root, { cwd: root });
    config.main.model = 'fixture/local';
    config.tiers = { high: { model: 'openai-codex/gpt-6-astra', effort: 'high' } };
    atomicJson(join(root, 'config.json'), config);
    writeFileSync(claude, standIn, { mode: 0o700 });
    const rows = new ClaudeRuns();
    const native = await agentHarness({ settings: () => ({ ...CLAUDE_CODE_DEFAULTS, permissions: 'ask' }), findClaude: () => claude,
      ask: async () => null, runs: rows }, async id => Object.values((await app.runtime.state()).runs).find(run => run.harnessId === id));
    const ordinary = [];
    let ready = Promise.withResolvers();
    app = await HobkinApplication.open(root, {
      fetch: () => { throw Error('Fixture has no network'); },
      createMain: fakePi(root).createMain, intervalMs: 60_000, claudeSessionPins: true,
      runHarness: (request, options) => {
        if (request.harness !== 'pi') return native(request, { ...options, onReady(send) { options.onReady(send); ready.resolve(); } });
        if (request.env?.HOBKIN_CANVAS_RUN?.startsWith('session:')) ordinary.push([request.model, request.effort]);
        return Promise.resolve({ status: 'completed', text: 'Tier job finished.', cost: null });
      },
    });
    const queue = async flags => {
      let json = '';
      await main(['session', '--home', root, '--cwd', root, '--tier', 'high', ...flags], { write: s => { json += s; } },
        { env: {}, input: Readable.from(['Check the fixture.']) });
      return JSON.parse(json);
    };
    const pinned = await queue([...pin, '--wake']);
    const id = `session:${pinned.name}`;
    const tick = app.tickSessions();
    await Promise.race([ready.promise, tick.then(() => { throw Error('No native runner admitted'); })]);
    const live = rows.mark(await app.refresh()).runs.find(run => run.id === id);
    assert.deepEqual([live.state, live.onClaudeCode, live.model, live.effort], ['running', true, undefined, undefined]);
    await app.runner.messageCheck({ scheduleId: `session.${pinned.name}`, runId: id, message: 'Finish now.' });
    await tick;
    const run = (await app.runtime.state()).runs[id];
    assert.equal(run.status, 'completed', run.result?.error);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'launches'), 'utf8')), ['fable', 'xhigh', 'default', id]);
    assert.equal(run.model, undefined, 'the pin is not an observed model');
    assert.deepEqual([run.result.model, run.result.effort, run.performance.effort], ['claude-code/observed-model', undefined, null]);
    const [shown] = rows.mark({ runs: [run] }).runs;
    assert.deepEqual([shown.model, shown.effort], ['claude-code/observed-model', undefined]);
    assert.equal(readFileSync(pinned.report, 'utf8'), 'Useful: Fixture finished.');
    assert.deepEqual(sessionsToWake(root).map(s => s.name), [pinned.name]);

    ready = Promise.withResolvers();
    const stopped = await queue([...pin, '--wake']);
    const ending = app.tickSessions();
    await Promise.race([ready.promise, ending.then(() => { throw Error('No native runner to stop'); })]);
    assert.equal(await app.runner.kill(`session:${stopped.name}`, { source: 'user', reason: 'Stop the fixture.' }), true);
    await ending;
    const cutOff = (await app.runtime.state()).runs[`session:${stopped.name}`];
    assert.deepEqual([cutOff.status, cutOff.result.model, cutOff.result.effort], ['interrupted', undefined, undefined]);
    assert.equal(sessionsToWake(root).find(s => s.name === stopped.name).stopRunId, cutOff.id);

    await queue([]);
    await app.tickSessions();
    assert.deepEqual(ordinary, [['openai-codex/gpt-6-astra', 'high']]);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'config.json'))).tiers, config.tiers);
    await app.close();
    app = null;
    await assert.rejects(queue(pin), /host.*activate/i, 'a stale host receipt must not accept new pins');
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
