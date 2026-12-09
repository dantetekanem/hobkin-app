import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agentInventoryHttp } from '../../../host/src/agent-inventory-http.ts';
import { agentLaunchHttp } from '../../../host/src/agent-launch-http.ts';
import { agentLifecycleHttp } from '../../../host/src/agent-lifecycle-http.ts';
import { AgentLifecycle } from '../../../host/src/agent-lifecycle.ts';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const token = 'fixture-private-host-address';
const durable = 'durable:a1b2c3d4';
const job = 'job:a1b2c3d4';

async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-cli-manage-')));
  const folder = join(root, 'project');
  mkdirSync(folder); mkdirSync(join(root, 'client'));
  let approved = false, staleOnConfirm = false, changed = 0, prompted = 0, requests = 0, generation = 'old';
  const snapshot = { connection: 'connected', busy: false,
    hobkins: [{ id: 'a1b2c3d4', title: 'Twin', state: 'waiting', cwd: folder, engine: { kind: 'pi', model: 'test/model', effort: 'high' } }],
    runs: [{ id: 'a1b2c3d4', title: 'Twin', state: 'running', kind: 'background', model: 'test/model', effort: 'medium' }] };
  const seat = () => ({ home: root, epoch: 'fixture', agents: [
    { id: durable, kind: 'durable', name: 'Twin', state: 'waiting', generation },
    { id: job, kind: 'job', name: 'Twin', state: 'running', generation, run: 'a1b2c3d4' },
    { id: 'durable:deadbeef', kind: 'durable', name: 'Past', state: 'ended', generation },
  ] });
  const inventory = agentInventoryHttp(token, () => root, () => snapshot);
  const lifecycle = agentLifecycleHttp(token, seat, new AgentLifecycle({ capture: seat,
    supports: intent => intent.action === 'rename' || intent.action === 'stop',
    confirm: async () => { prompted++; if (staleOnConfirm) generation = 'changed-during-consent'; return approved; },
    effect: async (intent, guard) => { guard(); changed++; generation = 'new'; return {}; } }));
  const launches = [];
  const launch = agentLaunchHttp(token, { capture: () => ({ home: root, dataRoot: root, epoch: 'fixture' }),
    pool: () => ({ machines: [{ name: 'remote', workerId: '11111111-1111-1111-1111-111111111111', pairedAt: '2026-01-01T00:00:00.000Z', pairingId: '1'.repeat(64), eligible: true, revoked: false, reachable: true, occupied: 0, slots: 1, free: 1, capabilities: ['workspace-chat-v1'] }], jobs: [] }), resolveEngine: engine => engine.kind === 'tier' ? { kind: 'pi', model: 'test/model', effort: 'medium' } : engine,
    confirm: async () => { prompted++; return approved; },
    start: async args => { launches.push(args); return { id: 'aabbccdd', run: args.text ? 'hobkin:aabbccdd:1' : null }; }, userHome: root });
  const server = createServer((req, res) => {
    requests++;
    if (!inventory(req, res) && !lifecycle(req, res) && !launch(req, res)) res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: server.address().port, token }));
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  function cli(args, input = '') {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [entry, 'agents', ...args, '--home', root], { env: { ...process.env, HOME: root }, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
      child.once('error', reject); child.once('close', code => resolve({ code, stdout, stderr }));
      child.stdin.end(input);
    });
  }
  return { cli, root, folder, launches, approve: () => { approved = true; }, stale: () => { staleOnConfirm = true; }, counts: () => ({ changed, prompted, requests }) };
}

