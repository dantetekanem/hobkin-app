import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, lstatSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRecord } from '../src/cli/proof/record.mjs';
import { readSpec } from '../src/cli/proof/spec.mjs';
import { parseDot, parseState } from '../src/cli/proof/values.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const fixture = name => readFileSync(new URL(`./fixtures/tlc/${name}`, import.meta.url), 'utf8');
const brokenId = '20261120-103000-workitem-ab12';
const heldId = '20261120-093000-workitem-bc23';
const pendingId = '20261120-113000-workitem-cd34';
const missingId = '20261120-123000-workitem-de45';
const logMarker = 'private-checker-diagnostic-4321';
const unrelatedMarker = 'private-other-record-6789';
const otherMathMarker = 'private-other-definition-2468';
const hash = text => createHash('sha256').update(text).digest('hex');

function save(home, root, { id, started, project, item, broken }) {
  const source = readFileSync(join(root, '_specs/tla/WorkItem.tla'), 'utf8');
  const cfg = readFileSync(join(root, '_specs/tla/WorkItem.cfg'), 'utf8');
  const { definitions } = readSpec(source);
  const record = openRecord(home, id, {
    spec: '_specs/tla/WorkItem.tla', cfg: '_specs/tla/WorkItem.cfg', project, item, root,
    head: (broken ? 'a' : 'b').repeat(40), tool: 'TLC 1.7.4', workers: 2, model: 'MaxPush = 2',
  }, { now: () => new Date(started) });
  record.emit({ type: 'step', step: 'parse', state: 'done', note: 'SANY · parsed' });
  record.emit({ type: 'step', step: 'check', state: broken ? 'failed' : 'done' });
  record.emit({ type: 'step', step: 'prove', state: 'skipped' });
  record.emit({ type: 'definitions', definitions });
  record.emit({ type: 'progress', generated: broken ? 11 : 14, distinct: 8, queue: broken ? 2 : 0, depth: 5 });
  record.emit({ type: 'rule', kind: 'invariant', name: 'MergedAtReviewedHead', status: broken ? 'broken' : 'holds' });
  for (const name of ['Finish', 'Review', 'Fix', 'YoloMerge']) record.emit({ type: 'action', name, count: 1, distinct: 1 });
  record.emit({ type: 'log', tone: 'running', text: broken ? logMarker : unrelatedMarker });
  if (broken) {
    const trace = [
      ['Init', 'queued', 0, 0], ['Finish', 'branch', 1, 0], ['Review', 'branch', 1, 1],
      ['Fix', 'branch', 2, 1], ['YoloMerge', 'merged', 2, 1],
    ].map(([action, state, head, reviewed], i) => ({
      n: i + 1, action, vars: parseState(`/\\ state = "${state}"\n/\\ head = ${head}\n/\\ reviewed = ${reviewed}`),
      code: definitions.find(definition => definition.name === action)?.code,
    }));
    record.emit({ type: 'trace', states: trace });
    record.emit({ type: 'graph', graph: parseDot(fixture('states.dot'), 8) });
  }
  record.emit({ type: 'end', outcome: broken ? 'broken' : 'holds', ...(broken ? { broken: 'MergedAtReviewedHead' } : {}) });
  record.finish({ specHash: hash(source), cfgHash: hash(cfg), counts: !broken, ...(broken ? {} : { graphNote: 'TLC did not write the state graph.' }) });
}

// Byte and metadata snapshot of the actual test homes, source checkout, and installed tool placeholder.
function snapshot(folder) {
  const result = [];
  function walk(path, label) {
    const stat = lstatSync(path);
    result.push([label, stat.mode, stat.mtimeMs, stat.isFile() ? hash(readFileSync(path)) : null]);
    if (stat.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name), `${label}/${name}`);
  }
  walk(folder, '.');
  return result;
}

