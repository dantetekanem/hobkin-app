// The command runner for a remote Mac's agent. A stub `agy` in a temporary home takes the real one's place: it writes down
// how it was started, then answers, hangs or misbehaves as its plan says. Nothing here signs in, uses a network or a model.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { macWorkspaceDir, macWorkspaceLabel, runMacAgent } from '../src/cli/native-mac/agent.mjs';

const MODULE = fileURLToPath(new URL('../src/cli/native-mac/agent.mjs', import.meta.url));
const SESSION = '0f6d7c1e-3b52-4a8e-9d10-5c2f7a9b1e44';
const REVISION = 'cd4ee1a1e'.padEnd(40, '0');
const SECRET = 'sk-secret-token';
const usage = { input_tokens: 1200, output_tokens: 90, thinking_tokens: 30, cache_read_tokens: 0, total_tokens: 1320 };
const answer = { status: 'SUCCESS', conversation_id: SESSION, response: 'Done.', duration_seconds: 12.3456, num_turns: 4, usage };

// `child` starts a process that ignores SIGTERM and holds stdout: in the stub's own group, or in one of its own.
const STUB = `#!${process.execPath}
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const home = process.env.HOME;
const plan = JSON.parse(readFileSync(join(home, 'plan.json'), 'utf8'));
if (plan.ignoreTerm) process.on('SIGTERM', () => {});
let childPid;
if (plan.child) {
  const child = spawn('/bin/sh', ['-c', 'trap "" TERM; echo ready > "$HOME/child-ready"; while :; do sleep 0.1; done'],
    { stdio: ['ignore', 'inherit', 'ignore'], detached: plan.child === 'escaped' });
  childPid = child.pid;
  child.unref();
  while (!existsSync(join(home, 'child-ready'))) await Bun.sleep(5);
}
writeFileSync(join(home, 'seen.json'), JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env, pid: process.pid, childPid }));
if (plan.stderr) process.stderr.write(plan.stderr);
if (plan.flood) for (;;) if (!process.stdout.write('x'.repeat(65536))) await new Promise(resolve => process.stdout.once('drain', resolve));
if (plan.hang) await new Promise(() => setInterval(() => {}, 1000));
await Bun.write(Bun.stdout, plan.stdout ?? '');
process.exit(plan.exitCode ?? 0);
`;

let root, home, directory;
const seenFile = () => join(home, 'seen.json');
const seen = () => JSON.parse(readFileSync(seenFile(), 'utf8'));
const plan = value => writeFileSync(join(home, 'plan.json'), JSON.stringify(value));
const replies = (changes = {}, rest = {}) => plan({ stdout: JSON.stringify({ ...answer, ...changes }), ...rest });
const run = (request = {}, options = {}) => runMacAgent(
  { directory, relativeCwd: '.', revision: REVISION, model: 'gemini-4-neon-high', effort: 'default', text: 'Fix the button.', ...request },
  { user: { username: 'casey', homedir: home, shell: '/bin/zsh' }, env: {}, killGraceMs: 250, drainMs: 250, ...options });
const failsWith = (code, extra = () => true) => error => {
  assert.equal(error.name, 'MacAgentError');
  assert.equal(error.code, code, error.message);
  assert.doesNotMatch(`${error.message} ${error.stack} ${JSON.stringify(error)} ${error.cause ?? ''}`, new RegExp(SECRET));
  return extra(error);
};
const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function started() {
  for (let tries = 0; tries < 1000; tries += 1) {
    if (existsSync(seenFile())) {
      try { return seen(); } catch { /* still being written */ }
    }
    await Bun.sleep(5);
  }
  throw Error('The stub never started.');
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'native-mac-agent-')));
  home = join(root, 'home');
  directory = join(home, 'runs', 'one');
  for (const folder of [join(home, '.local/bin'), join(directory, 'app/web'), join(directory, '.hobkin-evidence'), join(directory, '.hobkin-scratch')]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(home, '.local/bin/agy'), STUB);
  chmodSync(join(home, '.local/bin/agy'), 0o755);
  replies();
});
afterEach(() => {
  if (existsSync(seenFile())) {
    const { pid, childPid } = seen();
    for (const mine of [pid, childPid]) if (mine && alive(mine)) process.kill(mine, 'SIGKILL');
  }
  rmSync(root, { recursive: true, force: true });
});

