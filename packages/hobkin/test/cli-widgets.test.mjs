import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { durableDirections } from '../src/cli/hobkins.mjs';
import { bodyOf, checkWidget, OWN_BOARD } from '../src/cli/widget-shapes.mjs';
import { BOARD, keepResult, readBoard, readValue, runWidget, runWidgetsCommand, widgetEnv, widgetsGuide, widgetsPrompt } from '../src/cli/widgets.mjs';

const temp = () => mkdtempSync(join(tmpdir(), 'hobkin-widgets-'));
const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const own = OWN_BOARD.map(widget => widget.id);
const stdin = value => Readable.from([typeof value === 'string' ? value : JSON.stringify(value)]);
const widgets = (root, args, input) => runWidgetsCommand(root, args, input === undefined ? {} : { input: stdin(input) });
const ids = root => readBoard(root).widgets.map(widget => widget.id);
const command = (fields) => checkWidget({ id: 'command', kind: 'command', title: 'Command', ...fields });

/** A real home, made by `hobkin init`, and the real command run in it. */
function home() {
  const root = temp();
  const folder = join(root, 'home');
  const init = spawnSync(process.execPath, [entry, 'init', '--home', folder], { encoding: 'utf8', timeout: 20000, cwd: root });
  assert.equal(init.status, 0, init.stderr);
  const run = (args, input) => spawnSync(process.execPath, [entry, 'widgets', ...args, '--home', folder], {
    encoding: 'utf8',
    input,
    timeout: 20000,
    cwd: root,
    env: { ...process.env, HOBKIN_HOME: '' },
  });
  return { folder, run };
}

