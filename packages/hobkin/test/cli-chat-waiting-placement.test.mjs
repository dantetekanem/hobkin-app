import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { chatGrant, workspaceGrantOf, chatJob } from '../src/cli/pool/chat.mjs';
import { coordinatorIdentity, poolMachines } from '../src/cli/pool/machines.mjs';
import { poolFolder, writePrivate } from '../src/cli/pool/jobs.mjs';
import { CHAT, WORKSPACE_CHAT } from '../src/cli/pool/protocol.mjs';

const stale = e => e.code === 'CHAT_STALE';
const quiet = () => {};
function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'waiting-placement-'))), root = join(base, 'data'), home = join(base, 'home'), cwd = join(base, 'checkout');
  for (const dir of [root, home, cwd]) mkdirSync(dir);
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); const tree = git('mktree'); const revision = git('commit-tree', tree, '-m', 'first'); git('update-ref', 'HEAD', revision);
  const advance = () => git('update-ref', 'HEAD', git('commit-tree', tree, '-p', revision, '-m', 'next'));
  const id = 'abc12345', engine = { kind: 'pi', model: 'fixture/model', effort: 'low' }, sessionFile = join(root, 'session.jsonl');
  writeFileSync(sessionFile, 'fixture');
  const record = { id, createdAt: 'time', titleBy: 'user', title: 'fixture', cwd, engine, sessionFile, state: 'waiting', run: null, turns: 1, last: { status: 'completed' } };
  const state = { hobkins: { [id]: record }, runs: {} }, calls = [];
  let before = quiet;
  const runtime = { state: async () => structuredClone(state), change: async update => { before(); return update(state); } };
  const durable = new Hobkins({ root, home, runtime, runner: {}, config: () => ({ main: engine }) });
  const capture = () => { durable.records = structuredClone(state.hobkins); return durable.bindChat(id); };
  durable.startTurn = (...args) => calls.push(args);
  return { base, root, home, cwd, id, engine, revision, advance, record, state, calls, capture, before: fn => { before = fn; }, close: () => rmSync(base, { recursive: true, force: true }) };
}

for (const harness of ['claude', 'antigravity']) test(`waiting ${harness}: exact session, approval guard and checkout, never reroute`, async () => {
  const f = fixture();
  try {
    Object.assign(f.record, { engine: { kind: harness }, engineSession: 'session-one' });
    const held = f.capture(); assert.equal(JSON.parse(held.description).engine, harness);
    f.before(() => { f.record.engineSession = 'session-two'; });
    await assert.rejects(held('Human text', randomUUID(), quiet), stale); assert.equal(f.calls.length, 0);
    f.before(quiet);
    const live = f.capture(), messageId = randomUUID();
    assert.deepEqual(await live('Human text', messageId, quiet), { run: 'hobkin:abc12345:2' });
    const [record, text, , , , beforeModel, noteId] = f.calls[0];
    assert.equal(text, 'Human text'); assert.equal(noteId, messageId);
    beforeModel(record, { harness, model: f.engine.model, effort: f.engine.effort });
    f.advance(); assert.throws(() => beforeModel(record, { harness, model:f.engine.model, effort:f.engine.effort }), stale);
  } finally { f.close(); }
});

test('waiting project handoff pins current checkout and session rather than restarting old approval', async () => {
  const f = fixture();
  try {
    Object.assign(f.record, { handoff: { intent: 'approved', revision: f.revision, run: 'hobkin:abc12345:1' }, projectSessionTurn: 1 });
    const held = f.capture(); assert.equal(JSON.parse(held.description).revision, f.revision);
    f.advance(); await assert.rejects(held('Words', randomUUID(), quiet), stale); assert.equal(f.calls.length, 0);
    const live = f.capture(); const noteId = randomUUID(); await live('Words', noteId, quiet);
    assert.equal(f.calls[0][0].projectSessionTurn, 1); assert.equal(f.calls[0][6], noteId);
  } finally { f.close(); }
});

for (const workspace of [undefined, { name: 'ExactWorkspace', source: 'project', testing: false }, { name: 'EmptyWorkspace', source: 'empty', testing: false }]) test(`waiting sealed worker ${workspace?.name ?? 'ordinary'}: exact pairing and durable admission, not completion`, async () => {
  const f = fixture();
  try {
    const target = { name: 'fixture', workerId: randomUUID(), pairedAt: new Date().toISOString() };
    const machine = { ...target, token: 'ab'.repeat(32), slots: 1, link: { kind: 'local', home: join(f.base, 'not-a-worker') } };
    const pair = fields => writePrivate(join(poolFolder(f.root), 'machines.json'), JSON.stringify({ fixture: { ...machine, ...fields } }));
    coordinatorIdentity(f.root); pair({});
    writePrivate(join(poolFolder(f.root), 'contact.json'), JSON.stringify({ fixture: { reachable: true, facts: { capabilities: [CHAT, WORKSPACE_CHAT] } } }));
    target.pairingId = poolMachines(f.root).fixture.pairingId;
    const cwd = workspace?.source === 'empty' ? f.home : f.cwd;
    const compute = chatGrant(f.root, { cwd, machine: target, ...(workspace ? { workspace } : {}) }, { harness: 'pi', model: f.engine.model, effort: f.engine.effort }, f.home, true);
    Object.assign(f.record, { turns: 0, cwd, compute, workspaceGrant: workspaceGrantOf(f.root, cwd, compute) });
    const held = f.capture(); assert.equal(JSON.parse(held.description).workerId, target.workerId);
    assert.equal(JSON.parse(held.description).workspace, workspace?.name ?? null);
    f.before(() => pair({ revokedAt: 'now' }));
    await assert.rejects(held('Words', randomUUID(), quiet), stale); assert.deepEqual(f.state.runs, {});
    f.before(quiet); pair({});
    const live = f.capture(), noteId = randomUUID(), receipt = await live('Words', noteId, quiet);
    const run = f.state.runs[receipt.run]; assert.equal(run.hobkin.noteId, noteId); assert.equal(run.status, 'running'); assert.equal(f.calls.length, 0);
    pair({ revokedAt: 'now' }); assert.throws(() => chatJob(f.root, f.record, run), /pairing|revoked/);
  } finally { f.close(); }
});
