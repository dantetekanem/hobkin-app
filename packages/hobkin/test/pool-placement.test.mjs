import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatTurnJobId, emptyScope, place } from '../src/cli/pool/placement.mjs';
import { pairingGeneration } from '../src/cli/pool/profile-wire.mjs';
import { newId, tokenHash } from '../src/cli/pool/protocol.mjs';

const PROJECT = '/work/app';
const T0 = Date.UTC(2026, 11, 2, 13, 5);

const machine = (name, fields = {}) => ({
  name, workerId: `worker-${name}`, slots: 1, tools: ['git'], projects: [PROJECT], revokedAt: null,
  contact: { reachable: true, since: T0, checkedAt: T0, seenAt: T0, error: null, message: null },
  ...fields,
});
const machinesOf = list => Object.fromEntries(list.map(each => [each.name, each]));
const job = (id, fields = {}) => ({ id, state: 'queued', project: PROJECT, pin: null, tools: [], machine: null, ...fields });
const offline = (message = 'ssh: connect to host vm1 port 22: Connection refused') => (
  { reachable: false, since: T0, checkedAt: T0, seenAt: null, error: 'unreachable', message });

test('ten machines with one slot each take ten jobs, one each, and an eleventh waits for the slot that frees', () => {
  const machines = machinesOf(Array.from({ length: 10 }, (_, index) => machine(`m${index}`)));
  const jobs = Array.from({ length: 11 }, (_, index) => job(`job-${index}`));

  for (const each of jobs.slice(0, 10)) {
    const placement = place(each, machines, jobs);
    assert.equal(placement.kind, 'send');
    Object.assign(each, { state: 'sending', machine: placement.machine });
  }
  assert.equal(new Set(jobs.slice(0, 10).map(each => each.machine)).size, 10, 'ten distinct machines');

  const eleventh = jobs[10];
  const waiting = place(eleventh, machines, jobs);
  assert.equal(waiting.kind, 'wait');
  assert.match(waiting.reason, /m0 has every slot busy \(1\/1\)/);

  jobs[3].state = 'finished';
  assert.deepEqual(place(eleventh, machines, jobs), { kind: 'send', machine: jobs[3].machine }, 'only the freed slot');
});

test('a job pinned to an offline machine waits for it and never goes anywhere else', () => {
  const machines = machinesOf([machine('vm1', { contact: offline() }), machine('vm2')]);

  const waiting = place(job('job-a', { pin: 'vm1' }), machines, []);
  assert.equal(waiting.kind, 'wait');
  assert.match(waiting.reason, /^Waiting for vm1: offline since 2026-12-02 13:05 UTC \(ssh: connect to host vm1 port 22: Connection refused\)\.$/);

  machines.vm1.contact = machine('vm1').contact;
  assert.deepEqual(place(job('job-a', { pin: 'vm1' }), machines, []), { kind: 'send', machine: 'vm1' });
});

test('a pinned job waits while its machine is busy or lacks a tool, and says which', () => {
  const machines = machinesOf([machine('vm1', { tools: ['git', 'node'] })]);
  const busy = [job('job-held', { state: 'running', machine: 'vm1' })];

  assert.deepEqual(place(job('job-a', { pin: 'vm1' }), machines, busy),
    { kind: 'wait', reason: 'Waiting for vm1: every slot is busy (1/1).' });
  assert.deepEqual(place(job('job-a', { pin: 'vm1', tools: ['cargo', 'git'] }), machines, []),
    { kind: 'wait', reason: 'Waiting for vm1: it lacks cargo (it has git, node).' });
});

test('an unpinned job that needs a tool no machine has says what is missing and what each machine has', () => {
  const machines = machinesOf([machine('a', { tools: ['git', 'node'] }), machine('b', { tools: [] }), machine('c', { tools: ['cargo', 'git'], projects: [] })]);

  const waiting = place(job('job-a', { tools: ['cargo', 'git'] }), machines, []);

  assert.equal(waiting.kind, 'wait');
  assert.equal(waiting.reason, 'Waiting: no machine allowed to work on /work/app has cargo, git. a lacks cargo (it has git, node); b lacks cargo, git (it has no tools).');
});