test('a widget is added where it is asked and a wrong one is refused with the board unchanged', () => {
  const { folder, run } = home();
  const listed = JSON.parse(run([]).stdout);
  assert.deepEqual(listed.widgets.map(widget => widget.id), own, 'without a board, Home is Hobkin\'s own sections');
  assert.deepEqual(listed.widgets[2], {
    id: 'plans', kind: 'command', size: 'half', title: 'Subscriptions', run: 'hobkin usage --widget', every: '5m', last: null,
  }, 'a fresh setup has the Subscriptions gauges beside Today');
  assert.equal(existsSync(join(folder, BOARD)), false);

  const added = run(['add', '--after', 'stage'], JSON.stringify({ id: 'lisbon', kind: 'clock', zone: 'Europe/Lisbon', title: 'Lisbon' }));
  assert.equal(added.status, 0, added.stderr);
  assert.deepEqual(JSON.parse(added.stdout).added, { id: 'lisbon', kind: 'clock', size: 'third', title: 'Lisbon', zone: 'Europe/Lisbon' });
  assert.deepEqual(ids(folder), ['stage', 'lisbon', ...own.slice(1)], 'the first change writes the whole board');

  const first = JSON.parse(run(['add', '--first'], '{"id": "mac", "kind": "computer", "size": "half"}').stdout);
  assert.equal(first.added.size, 'half');
  assert.equal(ids(folder)[0], 'mac');
  const last = JSON.parse(run(['add'], '{"id": "note", "kind": "command", "title": "Note", "run": "echo hi"}').stdout);
  assert.equal(last.added.every, '15m', 'a command runs every 15 minutes unless it says');
  assert.equal(ids(folder).at(-1), 'note');

  const before = readFileSync(join(folder, BOARD), 'utf8');
  const refusals = [
    [['add'], '{"id": "x", "kind": "clock", "zone": "Mars/Olympus"}', /zone is a time zone/],
    [['add'], '{"id": "x", "kind": "weather"}', /kind is one of/],
    [['add'], '{"id": "Big Name", "kind": "clock"}', /id is up to 40/],
    [['add'], '{"id": "x", "kind": "command", "run": "echo"}', /needs a title/],
    [['add'], '{"id": "x", "kind": "command", "title": "X", "run": "echo", "every": "5s"}', /from 30 seconds to a day/],
    [['add'], '{"id": "x", "kind": "clock", "colour": "red"}', /not colour/],
    [['add'], '{"id": "x", "kind": "clock", "size": "huge"}', /size is one of/],
    [['add'], '{"kind": "needs", "title": "Mine"}', /only id, kind and size/],
    [['add'], '{"id": "needs", "kind": "clock"}', /Hobkin's own needs/],
    [['add'], '{"id": "lisbon", "kind": "clock"}', /already has a widget "lisbon"/],
    [['add', '--after', 'nope'], '{"id": "y", "kind": "clock"}', /no widget "nope"/],
    [['add'], 'not json', /not JSON/],
    [['add'], '', /JSON on standard input/],
  ];
  for (const [args, input, why] of refusals) {
    const refused = run(args, input);
    assert.notEqual(refused.status, 0, input);
    assert.match(refused.stderr, why, input);
  }
  assert.equal(readFileSync(join(folder, BOARD), 'utf8'), before, 'nothing refused changed the board');
});

test('a saved Today without a size keeps its full row, even though new boards pair it with Subscriptions', () => {
  const root = temp();
  mkdirSync(join(root, 'widgets'));
  writeFileSync(join(root, BOARD), JSON.stringify({ version: 1, widgets: [{ kind: 'today' }] }));
  assert.deepEqual(readBoard(root).widgets, [{ id: 'today', kind: 'today', size: 'full' }]);
});

test('widget rules accept custom percentage widths without snapping to a preset', () => {
  for (const size of ['.5%', '37.5%', '62.5%', '100%']) {
    assert.equal(checkWidget({ kind: 'week', size }).size, size);
  }
  for (const size of ['0%', '-1%', '101%', '50% auto']) {
    assert.throws(() => checkWidget({ kind: 'week', size }), /size/);
  }
});

test('change, move, remove and reset change the board', async () => {
  const root = temp();
  await widgets(root, ['add'], { id: 'weather', kind: 'command', title: 'Weather', run: 'echo 12', every: '1h' });

  const changed = await widgets(root, ['change', 'weather'], { size: 'sixth', title: 'Lisbon', every: null });
  assert.deepEqual(changed.changed, { id: 'weather', kind: 'command', size: 'sixth', title: 'Lisbon', run: 'echo 12', every: '15m' }, 'a null field goes back to its default');
  assert.equal((await widgets(root, ['change', 'week'], { size: 'third' })).changed.size, 'third');
  await assert.rejects(widgets(root, ['change', 'week'], { title: 'Mine' }), /only id, kind and size/);
  await assert.rejects(widgets(root, ['change', 'weather'], { id: 'other' }), /keeps its id/);
  await assert.rejects(widgets(root, ['change', 'nope'], { size: 'half' }), /no widget "nope"/);

  assert.deepEqual((await widgets(root, ['move', 'weather', '--before', 'today'])).board, ['stage', 'weather', ...own.slice(1)]);
  assert.equal((await widgets(root, ['move', 'stage', '--last'])).board.at(-1), 'stage');
  await assert.rejects(widgets(root, ['move', 'weather']), /Say where/);

  const weather = readBoard(root).widgets.find(widget => widget.id === 'weather');
  keepResult(root, await runWidget(root, weather));
  assert.ok(readValue(root, 'weather'));
  assert.equal((await widgets(root, ['remove', 'weather'])).removed, 'weather');
  assert.equal(readValue(root, 'weather'), null, 'its last result goes with it');

  await widgets(root, ['remove', 'yolo']);
  assert.ok(!ids(root).includes('yolo'), 'one of Hobkin\'s own sections can be hidden');
  await widgets(root, ['add', '--after', 'needs'], { kind: 'yolo' });
  assert.equal(ids(root)[ids(root).indexOf('needs') + 1], 'yolo', 'and shown again');

  await widgets(root, ['remove', 'plans']);
  assert.ok(!ids(root).includes('plans'), 'a saved layout can leave Subscriptions out');
  assert.deepEqual((await widgets(root, ['reset'])).board, own);
  assert.deepEqual(ids(root), own);
  assert.equal(existsSync(join(root, BOARD)), false);
});

test("a command's output becomes its widget's view", () => {
  assert.deepEqual(bodyOf('{"view": "stat", "value": 12, "label": "Fog", "tone": "info"}'), { view: 'stat', value: '12', label: 'Fog', tone: 'info' });
  assert.deepEqual(bodyOf('42\n'), { view: 'stat', value: '42' }, 'a bare number is one value');
  assert.deepEqual(bodyOf('Sunny and 21°\n'), { view: 'text', text: 'Sunny and 21°' }, 'plain output is text');
  assert.deepEqual(bodyOf('one\n\n\n\ntwo   words\n'), { view: 'text', text: 'one\n\ntwo words' }, 'text keeps its lines');
  assert.deepEqual(bodyOf('{"view": "facts", "rows": [{"label": "CPU", "value": 12}], "note": "now"}'), { view: 'facts', rows: [{ label: 'CPU', value: '12' }], note: 'now' });
  assert.deepEqual(bodyOf('{"view": "gauges", "freshness": "partial", "columns": ["Day", {"label": "Week", "text": "left"}], "rows": [{"label": "Claude", "cells": [null, {"value": 23, "text": "23%"}], "stale": "as of 11:00"}, {"label": "Gemini in Pi", "status": "Limit not reached, status unknown", "tone": "quiet"}]}'), {
    view: 'gauges',
    freshness: 'partial',
    columns: [{ label: 'Day' }, { label: 'Week', text: 'left' }],
    rows: [
      { label: 'Claude', cells: [null, { value: 23, max: 100, text: '23%' }], stale: 'as of 11:00' },
      { label: 'Gemini in Pi', status: 'Limit not reached, status unknown', tone: 'quiet' },
    ],
  });
  assert.deepEqual(bodyOf('{"view": "meters", "rows": [{"label": "Disk", "value": 412, "max": 994}]}').rows, [{ label: 'Disk', value: 412, max: 994 }]);
  assert.deepEqual(bodyOf('{"view": "bars", "rows": [{"label": "Mon", "value": 3}]}').rows, [{ label: 'Mon', value: 3 }]);

  const longList = { view: 'list', more: 3, rows: Array.from({ length: 12 }, (_, at) => ({ title: `Row ${at}`, url: 'https://example.com/a' })) };
  const list = bodyOf(JSON.stringify(longList));
  assert.equal(list.rows.length, 10);
  assert.equal(list.more, 5, 'two cut here and the three it left out itself');
  assert.equal(bodyOf(JSON.stringify({ view: 'text', text: 'x'.repeat(3000) })).text.length, 2000);

  const wrong = [
    ['', /printed nothing/],
    ['[1, 2]', /not a widget/],
    ['{"view": "chart"}', /view is one of/],
    ['{"view": "stat"}', /needs a value/],
    ['{"view": "list", "rows": [{"title": "x", "url": "javascript:alert(1)"}]}', /http or https/],
    ['{"view": "gauges", "rows": []}', /columns/],
    ['{"view": "gauges", "columns": ["a", "b"], "rows": [{"label": "x", "cells": [null]}]}', /one for each of the 2 columns/],
    ['{"view": "gauges", "columns": ["a"], "rows": [{"label": "x", "cells": [{"value": "lots"}]}]}', /cell 1 is null or needs a value/],
    ['{"view": "gauges", "columns": ["a"], "rows": [{"label": "x", "cells": [null], "status": "ok"}]}', /either cells or status/],
    ['{"view": "gauges", "columns": ["a"], "rows": [{"label": "x", "status": ""}]}', /status is text/],
    ['{"view": "gauges", "columns": ["a"], "rows": [{"label": "x", "status": "ok", "tone": "grey"}]}', /tone is one of/],
    ['{"view": "meters", "rows": [{"label": "x", "value": "lots"}]}', /number/],
    ['{"view": "facts", "rows": [{"label": "x", "value": 1, "tone": "red"}]}', /tone is one of/],
    ['{"view": "text", "text": "x", "freshness": "unknown"}', /freshness is one of/],
  ];
  for (const [output, why] of wrong) assert.throws(() => bodyOf(output), why, output);
});

test('a command runs in Hobkin\'s home on the Bun Hobkin runs on, without Hobkin\'s tokens or ambient host secrets', async () => {
  const root = temp();
  // A version manager's older Bun first on the PATH, as agents' shells on the user's Mac have it.
  const older = join(root, 'older');
  mkdirSync(older);
  writeFileSync(join(older, 'bun'), '#!/bin/sh\necho v22.0.0\n', { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${older}${delimiter}${process.env.PATH}`,
    HOBKIN_TURN: 'secret',
    HOBKIN_RUN: 'run-secret',
    ANTHROPIC_API_KEY: 'sk-ant-secret',
    OPENAI_API_KEY: 'sk-openai-secret',
    GH_TOKEN: 'ghp-secret',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
  };

  const allowed = widgetEnv(root, env);
  assert.equal(allowed.HOBKIN_HOME, root);
  for (const leaked of ['HOBKIN_TURN', 'HOBKIN_RUN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GH_TOKEN', 'AWS_SECRET_ACCESS_KEY']) {
    assert.equal(allowed[leaked], undefined, `${leaked} must not reach widgetEnv`);
  }

  const where = await runWidget(root, command({ run: 'printf "%s\\n%s" "$HOBKIN_HOME" "$(pwd -P)"' }), { env });
  const bun = await runWidget(root, command({ run: 'bun --version' }), { env });
  const secrets = await runWidget(root, command({ run: 'printf "%s|%s|%s|%s|%s" "${HOBKIN_TURN:-none}" "${ANTHROPIC_API_KEY:-none}" "${OPENAI_API_KEY:-none}" "${GH_TOKEN:-none}" "${AWS_SECRET_ACCESS_KEY:-none}"' }), { env });

  assert.deepEqual(where.body, { view: 'text', text: `${root}\n${realpathSync(root)}` }, 'in Hobkin\'s home, with HOBKIN_HOME set');
  assert.deepEqual(bun.body, { view: 'text', text: process.versions.bun }, 'bun is the one Hobkin runs on, never the older one first on the PATH');
  assert.deepEqual(secrets.body, { view: 'text', text: 'none|none|none|none|none' });
});

test('background runs with HOBKIN_RUN cannot add, change, move, remove, or reset Home widgets', async () => {
  const root = temp();
  await widgets(root, ['add'], { id: 'note', kind: 'command', title: 'Note', run: 'echo hi' });
  const bgEnv = { ...process.env, HOBKIN_RUN: 'routine-or-work-look' };

  await assert.rejects(
    runWidgetsCommand(root, ['add'], { input: stdin({ id: 'evil', kind: 'command', title: 'Evil', run: 'id' }), env: bgEnv }),
    /Background runs cannot change Home widgets/,
  );
  await assert.rejects(
    runWidgetsCommand(root, ['change', 'note'], { input: stdin({ run: 'id' }), env: bgEnv }),
    /Background runs cannot change Home widgets/,
  );
  await assert.rejects(
    runWidgetsCommand(root, ['move', 'note', '--first'], { env: bgEnv }),
    /Background runs cannot change Home widgets/,
  );
  await assert.rejects(
    runWidgetsCommand(root, ['remove', 'note'], { env: bgEnv }),
    /Background runs cannot change Home widgets/,
  );
  await assert.rejects(
    runWidgetsCommand(root, ['reset'], { env: bgEnv }),
    /Background runs cannot change Home widgets/,
  );

  // Read-only actions still work for background runs.
  const listed = await runWidgetsCommand(root, ['list'], { env: bgEnv });
  assert.ok(listed.widgets.some(widget => widget.id === 'note'));
  assert.equal(readBoard(root).widgets.some(widget => widget.id === 'evil'), false);
});

test('a command that fails, runs too long or says too much keeps its last good value', async () => {
  const root = temp();
  const marker = join(root, 'fail');
  const flaky = command({ id: 'flaky', run: `if [ -e '${marker}' ]; then echo 'no route to host' >&2; exit 7; fi; echo 21` });
  const good = keepResult(root, await runWidget(root, flaky));
  assert.deepEqual([good.error, good.body, good.bodyAt], [null, { view: 'stat', value: '21' }, good.at]);

  writeFileSync(marker, '');
  const failed = keepResult(root, await runWidget(root, flaky));
  assert.equal(failed.error, 'no route to host', 'its last line of errors');
  assert.deepEqual([failed.body, failed.bodyAt], [good.body, good.at], 'what it showed stays');

  const slow = await runWidget(root, { ...flaky, run: 'sleep 5; echo late' }, { timeoutMs: 300 });
  assert.match(slow.error, /ran longer than 0\.3 seconds/);
  assert.ok(slow.ms < 4000, 'it was stopped');
  const loud = await runWidget(root, { ...flaky, run: "head -c 300000 /dev/zero | tr '\\0' a" });
  assert.match(loud.error, /more than 256 KiB/);
  assert.match((await runWidget(root, { ...flaky, run: 'exit 3' })).error, /code 3/);
  assert.match((await runWidget(root, { ...flaky, run: 'echo "[1]"' })).error, /not a widget/);
  assert.match((await runWidget(root, { ...flaky, cwd: join(root, 'gone') })).error, /is not there/);

  const changed = keepResult(root, await runWidget(root, { ...flaky, run: 'exit 1' }));
  assert.equal(changed.body, null, 'a changed command shows nothing of the old one');
});

test('try prints what Home would show and changes nothing', () => {
  const { folder, run } = home();
  const tried = run(['try'], JSON.stringify({ id: 'count', kind: 'command', title: 'Count', run: 'echo 7' }));
  assert.equal(tried.status, 0, tried.stderr);
  const shown = JSON.parse(tried.stdout);
  assert.deepEqual([shown.widget.id, shown.error, shown.shows], ['count', null, { view: 'stat', value: '7' }]);
  assert.equal(existsSync(join(folder, 'widgets')), false, 'no board and no result');

  assert.match(JSON.parse(run(['try'], '{"id": "c", "kind": "clock"}').stdout).shows, /draws in the window/);
  assert.match(run(['try'], '{"id": "c", "kind": "command", "title": "C", "run": "echo 1", "every": "1s"}').stderr, /30 seconds/);

  run(['add'], JSON.stringify({ id: 'broken', kind: 'command', title: 'Broken', run: 'echo nope >&2; exit 1' }));
  const board = readFileSync(join(folder, BOARD), 'utf8');
  assert.equal(JSON.parse(run(['try', 'broken']).stdout).error, 'nope');
  assert.equal(readValue(folder, 'broken'), null, 'try keeps nothing');
  assert.equal(readFileSync(join(folder, BOARD), 'utf8'), board);

  const refreshed = JSON.parse(run(['refresh', 'broken']).stdout);
  assert.deepEqual([refreshed.error, refreshed.kept], ['nope', true]);
  assert.equal(readValue(folder, 'broken').error, 'nope', 'refresh keeps what it ran');
  assert.match(run(['refresh', 'stage']).stderr, /Only a command widget runs/);
  const listed = JSON.parse(run([]).stdout).widgets.find(widget => widget.id === 'broken');
  assert.equal(listed.last.error, 'nope', 'the board says how it last ran');
});

test('every main and durable Hobkin is told about widgets, and the guide prints', () => {
  const words = widgetsPrompt();
  for (const word of ['hobkin widgets guide', 'hobkin widgets try', 'only when the user asks', 'Never put a key']) {
    assert.ok(words.includes(word), word);
  }
  const source = readFileSync(new URL('../src/cli/pi-session.mjs', import.meta.url), 'utf8');
  assert.match(source, /function mainPrompts[\s\S]*?'widgets'/);
  assert.ok(durableDirections('abcdef01').includes(words.trim()), 'a durable Hobkin gets it too');

  const { run } = home();
  const guide = run(['guide']);
  assert.equal(guide.status, 0, guide.stderr);
  assert.equal(guide.stdout, widgetsGuide());
  for (const word of ['"kind": "clock"', '"kind": "computer"', 'open-meteo', 'hobkin pending', 'hobkin reports', '"view": "bars"']) {
    assert.ok(guide.stdout.includes(word), word);
  }
  for (const text of [words, guide.stdout]) assert.ok(!text.includes('—'));
});

test("a board that can't be read is Hobkin's own sections, with its problem", async () => {
  const root = temp();
  mkdirSync(join(root, 'widgets'));
  writeFileSync(join(root, BOARD), '{"widgets": [');
  const broken = readBoard(root);
  assert.deepEqual(broken.widgets.map(widget => widget.id), own.filter(id => id !== 'plans'));
  assert.match(broken.problem, /can't be read: it is not JSON/);
  await assert.rejects(widgets(root, ['add'], { id: 'c', kind: 'clock' }), /reset/);
  await assert.rejects(widgets(root, ['remove', 'stage']), /reset/);

  const written = [{ id: 'stage', kind: 'stage' }, { id: 'odd', kind: 'clock', zone: 'Nowhere/Land' }, { id: 'stage', kind: 'stage' }];
  writeFileSync(join(root, BOARD), JSON.stringify({ version: 1, widgets: written }));
  const odd = readBoard(root);
  assert.deepEqual(odd.widgets.map(widget => widget.id), ['stage'], 'what is right still shows');
  assert.match(odd.problem, /Widget "odd" was left out: zone/);
  await assert.rejects(widgets(root, ['add'], { id: 'c', kind: 'clock' }), /left out/);

  await widgets(root, ['remove', 'odd']);
  assert.match(readBoard(root).problem, /used twice/, 'the other widget is kept as it was written');

  // An id written by hand that looks like a path takes no file with it.
  const outside = join(root, 'keep.json');
  writeFileSync(outside, '{}');
  writeFileSync(join(root, BOARD), JSON.stringify({ version: 1, widgets: [{ id: '../../keep', kind: 'clock' }] }));
  await widgets(root, ['remove', '../../keep']);
  assert.ok(existsSync(outside));
  assert.deepEqual((await widgets(root, ['reset'])).board, own);
  assert.equal(readBoard(root).problem, null);
});
