import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HobkinApplication } from '../src/cli/application.mjs';
import { initialize } from '../src/cli/config.mjs';
import {
  encodeClaudeProjectDir, findClaudeSession, listSwarmCandidates, MOST_SESSION_BYTES, MOST_SWARM_AGENTS, recordSwarmAgent,
  resolveRestorableSwarm, restoredEngine, verifyRestorable,
} from '../src/cli/swarm-restore.mjs';
import { TeamsAgents } from '../src/cli/teams-agents.mjs';
import { removeAfterTests } from './helpers/fixture-home.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const LEAD = 'a1b2c3d4';
const never = () => new AbortController().signal;
const jsonl = rows => `${rows.map(row => JSON.stringify(row)).join('\n')}\n`;
const mode = path => statSync(path).mode & 0o777;

/** A home, a project and a Claude Code folder of the test's own. The real ones are never read. */
function folders() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-swarm-')));
  removeAfterTests(root);
  const cwd = join(root, 'my_game.app');
  mkdirSync(cwd);
  return { root, cwd, claudeProjectsDir: join(root, 'claude-projects'), teamsDir: join(root, 'teams') };
}

const piRows = (cwd, said = 'I fixed the lights') => [
  { type: 'session', version: 3, id: randomUUID(), timestamp: '2026-12-25T00:00:00.000Z', cwd },
  { type: 'model_change', id: '1', parentId: null, provider: 'openai-codex', modelId: 'gpt-6.3-astra' },
  { type: 'thinking_level_change', id: '2', parentId: '1', thinkingLevel: 'high' },
  { type: 'message', id: '3', parentId: '2', message: { role: 'user', content: 'Fix the lights' } },
  { type: 'message', id: '4', parentId: '3', message: { role: 'assistant', content: [{ type: 'text', text: said }] } },
];

/** A Pi session where pi-extended-teams keeps one while its agent runs. */
function piFile({ teamsDir, cwd }, name, run = randomUUID(), rows = piRows(cwd)) {
  const dir = join(teamsDir, 'session-abc', 'agent-sessions', name, run);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'session.jsonl');
  writeFileSync(file, jsonl(rows));
  return file;
}

function claudeFile({ claudeProjectsDir, cwd }, { id = randomUUID(), words = 'Fix the lights', name = id } = {}) {
  const dir = join(claudeProjectsDir, encodeClaudeProjectDir(cwd));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, jsonl([
    { type: 'session-owner', sessionId: id },
    { type: 'user', sessionId: id, cwd, message: { role: 'user', content: words } },
  ]));
  return { id, file };
}

const agent = (cwd, name, over = {}) => ({
  key: `session-abc/${name}/run-${name}`, name, role: 'write', cwd, engine: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'high',
  status: 'completed', task: `Task of ${name}`, summary: `${name} is done`, startedAt: 1000, completedAt: 2000, ...over,
});
const only = (at, parent = 'main') => listSwarmCandidates(at.root, parent, at)[0];

async function setup(t) {
  const at = folders();
  initialize(at.root, { cwd: at.root });
  const requests = [];
  const app = await HobkinApplication.open(at.root, {
    createMain: fakePi(at.root).createMain, intervalMs: 60000,
    runHarness: async request => {
      if (!request.warm) requests.push(request);
      return { status: 'completed', text: 'Carried on.', cost: null, sessionId: request.resume ?? null };
    },
  });
  t.after(() => app.close());
  const h = app.hobkins;
  h.claudeProjectsDir = at.claudeProjectsDir;
  const lifetime = new AbortController();
  const bridge = h.conference.bind('conference-room', lifetime.signal);
  const keep = (name, over = {}) => {
    const row = agent(at.cwd, name, over);
    h.recordSwarmAgent({ parentId: LEAD, ...row });
    return row.key;
  };
  const keepPi = (name, over) => keep(name, { piSessionFile: piFile(at, name), ...over });
  return { ...at, app, h, bridge, lifetime, requests, keep, keepPi };
}

test('a project is encoded as Claude Code names its folder', () => {
  assert.equal(encodeClaudeProjectDir('/Users/leo/Poetry/hobkin-app'), '-Users-leo-Poetry-hobkin-app');
  assert.equal(encodeClaudeProjectDir('/Users/leo/.hobkin/a_b.c'), '-Users-leo--hobkin-a-b-c');
});

