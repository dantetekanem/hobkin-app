import test from 'node:test';
import assert from 'node:assert/strict';
import { modelFacts } from '../src/cli/work/proofs.mjs';

const spec = '_specs/tla/Work.tla';
const cfg = spec.replace(/\.tla$/, '.cfg');
const head = 'a'.repeat(40);
const sha256 = 'b'.repeat(64);
const cfgHash = 'c'.repeat(64);
const run = { id: 'run', project: 'project', spec, cfg, head, checkedHead: head, specHash: sha256, cfgHash,
  outcome: 'holds', finished: '2026-01-01', tlcExitCode: 0,
  steps: ['parse', 'check', 'prove'].map(id => ({ id, state: 'done' })),
  stats: { distinct: 5, generated: 10, queue: 0 }, actions: [{ name: 'Act', count: 4 }],
  rules: [{ name: 'Safe', kind: 'invariant', status: 'holds' }],
  proof: { strict: true, proved: true, exitCode: 0, obligations: [{ status: 'proved' }] } };
const facts = (...runs) => modelFacts(runs, { slug: 'project', head, specs: [{ spec, sha256, cfgHash }] })[0];

test('formal evidence is additional to ordinary holds and requires every strict checker fact', () => {
  assert.equal(facts(run).formal, true);
  for (const replacement of [
    { checkedHead: undefined }, { checkedHead: 'd'.repeat(40) }, { cfgHash: 'different' }, { cfg: 'other.cfg' },
    { tlcExitCode: 1 }, { finished: undefined }, { steps: [{ id: 'parse', state: 'failed' }] },
    { stats: { distinct: 0 } }, { rules: [] }, { rules: [{ kind: 'deadlock', status: 'holds' }] },
    { actions: [{ name: 'Act', count: 0 }] }, { proof: undefined },
    { proof: { ...run.proof, strict: false } }, { proof: { ...run.proof, exitCode: 1 } },
    { proof: { ...run.proof, obligations: [] } }, { proof: { ...run.proof, obligations: [{ status: 'failed' }] } },
  ]) assert.notEqual(facts({ ...run, ...replacement }).formal, true, JSON.stringify(replacement));
  assert.equal(facts({ ...run, checkedHead: undefined }).state, 'holds');
  assert.notEqual(facts(run, { ...run, id: 'broken', outcome: 'broken' }).formal, true);
});