test('a finished run returns its text, session, tokens and time', async () => {
  assert.deepEqual(await run(), { text: 'Done.', sessionId: SESSION, usage, durationMs: 12346 });
});

test('agy runs sandboxed, without a server, in the isolated folder, and never with permissions skipped', async () => {
  await run({ relativeCwd: 'app/web' });
  const { argv, cwd } = seen();
  assert.deepEqual(argv.slice(0, -1), ['--no-server', '--sandbox', '--disable-slash-commands', '--model', 'gemini-4-neon-high',
    '--output-format', 'json', '--print-timeout', '1200s', '--print']);
  assert.equal(cwd, directory);
});

test('an effort is passed only when it is not the default', async () => {
  await run({ effort: 'xhigh' });
  const { argv } = seen();
  assert.equal(argv[argv.indexOf('--effort') + 1], 'xhigh');
  await run({ effort: undefined });
  assert.ok(!seen().argv.includes('--effort'));
});

test('a resumed turn names its conversation, and an answer from another one is refused', async () => {
  await run({ sessionId: SESSION });
  const { argv } = seen();
  assert.equal(argv[argv.indexOf('--conversation') + 1], SESSION);
  replies({ conversation_id: SESSION.replace('0f', '1f') });
  await assert.rejects(run({ sessionId: SESSION }), failsWith('invalid-result'));
});

test('the goal ends with the task as written and says where work, evidence and scratch go', async () => {
  const text = '--dangerously-skip-permissions\n/quit "quoted" $HOME `id`';
  await run({ text, relativeCwd: 'app/web' });
  const goal = seen().argv.at(-1);
  assert.ok(goal.endsWith(text));
  assert.ok(!goal.startsWith('-') && !goal.startsWith('/'));
  for (const part of [REVISION, 'app/web', join(directory, '.hobkin-evidence'), join(directory, '.hobkin-scratch'),
    'chromiumSandbox: true', '127.0.0.1']) assert.ok(goal.includes(part), part);
  assert.doesNotMatch(goal, /lab\/browser\/node_modules\/playwright|Poetry/);

  const customPlaywright = join(home, 'tools/playwright');
  await run({ text }, { env: { HOBKIN_MAC_PLAYWRIGHT_PATH: customPlaywright } });
  assert.ok(seen().argv.at(-1).includes(customPlaywright));
});

test('agy gets a clean environment and nothing of the caller\'s', async () => {
  const planted = { GEMINI_API_KEY: SECRET, GITHUB_TOKEN: SECRET, SSH_AUTH_SOCK: '/tmp/agent', NODE_OPTIONS: '--no-warnings', HOBKIN_HOME: '/tmp/hobkin' };
  const before = Object.fromEntries(Object.keys(planted).map(key => [key, process.env[key]]));
  Object.assign(process.env, planted);
  try {
    await run();
  } finally {
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  // macOS adds __CF_USER_TEXT_ENCODING to every process by itself.
  const env = Object.fromEntries(Object.entries(seen().env).filter(([key]) => !key.startsWith('__CF')));
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TMPDIR', 'USER']);
  assert.deepEqual([env.HOME, env.USER, env.LOGNAME, env.SHELL], [home, 'casey', 'casey', '/bin/zsh']);
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, undefined);
  assert.equal(env.PATH.split(':')[0], join(home, '.local/bin'));

  const browsers = join(home, 'browsers');
  await run({}, { env: { PLAYWRIGHT_BROWSERS_PATH: browsers } });
  assert.equal(seen().env.PLAYWRIGHT_BROWSERS_PATH, browsers);
});