test('a Pi session is kept whole after teams deletes its own, with what Pi wrote after the first look', () => {
  const at = folders();
  const source = piFile(at, 'lights');
  recordSwarmAgent(at.root, 'main', agent(at.cwd, 'lights', { status: 'running', piSessionFile: source, completedAt: undefined }), at);
  assert.deepEqual([only(at).restorable, only(at).unrestorableReason], [false, 'Agent is still running.']);

  appendFileSync(source, jsonl([{ type: 'message', id: '5', message: { role: 'assistant', content: 'The last word' } }]));
  const whole = readFileSync(source, 'utf8');
  rmSync(join(at.teamsDir, 'session-abc'), { recursive: true });
  const row = recordSwarmAgent(at.root, 'main', agent(at.cwd, 'lights'), at);

  assert.equal(readFileSync(row.piSessionFile, 'utf8'), whole);
  assert.equal(mode(row.piSessionFile), 0o600);
  assert.equal(mode(join(at.root, 'runtime', 'swarm-history', 'main.json')), 0o600);
  assert.deepEqual(only(at), {
    key: 'session-abc/lights/run-lights', parentId: 'main', name: 'lights', role: 'write', cwd: at.cwd, engine: 'pi',
    model: 'openai-codex/gpt-6.3-astra', effort: 'high', status: 'completed', task: 'Task of lights', summary: 'lights is done',
    completedAt: 2000, restorable: true, sessionKind: 'pi',
  });
});

test('a Pi session outside teams folder is copied once the agent ended, so later writes to it change nothing kept', () => {
  const at = folders();
  const source = join(at.root, 'recovery.jsonl');
  writeFileSync(source, jsonl(piRows(at.cwd)));
  const whole = readFileSync(source, 'utf8');
  const row = recordSwarmAgent(at.root, 'main', agent(at.cwd, 'lights', { piSessionFile: source }), at);
  appendFileSync(source, 'someone else writes here\n');
  assert.equal(readFileSync(row.piSessionFile, 'utf8'), whole);
});

test('what teams no longer says is read from the Pi session, and a late read never takes an end back', () => {
  const at = folders();
  recordSwarmAgent(at.root, 'main', agent('', 'lights', { model: undefined, effort: undefined, changedPaths: ['a.ts'], piSessionFile: piFile(at, 'lights') }), at);
  recordSwarmAgent(at.root, 'main', agent(undefined, 'lights', { status: 'unknown', model: undefined, effort: undefined, engine: undefined }), at);
  const { cwd, model, effort, status, changedPaths, restorable } = only(at);
  assert.deepEqual({ cwd, model, effort, status, changedPaths, restorable },
    { cwd: at.cwd, model: 'openai-codex/gpt-6.3-astra', effort: 'high', status: 'completed', changedPaths: ['a.ts'], restorable: true });
});

test('nothing without its real, whole Pi session is restorable', () => {
  const at = folders();
  const reason = (over, change = () => {}) => {
    const row = recordSwarmAgent(at.root, 'main', agent(at.cwd, 'lights', over), at);
    change(row.piSessionFile);
    const result = verifyRestorable(row, at);
    rmSync(join(at.root, 'runtime'), { recursive: true, force: true });
    return result.restorable ? 'restorable' : result.unrestorableReason;
  };
  const file = (rows, name = randomUUID()) => piFile(at, 'lights', name, rows);
  const link = join(at.root, 'link.jsonl');
  symlinkSync(file(), link);
  const cleaned = 'Its Pi session was not saved before it was cleaned up.';

  assert.equal(reason({ piSessionFile: file() }), 'restorable');
  assert.equal(reason({}), cleaned);
  assert.equal(reason({ piSessionFile: join(at.root, 'gone.jsonl') }), cleaned);
  assert.equal(reason({ piSessionFile: link }), cleaned);
  assert.equal(reason({ piSessionFile: file() }, path => rmSync(path)), cleaned);
  assert.equal(reason({ piSessionFile: file([{ type: 'message' }]) }), 'Its Pi session file is not valid.');
  assert.equal(reason({ piSessionFile: file() }, path => writeFileSync(path, 'not json\n')), 'Its Pi session file is not valid.');
  assert.equal(reason({ piSessionFile: file() }, path => truncateSync(path, 0)), 'Its Pi session file is not valid.');
  assert.equal(reason({ piSessionFile: file() }, path => truncateSync(path, MOST_SESSION_BYTES + 1)), 'Its Pi session is too large to restore.');
  assert.equal(reason({ piSessionFile: file() }, path => { rmSync(path); symlinkSync(link, path); }), 'Its Pi session file is not valid.');
  assert.equal(reason({ piSessionFile: file(), cwd: join(at.root, 'gone') }), 'The folder it worked in no longer exists.');
  assert.equal(reason({ piSessionFile: file(), model: 'astra' }), 'The Pi model it ran on is not known.');
  assert.equal(reason({ piSessionFile: file(), status: 'unknown' }), 'How this agent ended is not known, so its session may be incomplete.');
  assert.equal(reason({ piSessionFile: file(), engine: 'antigravity' }), 'Antigravity sessions cannot be restored for a conference.');
  assert.equal(reason({ piSessionFile: file(), engine: 'unknown' }), "This agent's engine keeps no session that can be restored.");
});

