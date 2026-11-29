import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeSelection, chosenResources, normalizeSelection } from '../src/cli/resource-policy.mjs';

test('ResourceChoice trace agrees with selection and catalog observations', () => {
  const id = 'skill:example';
  const item = { id, type: 'skill', offered: { main: true, work: true }, paths: { skills: ['/example/SKILL.md'] } };
  let selection = normalizeSelection(undefined);
  let installed = true;
  const catalog = () => ({ items: installed ? [item] : [] });
  const observe = () => {
    const main = chosenResources(selection, 'main', catalog());
    const work = chosenResources(selection, 'work', catalog());
    return [selection.kinds.main.includes(id), selection.kinds.work.includes(id), installed,
      main.chosen.length === 1, work.chosen.length === 1, work.missing.length === 1];
  };
  const compare = expected => assert.deepEqual(observe(), expected);
  compare([false, false, true, false, false, false]);
  selection = changeSelection(selection, { kind: 'work', on: [id] }, catalog());
  compare([false, true, true, false, true, false]);
  installed = false;
  compare([false, true, false, false, false, true]);
  assert.throws(() => compare([false, true, false, false, true, true]), { name: 'AssertionError' });
  selection = changeSelection(selection, { kind: 'work', off: [id] }, catalog());
  compare([false, false, false, false, false, false]);
  installed = true;
  selection = changeSelection(selection, { kind: 'main', on: [id] }, catalog());
  compare([true, false, true, true, false, false]);
});
