import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initialize } from '../src/cli/config.mjs';
import { fileDecision } from '../src/cli/decisions.mjs';
import { Telemetry } from '../src/cli/telemetry.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const DAY = 86400000;
const markers = ['private-prompt-93b', 'private-context-12e', 'private-cwd-31c', 'private-report-body-27d', 'private-filename-78a'];
const [prompt, context, cwdName, body] = markers;

function snapshot(root) {
  const files = [];
  function walk(path, label) {
    const stat = lstatSync(path);
    files.push([label, stat.mode, stat.mtimeMs, stat.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : null]);
    if (stat.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name), `${label}/${name}`);
  }
  walk(root, '.');
  return files;
}

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'hobkin-routine-reader-journey-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'workspace');
  const otherHome = join(temp, 'other-home');
  const cwd = join(temp, cwdName);
  const now = Date.now();
  const prior = new Date(now - DAY).toISOString();
  const forthcomingDate = new Date(now + 3 * DAY).toISOString().slice(0, 10);
  mkdirSync(cwd);
  mkdirSync(otherHome);
  initialize(root, { cwd: root, now: prior });
  const writeRoutine = (cadence, filename, patch) => {
    const metadata = { id: filename, title: 'Inbox review', enabled: true, enabledAt: prior, at: '09:30', timezone: 'UTC', harness: 'pi', model: null, effort: 'medium', cwd, context: [context], ...patch };
    writeFileSync(join(root, 'routines', cadence, `${filename}.md`), `---\n${JSON.stringify(metadata)}\n---\n${prompt}\n`, { mode: 0o600 });
  };
  // No pre-activation slot may be reported as the daily routine's next eligible occurrence.
  writeRoutine('daily', 'inbox-work', { title: 'Inbox review (work)', timezone: 'Asia/Tokyo', enabledAt: new Date(now).toISOString() });
  writeRoutine('annual', 'inbox-personal', { title: 'Inbox review (personal)', timezone: 'Asia/Tokyo', events: [{ id: 'anniversary', label: 'Anniversary', date: forthcomingDate.slice(5), daysBefore: 0, scheduledSince: prior }] });
  writeRoutine('daily', 'inbox-disabled', { title: 'Inbox review (paused)', enabled: false });
  const report = (id, scheduleId, title, offset) => ({ id, scheduleId, title, at: new Date(now - offset * DAY).toISOString(), body: `${body} ${id}`, outcome: 'completed' });
  const workReport = report('work-receipt-239', 'inbox-work', 'Work inbox received', 2);
  const personalReport = report('personal-receipt-843', 'inbox-personal', 'Only personal receipt', 1);
  const unrelated = report('unrelated-receipt-767', 'other-routine', 'Inbox review (work)', 1);
  mkdirSync(join(root, 'runtime'), { recursive: true });
  writeFileSync(join(root, 'runtime/view.json'), JSON.stringify({ version: 1, reports: [personalReport, unrelated, workReport] }), { mode: 0o600 });
  fileDecision(root, { from: 'Inbox review', question: 'Review this draft?', choices: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] });
  Telemetry.open(root, now).recordReportRead({ id: workReport.id, dwellMs: 4000 }, now);

  function cli(...args) {
    const run = spawnSync(process.execPath, [entry, ...args, '--home', root], {
      cwd: temp, env: { HOME: otherHome, HOBKIN_HOME: otherHome, PATH: '', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', TZ: 'UTC' }, encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(run.error);
    assert.ok(!run.signal, `${args.join(' ')} interrupted by ${run.signal}`);
    return run;
  }
  function routines(...args) {
    const run = cli('routines', ...args);
    for (const marker of [...markers, root]) assert.ok(!(run.stdout + run.stderr).includes(marker), 'routine reader exposed private data or a raw path');
    return run;
  }
  function json(...args) {
    const run = routines(...args, '--json');
    assert.equal(run.status, 0, run.stderr || run.stdout);
    return JSON.parse(run.stdout);
  }
  return { root, cli, routines, json, workReport, personalReport, unrelated, forthcomingDate, now, snapshot: () => snapshot(temp) };
}

test('public routine reader discovers exact IDs, related report receipts, and the next scheduled time without mutation', t => {
  const f = fixture(t);
  const before = f.snapshot();
  const listed = f.json('list');
  assert.equal(listed.status, 'available');
  assert.deepEqual(listed.routines.map(row => row.id).sort(), ['inbox-disabled', 'inbox-personal', 'inbox-work']);
  const byId = Object.fromEntries(listed.routines.map(row => [row.id, row]));
  assert.equal(byId['inbox-disabled'].state, 'disabled');
  assert.equal(byId['inbox-disabled'].enabled, false);
  assert.equal(byId['inbox-disabled'].cadence, 'daily');
  assert.equal(byId['inbox-disabled'].nextOccurrence, null);
  assert.equal(byId['inbox-work'].state, 'scheduled');
  assert.equal(byId['inbox-work'].enabled, true);
  assert.equal(byId['inbox-work'].cadence, 'daily');
  assert.equal(byId['inbox-personal'].state, 'scheduled');
  assert.equal(byId['inbox-personal'].enabled, true);
  assert.equal(byId['inbox-personal'].cadence, 'annual');
  const plainList = f.routines('list');
  assert.equal(plainList.status, 0, plainList.stderr);
  for (const id of Object.keys(byId)) assert.ok(plainList.stdout.includes(id));
  assert.match(plainList.stdout, /Enabled: no · Cadence: daily/);
  assert.match(plainList.stdout, /Enabled: yes · Cadence: annual/);

  for (const [id, report] of [['inbox-work', f.workReport], ['inbox-personal', f.personalReport]]) {
    const show = f.json('show', id);
    assert.equal(show.status, 'available');
    const { routine } = show;
    assert.equal(routine.id, id);
    assert.equal(routine.title, byId[id].title);
    assert.equal(routine.enabled, byId[id].enabled);
    assert.equal(routine.cadence, byId[id].cadence);
    assert.deepEqual(routine.reports, [{ id: report.id, title: report.title, date: report.at, showCommand: `reports show ${report.id}` }]);
  }
  const shown = f.routines('show', 'inbox-work');
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /inbox-work/);
  assert.match(shown.stdout, /Enabled: yes · Cadence: daily/);
  assert.match(shown.stdout, /reports show work-receipt-239/);
  for (const forbidden of [f.personalReport.id, f.personalReport.title, f.unrelated.id]) assert.ok(!shown.stdout.includes(forbidden));
  assert.deepEqual(f.json('show', 'inbox-disabled').routine, byId['inbox-disabled']);
  const paused = f.routines('show', 'inbox-disabled');
  assert.equal(paused.status, 0, paused.stderr);
  assert.match(paused.stdout, /Enabled: no · Cadence: daily/);
  const partial = f.routines('show', 'inbox');
  assert.notEqual(partial.status, 0, 'a routine ID prefix does not select a similar routine');

  const next = f.json('next', '--days', '7');
  assert.equal(next.status, 'available');
  assert.equal(next.days, 7);
  const upcoming = Object.fromEntries(next.routines.filter(row => row.nextOccurrence != null).map(row => [row.id, row]));
  assert.deepEqual(Object.keys(upcoming).sort(), ['inbox-personal', 'inbox-work']);
  // 09:30 JST is 00:30 UTC; the annual date is chosen three days in the future.
  assert.equal(upcoming['inbox-personal'].nextOccurrence, `${f.forthcomingDate}T00:30:00.000Z`);
  const time = upcoming['inbox-work'].nextOccurrence;
  assert.match(time, /T00:30:00\.000Z$/);
  assert.ok(Date.parse(time) > f.now && Date.parse(time) < f.now + DAY + 1000);
  const plainNext = f.routines('next', '--days', '7');
  assert.equal(plainNext.status, 0, plainNext.stderr);
  for (const id of Object.keys(upcoming)) assert.ok(plainNext.stdout.includes(id));
  assert.ok(plainNext.stdout.includes(f.forthcomingDate));
  assert.deepEqual(f.snapshot(), before, 'routine inspection did not change definitions, report-read telemetry, decisions, or other home data');

  const legacy = f.cli('routines');
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(legacy.stdout, /enabled\s+daily\/inbox-work/);
  assert.match(legacy.stdout, /paused\s+daily\/inbox-disabled/);
  const templates = f.cli('routines', 'templates');
  assert.equal(templates.status, 0, templates.stderr);
  assert.ok(JSON.parse(templates.stdout).templates.some(template => template.id === 'review-queue'));
});

test('unavailable scheduling history retains valid enabled state and cadence in the public reader', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'runtime/hobkin.sqlite'), `${body} corrupt run history`, { mode: 0o600 });
  const before = f.snapshot();
  const listed = f.json('list');
  assert.equal(listed.status, 'available');
  const row = listed.routines.find(candidate => candidate.id === 'inbox-work');
  assert.equal(row.state, 'unavailable');
  assert.equal(row.enabled, true);
  assert.equal(row.cadence, 'daily');
  assert.equal(row.nextOccurrence, null);
  assert.deepEqual(f.json('show', row.id).routine, row);
  const shown = f.routines('show', row.id);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /State: unavailable · Next occurrence: not established/);
  assert.match(shown.stdout, /Enabled: yes · Cadence: daily/);
  assert.deepEqual(f.snapshot(), before);
});