test('an agent whose watcher is gone is not said to be running still', () => {
  const at = folders();
  recordSwarmAgent(at.root, 'main', agent(at.cwd, 'lights', { status: 'running', piSessionFile: piFile(at, 'lights') }), at);
  const file = join(at.root, 'runtime', 'swarm-history', 'main.json');
  const history = JSON.parse(readFileSync(file, 'utf8'));
  // No process has this id: macOS stops far below it.
  history.agents[0].watcher = 2 ** 30;
  writeFileSync(file, JSON.stringify(history));
  assert.deepEqual([only(at).status, only(at).restorable], ['unknown', false]);
});

test('a Claude Code session is restorable only by its own id, in its own project', () => {
  const at = folders();
  const { id, file } = claudeFile(at);
  const check = over => verifyRestorable(recordSwarmAgent(at.root, 'main', agent(at.cwd, 'art', { engine: 'claude', model: 'opus', ...over, key: randomUUID() }), at), at);
  const identified = 'Its Claude Code session could not be identified.', gone = 'Its Claude Code session is no longer on this Mac.';
  assert.deepEqual(check({ claudeSessionId: id }), { restorable: true });
  assert.equal(check({}).unrestorableReason, identified);
  assert.equal(check({ claudeSessionId: '../../etc/passwd' }).unrestorableReason, identified);
  assert.equal(check({ claudeSessionId: randomUUID() }).unrestorableReason, gone);
  assert.equal(check({ claudeSessionId: id, cwd: at.root }).unrestorableReason, gone);
  assert.equal(check({ claudeSessionId: claudeFile(at, { name: randomUUID() }).id }).unrestorableReason, gone);
  const linked = randomUUID();
  symlinkSync(file, join(at.claudeProjectsDir, encodeClaudeProjectDir(at.cwd), `${linked}.jsonl`));
  assert.equal(check({ claudeSessionId: linked }).unrestorableReason, gone);
  truncateSync(file, 0);
  assert.equal(check({ claudeSessionId: id }).unrestorableReason, gone);
});

test('a Claude Code session nobody named is found by its run id and time, and never when two fit', () => {
  const at = folders();
  const runId = randomUUID(), now = Date.now();
  const find = over => findClaudeSession({ cwd: at.cwd, runId, startedAt: now, endedAt: now, ...over }, at.claudeProjectsDir);
  assert.equal(find(), null);
  claudeFile(at, { words: 'Another agent, at the same time' });
  assert.equal(find(), null);
  const { id } = claudeFile(at, { words: `Run ID: ${runId}` });
  assert.equal(find(), id);
  assert.equal(find({ startedAt: now - 120_000, endedAt: now - 60_000 }), null);
  assert.equal(find({ startedAt: now + 60_000, endedAt: now + 120_000 }), null);
  assert.equal(find({ cwd: at.root }), null);

  const row = agent(at.cwd, 'art', { engine: 'claude', runId, startedAt: now, completedAt: now });
  assert.equal(recordSwarmAgent(at.root, 'main', { ...row, status: 'running' }, at).claudeSessionId, null);
  assert.equal(recordSwarmAgent(at.root, 'main', row, at).claudeSessionId, id);

  claudeFile(at, { words: `Run ID: ${runId}` });
  assert.equal(find(), null);
});