function clean(result) {
  assert.ok(!`${result.stdout}${result.stderr}`.includes(token));
  return result;
}
const json = result => { clean(result); assert.equal(result.code, 0, result.stderr); return JSON.parse(result.stdout); };
test('agent CLI strict discovery and exact lifecycle consent: subprocess, native adapter, same-name identities', async t => {
  const h = await fixture(t);
  assert.equal(json(await h.cli(['show', durable, '--json'])).id, durable);
  assert.equal(json(await h.cli(['show', job, '--json'])).id, job);
  assert.equal(json(await h.cli(['show', 'durable:deadbeef', '--json'])).state, 'ended');
  const requests = h.counts().requests;
  for (const args of [['rename', 'Twin', 'New'], ['rename', durable, 'New', '--yes'], ['stop', job], ['end', durable, '--json', '--json'], ['invoke', durable]]) {
    const result = clean(await h.cli(args)); assert.equal(result.code, 1, `${args}`); assert.match(result.stderr, /Invalid agents command/);
  }
  assert.equal(h.counts().requests, requests);
  const change = ['rename', durable, 'New', '--json'];
  const preview = json(await h.cli([...change, '--preview']));
  assert.equal(preview.status, 'preview'); assert.equal(preview.agent.id, durable);
  assert.equal(h.counts().prompted, 0); assert.equal(h.counts().changed, 0);
  const refused = clean(await h.cli(change)); assert.equal(refused.code, 1, refused.stderr); assert.match(refused.stderr, /cancelled/);
  assert.equal(h.counts().changed, 0); assert.equal(h.counts().prompted, 1);
  h.approve();
  assert.equal(json(await h.cli(change)).status, 'applied');
  assert.equal(h.counts().changed, 1); assert.equal(h.counts().prompted, 2);
  const unavailable = clean(await h.cli(['reopen', durable]));
  assert.equal(unavailable.code, 1); assert.match(unavailable.stderr, /unavailable/); assert.equal(h.counts().changed, 1);
  h.stale();
  const stale = clean(await h.cli(['stop', job, 'for-now']));
  assert.equal(stale.code, 1); assert.match(stale.stderr, /stale/); assert.equal(h.counts().changed, 1);
});

test('ordinary create-and-wait vs create-and-send use native consent, never leak first-message text', async t => {
  const h = await fixture(t);
  const args = ['new', '--folder', h.folder, '--tier', 'fast', '--machine', 'local', '--subagents', 'local', '--grant', 'none', '--json'];
  assert.equal(json(await h.cli([...args, '--wait', '--preview'])).firstMessage, 'wait');
  assert.equal(h.launches.length, 0);
  const denied = clean(await h.cli([...args, '--wait'])); assert.equal(denied.code, 1); assert.match(denied.stderr, /refused/);
  h.approve();
  assert.deepEqual(json(await h.cli([...args, '--wait'])), { status: 'created', id: 'durable:aabbccdd', run: null });
  const privateMessage = 'Fixture first message: PRIVATE';
  const sent = await h.cli([...args, '--first-message-file', '-'], privateMessage);
  assert.ok(!`${sent.stdout}${sent.stderr}`.includes(privateMessage));
  assert.deepEqual(json(sent), { status: 'created', id: 'durable:aabbccdd', run: 'hobkin:aabbccdd:1' });
  assert.equal(h.launches[0].text, undefined); assert.equal(h.launches[1].text, privateMessage);
  const badGrant = clean(await h.cli(args.map(value => value === 'none' ? 'project' : value).concat('--wait')));
  assert.equal(badGrant.code, 1); assert.equal(h.launches.length, 2);
});

test('compute inventory is bounded and remote empty-workspace preview does not imply permission to start', async t => {
  const h = await fixture(t);
  const inventory = json(await h.cli(['compute', '--json']));
  assert.equal(inventory.local, true); assert.equal(inventory.machines[0].name, 'remote');
  assert.equal(inventory.machines[0].exactPairing, true);
  assert.equal(inventory.machines[0].pairingId, undefined);
  const args = ['new', '--folder', '~', '--tier', 'fast', '--machine', 'remote', '--subagents', 'local', '--grant', 'none', '--workspace', 'fixture', '--source', 'empty', '--testing', 'no', '--wait', '--json'];
  const plan = json(await h.cli([...args, '--preview']));
  assert.equal(plan.machine, 'remote'); assert.equal(plan.grant, 'none'); assert.equal(plan.executionAvailable, false);
  assert.deepEqual(plan.transfers, ['Chat messages and conversation context']);
  const unavailable = clean(await h.cli(args)); assert.equal(unavailable.code, 1); assert.match(unavailable.stderr, /unavailable/);
  assert.equal(h.counts().prompted, 0); assert.equal(h.launches.length, 0);
});
