import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { isUiDriveWorkAction, isUiDriveWorkView, matchesWorkReceipt, parseOpenWorkArgs, projectWorkWindowView } from '../src/cli/work/window-contract.mjs';

const at = '2026-07-18T20:30:00.000Z';
const view = (work, overlay = null) => ({ screen: 'work', visible: true, revision: 5, focus: null, overlay, selection: null, overlayStack: overlay ? [overlay] : [], work });
const action = fields => ({ kind: 'open-work', ...fields });

test('plain open work stays generic; exact, scoped options are order-independent', () => {
  assert.deepEqual(parseOpenWorkArgs(['--json']), { action: { kind: 'open', screen: 'work' }, json: true });
  assert.deepEqual(parseOpenWorkArgs(['--item', 'item:storefront:7a31c2', '--all-projects', '--section', 'queue']), { action: action({ item: 'item:storefront:7a31c2', project: null, section: 'queue' }), json: false });
  assert.deepEqual(parseOpenWorkArgs(['--tab', 'statistics']), { action: action({ tab: 'statistics' }), json: false });
  for (const [section, item] of [['working', 'run-234'], ['working', 'r2:abc'], ['finished', 'storefront:7a31c2'], ['queue', 'look:storefront'], ['queue', 'discover'], ['workload', 'dailyTokens'], ['hold', 'hours'], ['allowance', at]]) {
    assert.deepEqual(parseOpenWorkArgs(['--section', section, '--item', item]).action, action({ section, item }));
  }
});

test('reject duplicates, incompatible flags and selectors, noncanonical timestamp and unreviewed fields', () => {
  for (const words of [
    ['--tab', 'numbers'], ['--tab', 'reviews', '--section', 'queue'], ['--project', 'Storefront'], ['--project', 'storefront\n'], ['--all-projects', '--project', 'storefront'], ['--tab', 'work', '--tab', 'work'], ['--section', 'working', '--section', 'queue'], ['--all-projects', '--all-projects'], ['--json', '--json'], ['--project'], ['--item', 'run-1'], ['--section', 'queue', '--item', 'storefront'], ['--section', 'finished', '--item', '7a31c2'], ['--section', 'queue', '--project', 'alpha', '--item', 'look:beta'], ['--section', 'working', '--item', at], ['--section', 'allowance'], ['--section', 'allowance', '--item', '2026-02-30T00:00:00.000Z'], ['--section', 'allowance', '--item', '2026-07-18T20:30:00Z'], ['--section', 'workload', '--item', 'Daily Tokens'], ['--section', 'hold', '--item', at], ['--section', 'queue', '--item', 'look:a\n'], ['--section', 'queue', '--accept'],
  ]) assert.throws(() => parseOpenWorkArgs(words), /Invalid open work/);
  for (const bad of [action({}), action({ section: 'allowance', item: at, grant: true }), action({ section: 'queue', item: 'look:a', label: 'a' }), action({ tab: undefined }), action({ section: 'queue', item: { key: 'look:a' } })]) assert.equal(isUiDriveWorkAction(bad), false);
});

test('private Work view reports exact destination and sole expected overlay, no extra fields', () => {
  const a = action({ section: 'queue', project: null, item: 'item:storefront:7a31c2' });
  const v = view({ tab: 'work', project: null, section: 'queue', item: a.item }, 'detail-queue');
  assert.equal(isUiDriveWorkView(v), true);
  assert.deepEqual(projectWorkWindowView(a, v, 'secret-token'), v);
  for (const bad of [
    { ...v, overlayStack: ['detail-queue', 'dialog'] }, { ...v, overlay: 'dialog' }, { ...v, overlayStack: [] }, { ...v, overlay: null, overlayStack: [] }, { ...v, visible: false }, { ...v, selectedEntity: { kind: 'project', id: 'storefront' } }, { ...v, selection: a.item }, { ...v, controls: [] }, { ...v, work: { ...v.work, title: 'secret' } }, { ...v, work: { ...v.work, project: 'storefront' } }, { ...v, work: { ...v.work, item: 'item:storefront:7a31c3' } }, { ...v, work: { tab: 'work', project: null, section: 'queue' } },
  ]) assert.throws(() => projectWorkWindowView(a, bad), /Invalid UI Work receipt/);
  for (const generic of [{ kind: 'open', screen: 'work' }, { kind: 'state' }, { kind: 'read' }, { kind: 'click', ref: 'queue' }]) assert.throws(() => projectWorkWindowView(generic, v), /Invalid UI Work receipt/);
  assert.throws(() => projectWorkWindowView(a, v, 'storefront'), /Invalid UI Work receipt/);
});

test('omitted work project may report mounted filter; explicit all or named project must match', () => {
  const r = { tab: 'work', project: 'alpha' };
  assert.equal(matchesWorkReceipt(action({ tab: 'work' }), r), true);
  assert.equal(matchesWorkReceipt(action({ project: null }), r), false);
  assert.equal(matchesWorkReceipt(action({ project: 'beta' }), r), false);
  assert.equal(matchesWorkReceipt(action({ tab: 'work' }), { tab: 'work' }), false);
  assert.equal(matchesWorkReceipt(action({ tab: 'reviews' }), { tab: 'reviews' }), true);
  assert.equal(matchesWorkReceipt(action({ tab: 'reviews' }), { tab: 'reviews', project: null }), false);
});

test('hold resolves only a reviewed workload row and allowance never falls back', () => {
  const hold = action({ section: 'hold' });
  const r = { tab: 'work', project: null, section: 'hold', item: 'dailyTokens' };
  assert.deepEqual(projectWorkWindowView(hold, view(r, 'detail-workload')).work, r);
  assert.equal(matchesWorkReceipt(action({ section: 'hold', item: 'hours' }), r), false);
  assert.equal(matchesWorkReceipt(hold, { ...r, item: undefined }), false);
  assert.equal(matchesWorkReceipt(hold, { ...r, item: at }), false);
  const receipt = { tab: 'work', project: null, section: 'allowance', item: at };
  const allowance = action({ section: 'allowance', item: at });
  assert.deepEqual(projectWorkWindowView(allowance, view(receipt)).work, receipt);
  assert.equal(matchesWorkReceipt(allowance, { ...receipt, item: '2026-07-18T20:30:00.001Z' }), false);
  assert.throws(() => projectWorkWindowView(allowance, view(r, 'detail-workload')), /Invalid UI Work receipt/);
});