test('the newest 48 agents of each parent are kept, and a dropped one takes its session with it', () => {
  const at = folders();
  for (let n = 0; n <= MOST_SWARM_AGENTS; n++) {
    recordSwarmAgent(at.root, LEAD, agent(at.cwd, `agent-${n}`, n < 2 ? { piSessionFile: piFile(at, `agent-${n}`) } : {}), at);
  }
  recordSwarmAgent(at.root, 'main', agent(at.cwd, 'other'), at);
  const rows = listSwarmCandidates(at.root, LEAD, at);
  assert.equal(rows.length, MOST_SWARM_AGENTS);
  assert.deepEqual([rows[0].name, rows.at(-1).name], [`agent-${MOST_SWARM_AGENTS}`, 'agent-1']);
  assert.equal(readdirSync(join(at.root, 'runtime', 'swarm-sessions')).length, 1);
  assert.deepEqual(listSwarmCandidates(at.root, 'main', at).map(row => row.name), ['other']);
  for (const parent of ['../main', '#main', 'A1B2C3D4', '', undefined]) assert.throws(() => listSwarmCandidates(at.root, parent, at), /leading agent/);
});

test('resolving checks every key now, against the agent that spawned it', () => {
  const at = folders();
  const keep = (parent, name, over) => recordSwarmAgent(at.root, parent, agent(at.cwd, name, { piSessionFile: piFile(at, name), ...over }), at).key;
  const one = keep(LEAD, 'one'), two = keep(LEAD, 'two'), other = keep('main', 'other');
  assert.deepEqual(resolveRestorableSwarm(at.root, LEAD, [two, one], at).map(row => row.name), ['two', 'one']);
  assert.throws(() => resolveRestorableSwarm(at.root, LEAD, [one, one], at), /only once/);
  assert.throws(() => resolveRestorableSwarm(at.root, LEAD, [one, other], at), /not an agent this one spawned/);
  const running = keep(LEAD, 'busy', { status: 'running' });
  assert.throws(() => resolveRestorableSwarm(at.root, LEAD, [one, running], at), /busy: Agent is still running/);
});

test('a Claude model a hobkin cannot name is left to Claude Code, and its thinking level kept', () => {
  assert.deepEqual(restoredEngine({ engine: 'claude', model: 'claude-opus-5-6', effort: 'high' }), { kind: 'claude', model: 'opus', effort: 'high' });
  assert.deepEqual(restoredEngine({ engine: 'claude', model: 'profile:mine', effort: '' }), { kind: 'claude' });
});

/** pi-extended-teams' own files for one session, as `cli-teams-agents.test.mjs` writes them. */
function teams(at, { members = [], reports = [] }) {
  const dir = join(at.teamsDir, 'session-abc');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ name: 'session-abc', leadSessionId: 'abc', members }));
  writeFileSync(join(dir, 'lead-session.json'), JSON.stringify({ sessionId: 'abc' }));
  writeFileSync(join(dir, 'reports.json'), JSON.stringify(reports));
}

