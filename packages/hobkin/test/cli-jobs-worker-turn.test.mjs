import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHarness } from '../src/cli/harnesses.mjs';
import { doneExtension } from '../src/cli/done-extension.mjs';
import { BRIDGE } from '../src/cli/bridge.mjs';

function worker(t, body, options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'worker-turn-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const controller = new AbortController();
  t.after(() => controller.abort());
  const ready = Promise.withResolvers();
  const idles = [];
  const nextIdle = Promise.withResolvers();
  const secondIdle = Promise.withResolvers();
  const program = `
    let input = '', prompts = 0;
    const send = event => process.stdout.write(JSON.stringify(event) + '\\n');
    const say = text => send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] } });
    const settle = () => send({ type: 'agent_settled' });
    const done = report => send({ type: 'extension_ui_request', id: 'done', method: 'input', title: ${JSON.stringify(BRIDGE)}, placeholder: JSON.stringify({ op: 'done', report }) });
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      input += chunk;
      let end;
      while ((end = input.indexOf('\\n')) >= 0) {
        const cmd = JSON.parse(input.slice(0, end));
        input = input.slice(end + 1);
        const reply = data => send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data });
        if (cmd.type === 'get_state') reply({ sessionId: 'worker', thinkingLevel: 'medium', model: { provider: 'fixture', id: 'test' } });
        else if (cmd.type === 'get_session_stats') reply({ sessionId: 'worker' });
        else if (cmd.type === 'prompt') {
          reply({ disposition: 'started' });
          prompts++;
          send({ type: 'agent_start' });
          send({ type: 'test_prompt', message: cmd.message });
          ${body}
        } else if (cmd.type === 'extension_ui_response') { say('Finished.'); settle(); }
        else reply();
      }
    });`;
  const messages = [];
  const run = runHarness({ id: 'f094b0ba-036c-4abc-9198-745fd1226765', harness: 'pi', cwd, model: null,
    effort: 'medium', prompt: 'Fix the totals.', sessionFile: join(cwd, 'job.jsonl'), untilDone: true,
    extensions: [doneExtension], signal: controller.signal }, {
    spawnProcess: (_command, _args, args) => spawn(process.execPath, ['--input-type=module', '-e', program], args),
    teamsDir: cwd,
    onReady: ready.resolve,
    onIdle(text) { idles.push(text); (idles.length === 1 ? nextIdle : secondIdle).resolve(text); },
    onEvent(event) { if (event.type === 'test_prompt') messages.push(event.message); },
    ...options,
  });
  return { run, controller, ready: ready.promise, idle: nextIdle.promise, secondIdle: secondIdle.promise, idles, messages };
}

test('a worker asked to proceed does not go idle on a no-tool future-tense promise', { timeout: 8000 }, async t => {
  const job = worker(t, `
    if (prompts === 1) { say('Which checkout?'); settle(); }
    else if (prompts === 2) { say('I’ll implement the change and verify it.'); settle(); }
    else { send({ type: 'tool_execution_end', toolName: 'read' }); done('Useful: Fixed and verified.'); }
  `);
  assert.equal(await job.idle, 'Which checkout?');
  await (await job.ready)('Use main, so do it.');
  const result = await Promise.race([job.run, job.secondIdle.then(() => ({ status: 'idle' }))]);
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Useful: Fixed and verified.');
  assert.equal(job.idles.length, 1);
  assert.equal(job.messages.length, 3);
  assert.match(job.messages[2], /does not grant.*permission/i);
});

test('an approval followed by a promise to keep the change small is checked on that turn', { timeout: 8000 }, async t => {
  const job = worker(t, `
    if (prompts === 1) { say('Should I implement the checkpoint?'); settle(); }
    else if (prompts === 2) { say('Approved. I’ll keep the checkpoint improvement small and preserve the existing verification requirements.'); settle(); }
    else { say('Which checkout should I use?'); settle(); }
  `);
  await job.idle;
  await (await job.ready)('ok');
  assert.equal(await job.secondIdle, 'Which checkout should I use?');
  assert.equal(job.messages.length, 3);
  job.controller.abort();
  assert.equal((await job.run).status, 'interrupted');
});

test('a repeated promise gets one correction and an honest idle warning, not a loop or completion', { timeout: 8000 }, async t => {
  const job = worker(t, `say('I will implement the fix.'); settle();`);
  assert.match(await job.idle, /no tool.*not.*verified/i);
  assert.equal(job.messages.length, 2);
  job.controller.abort();
  assert.equal((await job.run).status, 'interrupted');
});

test('a correction that only elicits an acknowledgement still surfaces an unverified outcome', { timeout: 8000 }, async t => {
  const job = worker(t, `say(prompts === 1 ? 'I will implement the fix.' : 'Okay.'); settle();`);
  assert.match(await job.idle, /not verified/);
  assert.equal(job.messages.length, 2);
  job.controller.abort();
  assert.equal((await job.run).status, 'interrupted');
});

test('a correction can reveal a legitimate question, which the worker publishes normally', { timeout: 8000 }, async t => {
  const job = worker(t, `say(prompts === 1 ? 'I will implement the fix.' : 'Which branch may I edit?'); settle();`);
  assert.equal(await job.idle, 'Which branch may I edit?');
  assert.equal(job.messages.length, 2);
  job.controller.abort();
  assert.equal((await job.run).status, 'interrupted');
});

for (const [name, text, tool, schedule] of [
  ['question', 'I’ll implement this. Which branch should I use?'],
  ['blocked', 'I’ll implement this once you approve the change.'],
  ['stop', 'I will stop here as requested.'],
  ['status', 'CI is still running.'],
  ['scheduled', 'I will check the results.', null, true],
  ['tool-backed', 'I will check the results.', 'hobkin_schedule'],
]) {
  test(`a ${name} turn is allowed to idle without correction`, { timeout: 8000 }, async t => {
    const job = worker(t, `
      ${tool ? `send({ type: 'tool_execution_end', toolName: ${JSON.stringify(tool)} });` : ''}
      say(${JSON.stringify(text)}); settle();
    `, schedule ? { schedules: { liveUntil: () => Date.now() + 3600000 } } : {});
    assert.equal(await job.idle, text);
    assert.equal(job.messages.length, 1);
    job.controller.abort();
    assert.equal((await job.run).status, 'interrupted');
  });
}