test('broken routine definitions are surfaced without reporting sensitive raw files or treating them as occurrences', t => {
  const f = fixture(t);
  for (const cadence of ['daily', 'weekly']) {
    writeFileSync(join(f.root, 'routines', cadence, 'private-filename-78a.md'), `${prompt} ${cwdName}\n`, { mode: 0o600 });
  }
  const before = f.snapshot();
  const list = f.json('list');
  const broken = list.routines.filter(row => row.state === 'broken');
  assert.equal(broken.length, 2, 'inventory distinguishes invalid definitions from an empty routine folder');
  assert.equal(new Set(broken.map(row => row.id)).size, 2, 'same basename in different cadences has distinct diagnostic identity');
  const next = f.json('next', '--days', '7');
  const plain = f.routines('list');
  assert.equal(plain.status, 0, plain.stderr);
  for (const row of broken) {
    assert.match(row.id, /^broken:[a-f0-9]{64}$/);
    assert.equal(row.nextOccurrence, null);
    assert.equal(row.enabled, undefined);
    assert.equal(row.cadence, undefined);
    assert.deepEqual(row.reports, []);
    assert.deepEqual(f.json('show', row.id).routine, row);
    assert.deepEqual(next.routines.find(candidate => candidate.id === row.id), row);
    assert.ok(plain.stdout.includes(row.id));
    const shown = f.routines('show', row.id);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /State: broken/);
    assert.ok(shown.stdout.includes(row.id));
  }
  assert.notEqual(f.routines('show', 'broken').status, 0);
  assert.deepEqual(f.snapshot(), before);
});