test('agents seen at work are kept for the agent that leads them, and are restorable once teams has cleaned up', async () => {
  const at = folders();
  const start = Date.now();
  let now = start;
  const told = [];
  const watch = new TeamsAgents({
    teamsDir: at.teamsDir, now: () => now, schedule: () => () => {},
    onSwarmAgent: row => { told.push(row); recordSwarmAgent(at.root, row.parentId, row, at); },
  });
  const runs = { lights: randomUUID(), art: randomUUID(), code: randomUUID(), routine: randomUUID() };
  const spawn = (run, names) => {
    const toolCallId = randomUUID();
    watch.observe(run, { type: 'tool_execution_start', toolCallId, toolName: 'spawn_swarm_agents', args: { agents: names.map(name => ({ name, prompt: `Task of ${name}` })) } });
    watch.observe(run, { type: 'tool_execution_end', toolCallId, toolName: 'spawn_swarm_agents', result: { details: { session: 'session-abc', spawned: names.map(name => ({ name, lifecycleRunId: runs[name] })) } } });
  };
  spawn(`hobkin:${LEAD}:3`, ['lights', 'art', 'code']);
  spawn('a-routine', ['routine']);
  const member = (name, extra) => ({ agentId: `${name}@abc`, name, agentType: 'teammate', role: 'write', joinedAt: start, cwd: at.cwd, lifecycleRunId: runs[name], isActive: true, ...extra });
  const harness = kind => ({ externalHarness: { kind, name: 'mine', args: ['--model', 'opus', '--effort', 'high'] } });
  teams(at, { members: [
    member('lights', { model: 'openai-codex/gpt-6.3-astra', thinking: 'high' }), member('art', harness('claude')), member('code', harness('codex')),
    member('routine', { model: 'openai-codex/gpt-6.3-astra' }),
  ] });
  piFile(at, 'lights', runs.lights);
  piFile(at, 'routine', runs.routine);
  const { id } = claudeFile(at, { words: `Run ID: ${runs.art}` });
  now += 2500;
  await watch.read();
  await watch.read();
  assert.deepEqual(told.map(row => [row.parentId, row.name, row.status]), [[LEAD, 'lights', 'running'], [LEAD, 'art', 'running'], [LEAD, 'code', 'running']]);

  // Each reports, and teams drops its members and its private sessions.
  rmSync(at.teamsDir, { recursive: true });
  teams(at, { reports: ['lights', 'art', 'code'].map(name => ({
    id: `report:${name}`, teamName: 'session-abc', agentName: name, role: 'write', status: 'completed', report: 'Body', summary: `${name} is done`,
    startedAt: start, createdAt: now, result: { runId: runs[name], changedPaths: [`${name}.ts`] },
  })) });
  await watch.read();
  await watch.read();
  assert.equal(told.length, 6);

  const rows = Object.fromEntries(listSwarmCandidates(at.root, LEAD, at).map(row => [row.name, row]));
  assert.deepEqual(rows.lights, {
    key: `session-abc/lights/${runs.lights}`, parentId: LEAD, name: 'lights', role: 'write', cwd: at.cwd, engine: 'pi', model: 'openai-codex/gpt-6.3-astra',
    effort: 'high', status: 'completed', task: 'Task of lights', summary: 'lights is done', changedPaths: ['lights.ts'], completedAt: now, restorable: true, sessionKind: 'pi',
  });
  assert.deepEqual([rows.art.engine, rows.art.model, rows.art.effort, rows.art.restorable, rows.art.sessionKind], ['claude', 'opus', 'high', true, 'claude']);
  assert.deepEqual([rows.code.engine, rows.code.restorable], ['unknown', false]);
  assert.ok(!JSON.stringify(rows).includes(id) && !JSON.stringify(rows).includes('.jsonl'));
  assert.equal(resolveRestorableSwarm(at.root, LEAD, [rows.art.key], at)[0].claudeSessionId, id);
});

test('restores real Pi and Claude Code sessions as waiting hobkins that go on from them', async t => {
  const { root, cwd, claudeProjectsDir, teamsDir, h, bridge, requests, keep, keepPi } = await setup(t);
  const claude = claudeFile({ claudeProjectsDir, cwd });
  const source = piFile({ teamsDir, cwd }, 'lights'), original = readFileSync(source, 'utf8');
  const keys = [keep('lights', { piSessionFile: source }), keep('art', { engine: 'claude', model: 'opus', effort: 'max', claudeSessionId: claude.id }), keepPi('code', { summary: '' })];
  rmSync(teamsDir, { recursive: true });
  assert.deepEqual((await bridge.listSwarm(LEAD)).map(row => row.restorable), [true, true, true]);

  const restored = await bridge.restoreSwarm(LEAD, keys, never());
  assert.deepEqual(restored.map(({ key, name }) => [key, name]), [[keys[0], 'lights'], [keys[1], 'art'], [keys[2], 'code']]);
  assert.ok(restored.every(({ id }) => /^[a-f0-9]{8}$/.test(id)));
  const [lights, art, code] = restored.map(({ id }) => h.records[id]);
  for (const row of [lights, art, code]) {
    assert.deepEqual([row.state, row.turns, row.run, row.titleBy, row.cwd, row.last.status, row.waiting.seen], ['waiting', 1, null, 'user', cwd, 'completed', false]);
  }
  assert.deepEqual([lights.last.said, code.last.said], ['lights is done', 'Restored from swarm work.']);
  assert.equal(lights.sessionFile, join(root, 'hobkins', `${lights.id}.jsonl`));
  assert.equal(readFileSync(lights.sessionFile, 'utf8'), original);
  assert.equal(mode(lights.sessionFile), 0o600);
  assert.equal(lights.engineSession, null);
  assert.deepEqual(lights.engine, { kind: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'high' });
  assert.equal(art.engineSession, claude.id);
  assert.deepEqual(art.engine, { kind: 'claude', model: 'opus', effort: 'max' });
  assert.equal(existsSync(art.sessionFile), false);
  assert.equal((await h.read(lights.id)).hobkin.title, 'lights');
  assert.ok(restored.every(({ id }) => bridge.list().some(row => row.id === id)));

  for (const row of [lights, art]) {
    const result = await bridge.send(row.id, { room: '015b332d-da08-4a72-87f6-3446cd4476ae', title: 'Lighting', label: 'Opening', prompt: 'State your position.', signal: never() });
    assert.equal(result.status, 'completed');
    assert.equal(h.records[row.id].turns, 2);
  }
  assert.deepEqual([requests[0].harness, requests[0].sessionFile, requests[0].cwd], ['pi', lights.sessionFile, cwd]);
  assert.deepEqual([requests[1].harness, requests[1].resume, requests[1].cwd], ['claude', claude.id, cwd]);

  // The session kept is untouched by what the restored one goes on to write, and one session is never open twice.
  appendFileSync(lights.sessionFile, '{}\n');
  assert.equal(readFileSync(resolveRestorableSwarm(root, LEAD, [keys[0]], { claudeProjectsDir })[0].piSessionFile, 'utf8'), original);
  await assert.rejects(bridge.restoreSwarm(LEAD, keys, never()), /lights is already restored as lights/);
  assert.equal(Object.keys(h.records).length, 3);
  for (const { id } of restored) await h.end(id);
  assert.equal((await bridge.restoreSwarm(LEAD, keys, never())).length, 3);
});

