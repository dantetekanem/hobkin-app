import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initialize } from '../src/cli/config.mjs';
import { saveReport, saveShortReport, deleteReports } from '../src/cli/reports.mjs';
import { Telemetry } from '../src/cli/telemetry.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const full = 'Useful: current report\n\n- detail\n\x1b[31m\x07\x9b2J\u202e';
const shortened = 'Stored short version.\n';
function fixture(t, populated = true) {
  const home = mkdtempSync(join(tmpdir(), 'hobkin-report-reader-'));
  const root = join(home, 'workspace');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  initialize(root, { cwd: root });
  mkdirSync(join(root, 'runtime'), { recursive: true, mode: 0o700 });
  const row = (id, day) => ({ id, title: 'Same title\u001b[2J', at: `2026-01-${day}T00:00:00Z`, outcome: 'completed', body: `Cached ${id}`, short: 'stale short', readState: 'read' });
  const reports = populated ? [row('tie-z', '02'), row('covered', '03'), row('read', '04'), row('tie-a', '02'), row('deleted', '05')] : [];
  writeFileSync(join(root, 'runtime/view.json'), JSON.stringify({ version: 1, reports }), { mode: 0o600 });
  if (populated) {
    saveReport(root, 'read', full);
    saveShortReport(root, 'read', shortened);
    saveShortReport(root, 'tie-a', 'Latest unread short');
    deleteReports(root, ['deleted']);
    const telemetry = Telemetry.open(root);
    telemetry.recordReportRead({ id: 'read', dwellMs: 3000 });
    telemetry.recordCaughtUp(['read', 'covered'], 'digest');
    telemetry.recordReportRead({ id: 'tie-a', dwellMs: 2999 });
  }
  const run = (...args) => spawnSync(process.execPath, [entry, 'reports', ...args, '--home', root], {
    encoding: 'utf8', cwd: root, env: { ...process.env, HOME: home, HOBKIN_HOME: root },
  });
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const json = (...args) => JSON.parse(ok(...args, '--json'));
  return { root, run, ok, json };
}

function snapshot(root) {
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => {
      const path = join(entry.parentPath, entry.name);
      return [path, readFileSync(path).toString('base64')];
    }));
}

test('list shows only metadata, read states from receipts, deterministic ties, and no deleted reports', t => {
  const f = fixture(t);
  const before = snapshot(f.root);
  const listed = f.json('list');
  assert.deepEqual(listed.map(({ id, read }) => [id, read]), [['read', 'read'], ['covered', 'caught-up'], ['tie-a', 'unread'], ['tie-z', 'unread']]);
  assert.equal(listed[0].title, 'Same title\u001b[2J');
  for (const row of listed) {
    assert.equal(Object.hasOwn(row, 'body'), false);
    assert.equal(Object.hasOwn(row, 'short'), false);
  }
  assert.deepEqual(f.json('list', '--unread').map(row => row.id), ['tie-a', 'tie-z']);
  const human = f.ok('list');
  assert.match(human, /Same title/);
  assert.match(human, /caught-up.*covered|covered.*caught-up/);
  assert.doesNotMatch(human, /Cached|Stored short|\x1b|\x9b/);
  assert.deepEqual(snapshot(f.root), before);
});

test('show and latest use exact saved bodies, share rendering, and do not mark anything read', t => {
  const f = fixture(t);
  const before = snapshot(f.root);
  assert.equal(f.json('show', 'read', '--full').body, full);
  assert.equal(f.json('show', 'read').body, full);
  assert.equal(f.json('show', 'read', '--short').body, shortened);
  assert.deepEqual(f.json('latest', '--short'), f.json('show', 'read', '--short'));
  assert.deepEqual(f.json('latest', '--unread', '--short'), f.json('show', 'tie-a', '--short'));
  assert.match(f.ok('show', 'read', '--full'), /current report/);
  assert.doesNotMatch(f.ok('show', 'read', '--full'), /[\x07\x1b\x9b\u202e]/);
  assert.doesNotMatch(f.ok('show', 'read', '--json'), /[\x07\x1b\x9b\u202e]/);
  assert.deepEqual(snapshot(f.root), before);
});

test('list and show do not open unrelated report files; imported full text is not the dashboard preview', t => {
  const f = fixture(t);
  const invalid = saveReport(f.root, 'tie-z', 'unrelated report');
  chmodSync(invalid, 0o644);
  const importedBody = 'Imported original.\n' + 'long detail\n'.repeat(4000);
  writeFileSync(join(f.root, 'runtime/imported-reports.json'), JSON.stringify({ version: 1, reports: [{
    id: 'imported:one', title: 'Imported', body: importedBody, origin: 'legacy', path: 'archive', outcome: 'imported', at: '2025-01-01T00:00:00Z',
  }] }), { mode: 0o600 });
  const before = snapshot(f.root);
  assert.equal(f.json('list').at(-1).id, 'imported:one');
  assert.equal(f.json('show', 'read').body, full);
  assert.equal(f.json('show', 'imported:one').body, importedBody);
  assert.match(f.run('show', 'tie-z').stderr, /private bounded regular file/i);
  assert.deepEqual(snapshot(f.root), before);
});

test('missing stored short, unknown ID, malformed arguments, and empty inventory are explained', t => {
  const f = fixture(t);
  for (const [args, message] of [
    [['show', 'tie-z', '--short'], /no stored short/i],
    [['show', 'Same title'], /unknown report/i],
    [['show', 'deleted'], /unknown report/i],
    [['show'], /usage/i],
    [['show', 'read', '--short', '--full'], /usage|conflict/i],
    [['show', 'read', '--unread'], /unknown|usage/i],
    [['latest', 'read'], /usage/i],
    [['list', '--full'], /unknown|usage/i],
    [['list', '--title', 'oops'], /unknown|usage/i],
    [['latest', '--bad'], /unknown|usage/i],
  ]) {
    const result = f.run(...args);
    assert.equal(result.status, 1, `${args}: ${result.stdout} ${result.stderr}`);
    assert.match(result.stderr, message);
  }
  const empty = fixture(t, false);
  assert.deepEqual(empty.json('list'), []);
  assert.match(empty.ok('list'), /no reports/i);
  assert.equal(empty.json('latest'), null);
  assert.match(empty.ok('latest', '--unread'), /no unread reports/i);
});