test('the public proof CLI discovers and inspects the exact saved run without checking it again', t => {
  const temp = mkdtempSync(join(tmpdir(), 'hobkin-proof-inspect-journey-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const home = join(temp, 'home');
  const otherHome = join(temp, 'other-home');
  const root = join(temp, 'checkout');
  const heldRoot = join(temp, 'other-checkout');
  const alias = join(temp, 'canonical-home-alias');
  for (const folder of [home, otherHome, join(root, '_specs', 'tla'), join(heldRoot, '_specs', 'tla'), join(home, 'tools', 'tla')]) mkdirSync(folder, { recursive: true });
  symlinkSync(home, alias, 'dir');
  for (const name of ['WorkItem.tla', 'WorkItem.cfg']) writeFileSync(join(root, '_specs', 'tla', name), fixture(name));
  // The other project has a corrected merge guard and different saved math.
  writeFileSync(join(heldRoot, '_specs/tla/WorkItem.tla'), fixture('WorkItem.tla')
    .replace('reviewed > 0', 'reviewed = head').replace('YOLO mode merges a reviewed branch.', otherMathMarker));
  writeFileSync(join(heldRoot, '_specs/tla/WorkItem.cfg'), fixture('WorkItem.cfg'));
  for (const projectRoot of [root, heldRoot]) {
    mkdirSync(join(projectRoot, 'src/cli/work'), { recursive: true });
    writeFileSync(join(projectRoot, 'src/cli/work/items.mjs'), 'export const initialItem = { state: "queued", head: 0, reviewed: 0 };\n');
    writeFileSync(join(projectRoot, 'src/cli/work/yolo-pass.mjs'), 'export const canMerge = item => item.state === "branch";\n');
  }
  writeFileSync(join(home, 'tools', 'tla', 'tla2tools.jar'), 'installed-tool-fixture');
  save(home, heldRoot, { id: heldId, started: '2026-11-20T09:30:00Z', project: 'beta', item: '4f2d', broken: false });
  save(home, root, { id: brokenId, started: '2026-11-20T10:30:00Z', project: 'alpha', item: '4f2c', broken: true });
  openRecord(home, pendingId, { spec: '_specs/tla/WorkItem.tla', project: 'alpha', item: '4f2c', root });
  const before = snapshot(temp);

  function cli(args, requestedHome = alias) {
    const homeArgs = requestedHome === null ? [] : ['--home', requestedHome];
    const run = spawnSync(process.execPath, [entry, 'proof', ...args, ...homeArgs], {
      cwd: root, env: { HOME: otherHome, HOBKIN_HOME: otherHome, PATH: '', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(run.error);
    assert.ok(!run.signal, `proof ${args.join(' ')} interrupted by ${run.signal}`);
    const combined = run.stdout + run.stderr;
    assert.ok(!combined.includes(logMarker) && !combined.includes(unrelatedMarker), 'inspection never dumps checker logs');
    assert.ok(!combined.includes(otherMathMarker), 'inspection never dumps another run’s math');
    return run;
  }
  function json(...args) {
    const run = cli([...args, '--json']);
    assert.equal(run.status, 0, run.stderr || run.stdout);
    return JSON.parse(run.stdout);
  }
  const ids = rows => rows.map(row => row.id);
  const listed = json('list');
  assert.deepEqual(ids(listed.filter(row => row.status === 'saved')), [brokenId, heldId]);
  assert.equal(listed.find(row => row.id === pendingId)?.status, 'unfinished');
  assert.deepEqual(ids(json('list', '--project', 'alpha')), [brokenId]);
  assert.deepEqual(ids(json('list', '--item', '4f2d')), [heldId]);
  assert.deepEqual(ids(json('list', '--project', 'alpha', '--item', '4f2c')), [brokenId]);
  assert.deepEqual(ids(json('list', '--project', 'beta', '--item', '4f2c')), []);
  const canonical = cli(['list', '--json'], home);
  assert.equal(canonical.status, 0, canonical.stderr);
  assert.deepEqual(JSON.parse(canonical.stdout), listed);
  for (const requestedHome of [otherHome, null]) {
    const empty = cli(['list', '--json'], requestedHome);
    assert.equal(empty.status, 0, empty.stderr);
    assert.deepEqual(JSON.parse(empty.stdout), []);
  }

  const run = json('show', brokenId);
  assert.equal(run.id, brokenId);
  assert.equal(run.status, 'saved');
  assert.equal(run.project, 'alpha');
  assert.equal(run.item, '4f2c');
  assert.equal(run.outcome, 'broken');
  assert.equal(run.counts, false);
  assert.deepEqual(run.stats, { generated: 11, distinct: 8, queue: 2, depth: 5 });
  assert.equal(run.traceLength, 5);
  assert.equal(run.graphNodes, 8);
  assert.equal(run.graphEdges, 9);
  for (const summary of [...listed, run]) {
    for (const key of ['trace', 'graph', 'math', 'definitions', 'log', 'samples']) assert.ok(!Object.hasOwn(summary, key), `unexpected summary detail: ${key}`);
  }

  const trace = json('show', brokenId, '--view', 'trace');
  assert.equal(trace.id, brokenId);
  assert.deepEqual(trace.trace.map(state => state.action), ['Init', 'Finish', 'Review', 'Fix', 'YoloMerge']);
  assert.deepEqual(trace.trace.at(-1).vars.map(({ name, value }) => [name, value.text]), [['state', 'merged'], ['head', '2'], ['reviewed', '1']]);
  assert.ok(!Object.hasOwn(trace, 'graph') && !Object.hasOwn(trace, 'math'));
  const states = json('show', brokenId, '--view', 'graph');
  assert.equal(states.id, brokenId);
  assert.equal(states.graph.nodes.length, 8);
  assert.ok(states.graph.edges.some(edge => edge.action === 'Fix'));
  assert.ok(!Object.hasOwn(states, 'trace') && !Object.hasOwn(states, 'math'));
  const math = json('show', brokenId, '--view', 'math');
  assert.equal(math.id, brokenId);
  assert.ok(math.math.definitions.find(definition => definition.name === 'YoloMerge').lines[0].startsWith('YoloMerge ≜ ∧'));
  assert.ok(!Object.hasOwn(math, 'trace') && !Object.hasOwn(math, 'graph'));
  assert.equal(json('show', heldId, '--view', 'trace').trace, null);
  assert.equal(json('show', heldId, '--view', 'graph').graph, null);

  const missing = cli(['show', missingId, '--json']);
  assert.notEqual(missing.status, 0);
  const unfinished = json('show', pendingId);
  assert.equal(unfinished.status, 'unfinished');
  assert.equal(unfinished.id, pendingId);
  assert.deepEqual(snapshot(temp), before, 'inspection did not change the records, checkout, tools, or homes');
});