test('one agent that cannot be restored, or a wrong choice, creates no hobkin at all', async t => {
  const { h, root, bridge, lifetime, keep, keepPi, cwd, claudeProjectsDir } = await setup(t);
  const good = ['one', 'two', 'three'].map(name => keepPi(name));
  const refuse = async (keys, why, parent = LEAD, signal = never()) => {
    await assert.rejects(bridge.restoreSwarm(parent, keys, signal), why);
    assert.deepEqual(h.records, {});
    assert.equal(existsSync(join(root, 'hobkins')) && readdirSync(join(root, 'hobkins')).length > 0, false);
  };
  const two = good.slice(0, 2);
  await refuse(two, /Choose 3 to 10/);
  await refuse(Array.from({ length: 11 }, (_, n) => `k${n}`), /Choose 3 to 10/);
  await refuse([...two, two[0]], /only once/);
  await refuse(good, /not an agent this one spawned/, 'main');
  await refuse(good, /leading agent/, '../x');
  await refuse(good, /abort/i, LEAD, AbortSignal.abort());
  await refuse([...two, keep('agy', { engine: 'antigravity' })], /agy: Antigravity sessions cannot be restored/);
  await refuse([...two, keep('lost')], /lost: Its Pi session was not saved/);
  await refuse([...two, keepPi('busy', { status: 'running' })], /busy: Agent is still running/);
  await refuse([...two, keepPi('odd', { model: 'openai-codex/bad model' })], /odd: The Pi model/);
  const { id } = claudeFile({ claudeProjectsDir, cwd });
  const twins = ['twin-a', 'twin-b'].map(name => keep(name, { engine: 'claude', claudeSessionId: id }));
  await refuse([good[0], ...twins], /shares one session/);
  await h.change(rows => { for (let n = 0; n < 46; n++) rows[`${n}`] = { id: `${n}`, state: 'waiting', title: 'x' }; });
  await assert.rejects(bridge.restoreSwarm(LEAD, good, never()), /room for 2 more/);
  await h.change(rows => { for (const key of Object.keys(rows)) delete rows[key]; });
  lifetime.abort();
  await refuse(good, /abort/i);
  await assert.rejects(bridge.listSwarm(LEAD), /abort/i);
});

test('a restore that fails midway ends the hobkins it had already created', async t => {
  const { h, bridge, keepPi } = await setup(t);
  const keys = ['one', 'two', 'three'].map(name => keepPi(name));
  const restore = h.restoreFromSubagent.bind(h);
  let calls = 0;
  h.restoreFromSubagent = spec => ++calls === 3 ? Promise.reject(Error('The disk is full.')) : restore(spec);
  await assert.rejects(bridge.restoreSwarm(LEAD, keys, never()), /The disk is full/);
  assert.deepEqual(Object.values(h.records).map(row => row.state), ['ended', 'ended']);
  assert.deepEqual(bridge.list(), []);

  // A stop between two of them is the same.
  calls = 0;
  const stop = new AbortController();
  h.restoreFromSubagent = async spec => { const made = await restore(spec); if (++calls === 2) stop.abort(); return made; };
  await assert.rejects(bridge.restoreSwarm(LEAD, keys, stop.signal), /abort/i);
  assert.ok(Object.values(h.records).every(row => row.state === 'ended'));
});
