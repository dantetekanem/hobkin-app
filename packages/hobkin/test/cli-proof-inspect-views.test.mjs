import test from 'node:test';
import assert from 'node:assert/strict';
import { projectProofRecord } from '../src/cli/proof/inspect-views.mjs';
import { foldEvents } from '../src/cli/proof/record.mjs';
import { parseDot, parseState } from '../src/cli/proof/values.mjs';
import { readSpec } from '../src/cli/proof/spec.mjs';
import { proofFrom } from '../src/cli/proof/tlaps.mjs';

const id = '20261120-103000-example-ab12';
const saved = result => ({ id, status: 'saved', result });
const event = (type, fields) => ({ type, at: '2026-11-20T10:30:00.000Z', ...fields });
const secret = 'never expose this host value';

function example() {
  const source = '---- MODULE Demo ----\nVARIABLE x\nInit == x = 0\n\nTHEOREM T == x = 0\nOBVIOUS\n====';
  return saved(foldEvents(id, [
    event('start', { spec: '/private/repository/Demo.tla', root: secret, project: 'project', item: '43' }),
    event('definitions', { definitions: readSpec(source).definitions }),
    event('progress', { generated: 2, distinct: 1, queue: 0, depth: 1, env: secret }),
    event('trace', { states: [{ n: 1, action: 'Init', vars: parseState('/\\ x = [count |-> 0, names |-> <<a,b>>]'), code: secret }] }),
    event('graph', { graph: parseDot('1 [label="x = 0",style = filled];\n1 -> 1 [label="Stay"];', 1) }),
    event('proof', proofFrom([{ type: 'obligation', id: '1', loc: '5:1:5:5', status: 'failed', prover: 'zenon', obl: 'ASSUME x = 1 PROVE x = 0' }], { source, exitCode: 1, strict: true })),
    event('log', { tone: 'bad', text: secret }),
    event('end', { outcome: 'broken', message: secret, files: { graph: secret }, counts: false }),
  ]));
}

test('views project the actual record vocabulary without raw metadata or code paths', () => {
  const record = example();
  const summary = projectProofRecord(record);
  assert.deepEqual(summary, {
    id, status: 'saved', project: 'project', item: '43', spec: 'Demo.tla', outcome: 'broken', counts: false,
    stats: { generated: 2, distinct: 1, queue: 0, depth: 1 }, traceLength: 1, graphNodes: 1, graphEdges: 1,
    graphTotal: 1, definitionCount: 3, obligationCount: 1, truncated: false,
  });
  const trace = projectProofRecord(record, 'trace');
  assert.deepEqual(trace.trace, [{ n: 1, action: 'Init', vars: [{ name: 'x', value: {
    kind: 'record', pairs: [{ key: 'count', value: { kind: 'number', text: '0' } }, { key: 'names', value: { kind: 'sequence', items: [{ kind: 'model', text: 'a' }, { kind: 'model', text: 'b' }] } }],
  } }] }]);
  const graph = projectProofRecord(record, 'graph');
  assert.deepEqual(graph.graph, {
    nodes: [{ id: '1', initial: true, vars: [{ name: 'x', value: { kind: 'number', text: '0' } }] }],
    edges: [{ from: '1', to: '1', action: 'Stay' }], total: 1,
  });
  const math = projectProofRecord(record, 'math');
  assert.deepEqual(math.math.definitions.map(definition => definition.name), ['Demo', 'Init', 'T']);
  assert.deepEqual(math.math.proof, { strict: true, proved: false, exitCode: 1, obligations: [{
    id: 'T', label: 'x = 0', status: 'failed', backend: 'zenon', depth: 0, seconds: null, goal: 'x = 0', known: ['x = 1'],
  }] });
  for (const projection of [summary, trace, graph, math]) {
    assert.ok(!JSON.stringify(projection).includes(secret));
    assert.ok(!JSON.stringify(projection).includes('/private/repository'));
  }
  assert.equal(record.result.trace[0].code, secret, 'projection does not mutate the saved data');
});

test('missing and unfinished data do not become saved outcomes or fabricated zeroes', () => {
  for (const status of ['unfinished', 'unavailable']) {
    const record = { id, status, result: example().result };
    assert.equal(projectProofRecord(record).outcome, null);
    assert.equal(projectProofRecord(record).stats, null);
    for (const view of ['trace', 'graph', 'math']) assert.equal(projectProofRecord(record, view)[view], null);
  }
  const unknown = saved({});
  assert.equal(projectProofRecord(unknown).traceLength, null);
  assert.equal(projectProofRecord(unknown).graphNodes, null);
  assert.equal(projectProofRecord(unknown).definitionCount, null);
  const empty = saved({ trace: [], graph: { nodes: [], edges: [], total: 0 }, definitions: [], stats: { distinct: 0 } });
  assert.equal(projectProofRecord(empty).traceLength, 0);
  assert.deepEqual(projectProofRecord(empty).stats, { generated: null, distinct: 0, queue: null, depth: null });
  assert.deepEqual(projectProofRecord(empty, 'trace').trace, []);
  assert.deepEqual(projectProofRecord(empty, 'graph').graph, { nodes: [], edges: [], total: 0 });
  assert.deepEqual(projectProofRecord(empty, 'math').math, { definitions: [], proof: null });
  assert.throws(() => projectProofRecord(empty, 'log'), /Unknown proof view/);
});

test('nested values, text, and collections are bounded and cannot inject terminal controls', () => {
  const nasty = '\u001b[31m\u009b\u202e\n';
  const nested = Array.from({ length: 100 }).reduce(value => ({ kind: 'set', items: [value], secret }), { kind: 'model', text: secret });
  const record = saved({ project: nasty, trace: Array.from({ length: 1000 }, () => ({
    n: 1, action: nasty + 'x'.repeat(10000), vars: [{ name: 'x', value: nested, path: secret }], raw: secret,
  })) });
  const trace = projectProofRecord(record, 'trace');
  assert.equal(trace.traceLength, 1000);
  assert.equal(trace.truncated, true);
  assert.ok(trace.trace.length > 0 && trace.trace.length < 1000);
  assert.ok(trace.trace[0].action.length <= 512);
  assert.ok(!/[\p{Cc}\p{Cf}]/u.test(trace.trace[0].action));
  assert.ok(!/[\p{Cc}\p{Cf}]/u.test(trace.project));
  assert.ok(!JSON.stringify(trace).includes(secret));
  assert.ok(JSON.stringify(trace).length < 100000);
});