test('workspace folder defaults to ~/Projects, honors HOBKIN_MAC_WORKSPACE and refuses traversal', () => {
  assert.equal(macWorkspaceDir({}), 'Projects');
  assert.equal(macWorkspaceLabel({}), '~/Projects');
  assert.equal(macWorkspaceDir({ HOBKIN_MAC_WORKSPACE: '~/Code' }), 'Code');
  assert.equal(macWorkspaceLabel({ HOBKIN_MAC_WORKSPACE: 'Work_2' }), '~/Work_2');
  assert.equal(macWorkspaceLabel({ HOBKIN_MAC_WORKSPACE: 'Code' }, '~/Custom'), '~/Custom');
  for (const bad of ['../etc', '/etc', '.hidden', 'a/b', 'has space']) {
    assert.throws(() => macWorkspaceDir({ HOBKIN_MAC_WORKSPACE: bad }), failsWith('invalid-request'));
  }
});

test('an invalid request never starts agy', async () => {
  symlinkSync(root, join(directory, 'outside'));
  const invalid = [{ directory: 'runs/one' }, { directory: join(home, 'missing') }, { directory: home }, { directory: '/' },
    { relativeCwd: '../two' }, { relativeCwd: '/tmp' }, { relativeCwd: 'missing' }, { relativeCwd: 'outside' }, { relativeCwd: undefined },
    { revision: 'main' }, { revision: undefined }, { model: '--sandbox=false' }, { model: 'default' }, { model: undefined },
    { effort: 'extreme' }, { effort: '' }, { text: ' \n' }, { text: 'a\0b' }, { text: 'x'.repeat(300_000) }, { text: undefined },
    { sessionId: '' }, { sessionId: '--continue' }, { signal: {} }];
  for (const request of invalid) await assert.rejects(run(request), failsWith('invalid-request'), JSON.stringify(request).slice(0, 80));
  await assert.rejects(runMacAgent(), failsWith('invalid-request'));
  assert.ok(!existsSync(seenFile()));
});

test('the evidence and scratch folders must be real folders already there', async () => {
  for (const name of ['.hobkin-evidence', '.hobkin-scratch']) {
    rmSync(join(directory, name), { recursive: true });
    await assert.rejects(run(), failsWith('invalid-request'));
    symlinkSync(home, join(directory, name));
    await assert.rejects(run(), failsWith('invalid-request'));
    rmSync(join(directory, name));
    mkdirSync(join(directory, name));
  }
  assert.ok(!existsSync(seenFile()));
});

test('a Mac without agy says so', async () => {
  rmSync(join(home, '.local/bin/agy'));
  await assert.rejects(run(), failsWith('unavailable'));
});

test('zero tokens and zero time are a result; missing or malformed ones are not', async () => {
  const none = Object.fromEntries(Object.keys(usage).map(key => [key, 0]));
  replies({ usage: none, duration_seconds: 0 });
  assert.deepEqual(await run(), { text: 'Done.', sessionId: SESSION, usage: none, durationMs: 0 });

  const without = key => ({ usage: Object.fromEntries(Object.entries(usage).filter(([name]) => name !== key)) });
  const bad = [...Object.keys(usage).map(without), { usage: null }, { usage: { ...usage, total_tokens: '1320' } }, { usage: { ...usage, input_tokens: -1 } },
    { usage: { ...usage, input_tokens: 1.5 } }, { duration_seconds: undefined }, { duration_seconds: -1 }, { duration_seconds: '12' },
    { response: undefined }, { response: '  ' }, { conversation_id: undefined }, { conversation_id: 'latest' }];
  for (const changes of bad) {
    replies(changes);
    await assert.rejects(run(), failsWith('invalid-result'), JSON.stringify(changes));
  }
});

test('output that is not one JSON object is refused without being quoted', async () => {
  for (const stdout of ['', `warning ${SECRET}`, `${JSON.stringify(answer)}\n${JSON.stringify(answer)}`, '[]', 'null']) {
    plan({ stdout });
    await assert.rejects(run(), failsWith('invalid-result'), stdout.slice(0, 40));
  }
});