test('an unpinned job waits, naming each machine, when every one that could take it is offline or busy', () => {
  const machines = machinesOf([machine('a', { contact: offline('No reply within 120 seconds.') }), machine('b')]);
  const jobs = [job('job-held', { state: 'accepted', machine: 'b' })];

  assert.deepEqual(place(job('job-a'), machines, jobs), {
    kind: 'wait',
    reason: 'Waiting for a free machine: a is offline since 2026-12-02 13:05 UTC (No reply within 120 seconds.); b has every slot busy (1/1).',
  });
});

test('the machine with the fewest occupied slots takes the job, ties going by name', () => {
  const machines = machinesOf([machine('c', { slots: 2 }), machine('b', { slots: 2 }), machine('a', { slots: 2 })]);

  assert.deepEqual(place(job('job-x'), machines, [job('job-1', { state: 'running', machine: 'a' })]), { kind: 'send', machine: 'b' });
  assert.deepEqual(place(job('job-x'), machines, []), { kind: 'send', machine: 'a' });
});

test('a job whose machine fell silent still holds its slot, and an ended one does not', () => {
  const machines = machinesOf([machine('vm1')]);
  const lost = job('job-lost', { state: 'sending', machine: 'vm1', contact: { lost: true, since: T0, error: 'unreachable' } });

  assert.equal(place(job('job-a', { pin: 'vm1' }), machines, [lost]).kind, 'wait');
  assert.equal(place(job('job-a'), machines, [lost]).kind, 'wait');
  assert.equal(place(job('job-a'), machines, [{ ...lost, state: 'interrupted' }]).kind, 'send');
});

test('only a pinned, source-free window chat fits a worker with no project grants', () => {
  const thread = newId();
  const worker = machine('lab', { workerId: newId(), pairedAt: new Date(T0).toISOString(), token: 'ab'.repeat(32), projects: [] });
  const profile = { kind: 'workspace-chat-v1', source: 'empty', workspaceName: 'sandbox', relativeCwd: '.', turn: 1, thread };
  worker.contact.facts = { capabilities: [profile.kind] };
  const pinned = job(chatTurnJobId(thread, 1), { project: emptyScope(thread), pin: worker.name, profile, top: null, cwd: null, revision: null,
    expectedPairedAt: worker.pairedAt, expectedWorkerId: worker.workerId, pairingId: pairingGeneration(tokenHash(worker.token)),
    caller: { kind: 'chat', run: 'hobkin:a1b2c3d4:1' } });
  const decision = change => place({ ...pinned, ...change }, { lab: worker }, []).kind;
  assert.equal(decision({}), 'send');
  for (const change of [{ pin: null }, { profile: undefined }, { caller: { kind: 'cli' } }, { project: PROJECT }, { revision: 'a'.repeat(40) },
    { top: PROJECT }, { cwd: PROJECT }, { expectedWorkerId: newId() }, { pairingId: '0'.repeat(64) }, { id: 'job-000000000000' },
    { profile: { ...profile, kind: 'owned-subagent-v1' } }, { profile: { ...profile, source: 'project' } }]) assert.equal(decision(change), 'refuse');
  worker.contact.facts.capabilities = ['durable-chat-v1'];
  assert.equal(decision({}), 'refuse');
});

test('a job is refused when its machine is unknown, revoked or not allowed its project, and when no machine may take its project', () => {
  const machines = machinesOf([machine('vm1'), machine('old', { revokedAt: T0 }), machine('other', { projects: ['/work/else'] })]);

  assert.deepEqual(place(job('job-a', { pin: 'ghost' }), machines, []), { kind: 'refuse', reason: 'No machine named ghost is paired with this hobkin.' });
  assert.deepEqual(place(job('job-a', { pin: 'old' }), machines, []), { kind: 'refuse', reason: 'old was revoked on 2026-12-02 13:05 UTC and takes no new jobs.' });
  assert.deepEqual(place(job('job-a', { pin: 'other' }), machines, []),
    { kind: 'refuse', reason: 'other is not allowed to work on /work/app. Allow it with hobkin pool allow other /work/app.' });
  assert.deepEqual(place(job('job-a', { project: '/work/private' }), machines, []),
    { kind: 'refuse', reason: 'No paired machine is allowed to work on /work/private. Allow one with hobkin pool allow <machine> /work/private.' });
  assert.deepEqual(place(job('job-a'), machinesOf([machine('old', { revokedAt: T0 })]), []),
    { kind: 'refuse', reason: 'No paired machine is allowed to work on /work/app. Allow one with hobkin pool allow <machine> /work/app.' });
  assert.equal(place(job('job-a'), {}, []).kind, 'refuse', 'nothing paired');
});
