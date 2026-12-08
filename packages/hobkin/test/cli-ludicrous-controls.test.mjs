import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const MAIN = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const revision = 'a'.repeat(40);
const token = 'fixture-only-secret';
const ticket = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const plan = { areas: [{ id: 'core', name: 'Core', depends: [], summary: null }], questions: [
  { id: 'q1', question: 'Select', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], pick: 'a', why: null },
  { id: 'q2', question: 'Select again', options: [{ id: 'c', label: 'C' }], pick: 'c', why: null },
] };
const machine = { name: 'worker-one', workerId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', pairedAt: '2026-01-01T00:00:00.000Z', pairingId: 'c'.repeat(64) };
const advice = { picked: 30, tiers: [30, 50, 100].map(agents => ({ agents, needsMb: agents * 512, fits: agents === 30, line: 'Fixture tier', risk: agents === 30 ? null : 'Fixture risk' })) };
const activity = { running: 0, spawned: 8, tokens: 12, buildingMs: 40, areas: [{ id: 'core', name: 'Core', depends: [], open: false, done: true, steps: { done: 3, total: 3 }, agents: 0, leader: false }], history: [{ at: '2026-01-01T00:00:00.000Z', running: 5, spawned: 8 }] };
async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-ludicrous-public-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, 'client'));
  const requests = [];
  let phase = null, currentTicket = null, responseMode = null, selectedMachine = null, heldMachine = null;
  const counts = { plan: 0, go: 0, stop: 0, resume: 0 };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const route = req.url.split('/').slice(2).join('/');
    requests.push({ route, body, auth: req.headers.authorization, home: req.headers['x-hobkin-home'] });
    const send = (payload, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', connection: 'close' }); res.end(JSON.stringify(payload)); };
    const sendError = code => send({ ok: false, code }, 409);
    if (route === 'follow') return send({ ok: true, home: root, run: 'r1', project: 'harbor', phase, round: null, tier: 50, planned: phase !== 'planning', pr: phase === 'done' ? { url: 'https://github.com/example/harbor/pull/1', draft: true } : null, packetWorkers: { queued: 0, running: 0, unknown: 0 }, activity: responseMode === 'bad-activity' ? { ...activity, extra: token } : activity });
    const action = route === 'preflight' || route === 'plan/start' ? 'plan' : route === 'answers' ? 'go' : route;
    if (!body.ticket) {
      currentTicket = ticket;
      const selected = body.answers ?? {};
      const hasPlan = ['go', 'resume'].includes(action);
      const defaults = hasPlan ? Object.fromEntries(plan.questions.filter(q => !Object.hasOwn(selected, q.id)).map(q => [q.id, q.pick])) : {};
      selectedMachine = ['resume', 'stop'].includes(action) ? heldMachine : body.machine === machine.name ? machine : null;
      const preview = { ok: true, home: root, ticket, action, project: 'harbor', run: phase === null ? null : 'r1', tier: 50, revision, phase, machine: selectedMachine, plan: hasPlan ? plan : null, selected, defaults, ...(action === 'plan' ? { advice } : {}) };
      return send(responseMode === 'wrong-machine' ? { ...preview, machine: null } : responseMode === 'wrong-default' ? { ...preview, defaults: { q2: 'unchecked' } } : preview);
    }
    if (currentTicket !== body.ticket) return sendError('stale');
    currentTicket = null;
    if (responseMode === 'declined') return sendError('cancelled');
    if (responseMode === 'stale') return sendError('stale');
    if (responseMode === 'lost') { req.socket.destroy(); return; }
    counts[action]++;
    if (action === 'go') heldMachine = selectedMachine;
    phase = { plan: 'planning', go: 'building', stop: 'compiling', resume: 'building' }[action];
    return send({ ok: true, home: root, action, project: 'harbor', run: 'r1', phase });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: server.address().port, token }));
  const cli = (args, input = '') => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN, 'ludicrous', ...args, '--home', root], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject); child.on('close', code => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
  return { root, cli, requests, counts, setPhase: value => { phase = value; }, mode: value => { responseMode = value; } };
}
const select = ['harbor', '--tier', '50', '--idea-file', '-', '--machine', 'worker-one'];
const expectJson = ({ code, stdout, stderr }) => { assert.equal(code, 0, stderr); assert.ok(!stdout.includes(ticket) && !stdout.includes(token)); return JSON.parse(stdout); };