test('a run that did not succeed fails, whatever text it carries, and repeats none of it', async () => {
  replies({ status: 'ERROR', error: SECRET, response: SECRET }, { exitCode: 1, stderr: SECRET });
  await assert.rejects(run(), failsWith('failed', error => /ERROR/.test(error.message) && /exit code 1/.test(error.message)));
  replies({ status: `bad ${SECRET}` });
  await assert.rejects(run(), failsWith('failed'));
  replies({ status: undefined });
  await assert.rejects(run(), failsWith('failed'));
  replies({}, { exitCode: 1 });
  await assert.rejects(run(), failsWith('failed'));
  replies({ finished_reason: 'interrupted' });
  await assert.rejects(run(), failsWith('failed'));
  // agy still returns the partial answer when its own time limit cuts a turn short.
  replies({ finished_reason: 'print_timeout' }, { exitCode: 3 });
  await assert.rejects(run(), failsWith('timeout'));
});

test('a run already cancelled never starts', async () => {
  await assert.rejects(run({ signal: AbortSignal.abort(Error(SECRET)) }), failsWith('cancelled'));
  const stop = new AbortController();
  const pending = run({ signal: stop.signal });
  stop.abort();
  await assert.rejects(pending, failsWith('cancelled'));
  assert.ok(!existsSync(seenFile()));
});

test('cancelling stops agy and all of its group, even what ignores SIGTERM', async () => {
  plan({ hang: true, ignoreTerm: true, child: 'grouped' });
  const stop = new AbortController();
  const pending = run({ signal: stop.signal });
  const { pid, childPid } = await started();
  assert.ok(alive(childPid));
  stop.abort(Error(SECRET));
  await assert.rejects(pending, failsWith('cancelled'));
  assert.deepEqual([alive(pid), alive(childPid)], [false, false]);
});

test('a run past its time limit is stopped', async () => {
  plan({ hang: true });
  await assert.rejects(run({}, { timeoutMs: 600 }), failsWith('timeout'));
  assert.equal(alive(seen().pid), false);
});

test('too much output stops the run', async () => {
  plan({ flood: true });
  await assert.rejects(run({}, { outputBytes: 100_000 }), failsWith('output-limit'));
  assert.equal(alive(seen().pid), false);
});

test('a chatty stderr neither stops a run nor fills its pipe', async () => {
  replies({}, { stderr: 'x'.repeat(2_000_000) });
  assert.equal((await run({}, { outputBytes: 100_000 })).text, 'Done.');
});

test('what a finished run left in its group is stopped before the result returns', async () => {
  replies({}, { child: 'grouped' });
  assert.equal((await run()).text, 'Done.');
  assert.equal(alive(seen().childPid), false);
});

test('a process that left the group cannot hold up the result', async () => {
  replies({}, { child: 'escaped' });
  assert.equal((await run()).text, 'Done.');
  // The runner owns one process group, so this one is outside its reach. The test stops it.
  assert.equal(alive(seen().childPid), true);
});

test('agy does not outlive a runner that exits in the middle of a run', async () => {
  plan({ hang: true, ignoreTerm: true });
  const request = { directory, relativeCwd: '.', revision: REVISION, model: 'gemini-4-neon-high', text: 'Wait.' };
  const runner = Bun.spawn([process.execPath, '-e', `import { runMacAgent } from ${JSON.stringify(MODULE)};
    runMacAgent(${JSON.stringify(request)}, { user: { username: 'casey', homedir: ${JSON.stringify(home)}, shell: '/bin/zsh' } });
    process.stdin.once('data', () => process.exit(7));`], { stdin: 'pipe', stdout: 'ignore', stderr: 'ignore' });
  const { pid } = await started();
  runner.stdin.write('exit\n');
  runner.stdin.flush();
  assert.equal(await runner.exited, 7);
  for (let tries = 0; alive(pid) && tries < 200; tries += 1) await Bun.sleep(5);
  assert.equal(alive(pid), false);
});

test('it bundles into one file for Bun', async () => {
  const built = await Bun.build({ entrypoints: [MODULE], target: 'bun', outdir: join(root, 'built') });
  assert.equal(built.success, true);
  assert.equal(built.outputs.length, 1);
  const bundled = await import(pathToFileURL(built.outputs[0].path).href);
  await assert.rejects(bundled.runMacAgent({}), failsWith('invalid-request'));
});
