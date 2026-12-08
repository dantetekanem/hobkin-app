import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInspectArgs, renderInspection } from '../src/cli/proof/inspect-command.mjs';
import { runProofCommand } from '../src/cli/proof/commands.mjs';

test('inspection uses strict list and exact-id show grammar', () => {
  assert.deepEqual(parseInspectArgs('list', []), { json: false });
  assert.deepEqual(parseInspectArgs('list', ['--item', 'I', '--json', '--project', 'P']), { project: 'P', item: 'I', json: true });
  assert.deepEqual(parseInspectArgs('show', ['run-1']), { id: 'run-1', view: 'summary', json: false });
  assert.deepEqual(parseInspectArgs('show', ['run-1', '--json', '--view', 'graph']), { id: 'run-1', view: 'graph', json: true });
  for (const args of [ ['extra'], ['--json', '--json'], ['--project'], ['--project', '--json'], ['--project', ''], ['--project', 'p', '--project', 'q'], ['--view', 'trace'] ]) {
    assert.throws(() => parseInspectArgs('list', args), /hobkin proof list/);
  }
  for (const args of [ [], ['--json'], ['run-1', 'other'], ['run-1', '--view'], ['run-1', '--view', 'proof'], ['run-1', '--item', 'I'], ['run-1', '--json', '--json'], ['run-1', '--view', 'trace', '--view', 'math'] ]) {
    assert.throws(() => parseInspectArgs('show', args), /hobkin proof show/);
  }
});

test('human render distinguishes unfinished, unavailable and absent views', () => {
  const rows = [{ id: 'one', status: 'unfinished' }, { id: 'two', status: 'unavailable' }, { id: 'three', status: 'saved', outcome: 'broken', spec: 'Spec.tla' }];
  const listed = renderInspection(rows, { json: false });
  assert.match(listed, /one.*unfinished/);
  assert.match(listed, /two.*unavailable/);
  assert.match(listed, /three.*broken.*Spec\.tla/);
  assert.match(renderInspection([], { json: false }), /No matching/);
  assert.match(renderInspection({ ...rows[2], trace: null }, { view: 'trace' }), /trace.*unavailable/i);
  assert.match(renderInspection({ ...rows[2], trace: [] }, { view: 'trace' }), /\[\]/);
});

test('proof group help documents inspection without touching home or signals', async () => {
  for (const args of [[], ['help'], ['--help'], ['-h']]) {
    const chunks = [];
    assert.equal(await runProofCommand(undefined, args, { write: chunk => chunks.push(chunk) }, { signals: null }), 0);
    const help = chunks.join('');
    assert.match(help, /hobkin proof list \[--project P\] \[--item I\] \[--json\]/);
    assert.match(help, /hobkin proof show RUN \[--view summary\|trace\|graph\|math\] \[--json\]/);
    for (const command of ['check', 'stop', 'setup']) assert.match(help, new RegExp(`hobkin proof ${command}`));
  }
});

test('both output formats prevent terminal and misleading line controls', () => {
  const result = { id: 'run-1', status: 'saved', project: 'x\x1b[31m\n\u009b\u202e' };
  for (const json of [false, true]) {
    const rendered = renderInspection([result], { json });
    assert.doesNotMatch(rendered.slice(0, -1), /[\x00-\x1f\x7f-\x9f\u202e]/u);
    if (json) assert.deepEqual(JSON.parse(rendered), [result]);
  }
});
