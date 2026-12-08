import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { main, parseArguments } from '../src/cli/main.mjs';
import { parseRoutineReader } from '../src/cli/routine-reader.mjs';

const capture = () => ({ text: '', write(value) { this.text += value; } });

test('routine reader options pass through the root parser without swallowing flags or changing old invocations', () => {
  const root = resolve('a-routine-home');
  for (const args of [['list', '--json'], ['show', 'weekly/weekly-review', '--json'], ['show', `broken:${'a'.repeat(64)}`, '--json'], ['next', '--days', '14', '--json']]) {
    assert.deepEqual(parseArguments(['routines', ...args, '--home', root]), {
      command: 'routines', root, explicitRoot: true, plain: false, args,
    });
  }
  for (const command of ['routines', 'schedules']) {
    assert.deepEqual(parseArguments([command, '--home', root]).args, []);
    assert.deepEqual(parseArguments([command, 'templates', '--home', root]).args, ['templates']);
  }
});

test('reader grammar uses an exact ID and defaults to seven days', () => {
  assert.deepEqual(parseRoutineReader(['list']), { action: 'list', json: false });
  assert.deepEqual(parseRoutineReader(['show', 'weekly/a-b', '--json']), { action: 'show', id: 'weekly/a-b', json: true });
  const diagnostic = `broken:${'a'.repeat(64)}`;
  assert.deepEqual(parseRoutineReader(['show', diagnostic, '--json']), { action: 'show', id: diagnostic, json: true });
  assert.deepEqual(parseRoutineReader(['next']), { action: 'next', days: 7, json: false });
  assert.deepEqual(parseRoutineReader(['next', '--json', '--days', '14']), { action: 'next', days: 14, json: true });
});

test('reader rejects missing IDs, positional extras, unknown flags, duplicate flags and invalid horizons before reading', async () => {
  const invalid = [
    ['show'], ['show', 'a', 'b'], ['show', ''], ['show', '--json'], ['list', 'a'], ['next', '7'],
    ['list', '--json', '--json'], ['list', '--plain'], ['show', 'a', '--title', 'b'], ['next', '--days'],
    ['next', '--days', '7', '--days', '8'], ['next', '--days', '0'], ['next', '--days', '-1'],
    ['next', '--days', '1.5'], ['next', '--days', '1e2'], ['next', '--days', '367'], ['list', '--days', '2'],
  ];
  for (const args of invalid) {
    assert.throws(() => parseRoutineReader(args), /Usage: hobkin routines list/);
    const output = capture();
    await assert.rejects(main(['routines', ...args], output), /Usage: hobkin routines list/);
    assert.equal(output.text, '');
  }
});

test('root help advertises only the explicit routines reader grammar', async () => {
  const output = capture();
  assert.equal(await main(['--help'], output), 0);
  assert.match(output.text, /routines list\b/);
  assert.match(output.text, /(?:routines |\| )show ID\b/);
  assert.match(output.text, /(?:routines |\| )next \[--days (?:N|7)\] \[--json\]/);
  assert.match(output.text, /routines templates/);
});
