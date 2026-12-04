// Spec 086 (work while the Mac sleeps): where a job goes once machines may hold a line. Placement stays a pure function.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { place } from '../src/cli/pool/placement.mjs';

const PROJECT = '/work/app';
const T0 = Date.UTC(2026, 11, 3, 9, 0);

/** A machine as placement reads it; `holds` is whether its worker said in its hello that it holds a line. */
const machine = (name, { holds = true, ...fields } = {}) => ({
  name, workerId: `worker-${name}`, slots: 1, tools: ['git'], projects: [PROJECT], revokedAt: null,
  contact: { reachable: true, since: T0, checkedAt: T0, message: null, facts: { tools: ['git'], capabilities: [], ...(holds ? { line: true } : {}) } },
  ...fields,
});
const machinesOf = list => Object.fromEntries(list.map(each => [each.name, each]));
const job = (id, fields = {}) => ({ id, state: 'queued', project: PROJECT, pin: null, tools: [], machine: null, ...fields });
const on = (name, count) => Array.from({ length: count }, (_, index) => job(`held-${name}-${index}`, { state: 'accepted', machine: name }));

test('a machine with a line takes jobs beyond its slots up to the limit, then the next one waits and says both are full', () => {
  const machines = machinesOf([machine('vm1', { line: 2 })]);

  assert.deepEqual(place(job('job-a', { pin: 'vm1' }), machines, on('vm1', 1)), { kind: 'send', machine: 'vm1' });
  assert.deepEqual(place(job('job-a'), machines, on('vm1', 2)), { kind: 'send', machine: 'vm1' });
  assert.deepEqual(place(job('job-a', { pin: 'vm1' }), machines, on('vm1', 3)),
    { kind: 'wait', reason: 'Waiting for vm1: every slot is busy (1/1) and its line is full (2/2).' });
  assert.deepEqual(place(job('job-a'), machines, on('vm1', 3)),
    { kind: 'wait', reason: 'Waiting for a free machine: vm1 has every slot busy (1/1) and its line is full (2/2).' });
});

test('a line counts for nothing until the worker says it holds one, and the job says the worker needs an update', () => {
  const old = machinesOf([machine('vm1', { line: 2, holds: false })]);
  assert.deepEqual(place(job('job-a', { pin: 'vm1' }), old, on('vm1', 1)), { kind: 'wait',
    reason: 'Waiting for vm1: every slot is busy (1/1); its worker cannot hold waiting jobs yet, so update hobkin on vm1 to use its line of 2.' });

  const unheard = machinesOf([{ ...machine('vm1', { line: 2 }), contact: undefined }]);
  assert.deepEqual(place(job('job-a', { pin: 'vm1' }), unheard, on('vm1', 1)), { kind: 'wait', reason: 'Waiting for vm1: every slot is busy (1/1).' });
  const none = machinesOf([machine('vm1')]);
  assert.deepEqual(place(job('job-a', { pin: 'vm1' }), none, on('vm1', 1)), { kind: 'wait', reason: 'Waiting for vm1: every slot is busy (1/1).' });
});

test('a free slot anywhere comes before a place in a line, and the shortest line before a longer one', () => {
  const machines = machinesOf([machine('a', { line: 3 }), machine('b', { slots: 2 }), machine('c', { slots: 4, line: 3 })]);

  assert.deepEqual(place(job('job-x'), machines, [...on('a', 1), ...on('b', 1), ...on('c', 4)]), { kind: 'send', machine: 'b' }, 'the free slot on b');
  assert.deepEqual(place(job('job-x'), machines, [...on('a', 2), ...on('b', 2), ...on('c', 4)]), { kind: 'send', machine: 'c' }, 'nobody waits on c yet');
  assert.deepEqual(place(job('job-x'), machines, [...on('a', 2), ...on('b', 2), ...on('c', 5)]), { kind: 'send', machine: 'a' }, 'a tie goes by name');
});

test('a worker chat, an owned subagent or a packet never takes a place in a line', () => {
  const machines = machinesOf([machine('vm1', { line: 2 })]);
  const protectedJob = job('job-p', { pin: 'vm1', profile: { kind: 'owned-subagent-v1' } });

  assert.deepEqual(place(protectedJob, machines, on('vm1', 1)), { kind: 'wait', reason: 'Waiting for vm1: every slot is busy (1/1).' });
  assert.equal(place(protectedJob, machines, []).kind, 'send');
});