test('real CLI previews, separately requests confirmation, stops/resumes and follows exact live result', async t => {
  const { cli, requests, counts, setPhase, mode } = await fixture(t);
  const help = await cli(['help']);
  assert.match(help.stdout, /independent native human confirmation/);
  assert.equal(requests.length, 0);
  const check = expectJson(await cli(['preflight', ...select, '--json'], 'Build a fixture\r\nNo effects.'));
  assert.equal(check.revision, revision); assert.deepEqual(check.machine, machine); assert.equal(check.approvalVerified, false); assert.deepEqual(check.advice, advice);
  assert.equal(requests.at(-1).body.idea, 'Build a fixture\nNo effects.');
  assert.equal(requests.at(-1).auth, `Bearer ${token}`);
  assert.equal(counts.plan, 0);
  const planning = expectJson(await cli(['plan', ...select, '--json'], 'Fixture idea'));
  assert.equal(planning.phase, 'planning'); assert.equal(planning.run, 'r1'); assert.equal(planning.approvalScope, 'plan'); assert.equal(counts.plan, 1);
  assert.deepEqual(requests.at(-1).body, { project: 'harbor', ticket });
  setPhase('plan-ready');
  const choices = expectJson(await cli(['answers', 'r1', '--answers-json', '-', '--json'], '{"q1":"b"}'));
  assert.deepEqual(choices.selected, { q1: 'b' }); assert.deepEqual(choices.defaults, { q2: 'c' }); assert.equal(counts.go, 0);
  mode('declined');
  const go = ['go', 'r1', '--answers-json', '-', '--machine', machine.name, '--json'];
  assert.match((await cli(go, '{"q1":"b"}')).stderr, /declined/); assert.equal(counts.go, 0);
  mode('stale');
  assert.match((await cli(go, '{"q1":"b"}')).stderr, /stale/); assert.equal(counts.go, 0);
  mode('wrong-machine');
  const before = requests.length;
  assert.match((await cli(go, '{"q1":"b"}')).stderr, /receipt/i); assert.equal(requests.length, before + 1);
  mode('wrong-default');
  assert.match((await cli(go, '{"q1":"b"}')).stderr, /receipt/i); assert.equal(counts.go, 0);
  mode(null);
  const accepted = expectJson(await cli(go, '{"q1":"b"}'));
  assert.equal(accepted.phase, 'building'); assert.equal(accepted.approvalVerified, true); assert.equal(accepted.approvalScope, 'go'); assert.deepEqual(accepted.machine, machine); assert.equal(counts.go, 1);
  const stopped = expectJson(await cli(['stop', 'r1', '--json']));
  assert.equal(stopped.phase, 'compiling'); assert.equal(counts.stop, 1); assert.deepEqual(stopped.machine, machine);
  setPhase('stopped');
  const resumed = expectJson(await cli(['resume', 'r1', '--json']));
  assert.equal(resumed.phase, 'building'); assert.deepEqual(resumed.machine, machine); assert.equal(counts.resume, 1);
  setPhase('done');
  const result = expectJson(await cli(['follow', 'r1', '--json']));
  assert.deepEqual(result.pr, { url: 'https://github.com/example/harbor/pull/1', draft: true });
  assert.equal(result.phase, 'done'); assert.deepEqual(result.activity, activity);
  mode('bad-activity');
  const denied = await cli(['follow', 'r1', '--json']);
  assert.notEqual(denied.code, 0); assert.ok(!denied.stderr.includes(token));
});

test('real CLI rejects self-approval and malformed input before host contact; never retries uncertain effect', async t => {
  const { cli, requests, setPhase, mode, root } = await fixture(t);
  for (const args of [['go','r1','--yes'], ['go','r1','--ticket',ticket], ['plan',...select,'--approved'], ['stop','r1','--json','--json'], ['follow','r2','--preview']]) {
    assert.notEqual((await cli(args)).code, 0, args.join(' '));
  }
  assert.notEqual((await cli(['go', 'r1', '--answers-json', '-'], '{"q1":true}')).code, 0);
  assert.notEqual((await cli(['go', 'r1', '--answers-json', '-'], '{"constructor":"a"}')).code, 0);
  assert.equal(requests.length, 0);
  setPhase('plan-ready'); mode('lost');
  assert.match((await cli(['go', 'r1'])).stderr, /indeterminate.*do not retry/i);
  assert.equal(requests.length, 2);
  rmSync(join(root, 'client', 'host.json'));
  assert.match((await cli(['follow', 'r1'])).stderr, /not-running/i);
  assert.equal(requests.length, 2);
});
