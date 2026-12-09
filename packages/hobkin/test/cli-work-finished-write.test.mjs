import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HobkinApplication } from '../src/cli/application.mjs';
import { chooseProject, fileItem, readItems, readProject, setProjectPaused, updateItem, writeMode } from '../src/cli/work/store.mjs';

const head = 'a'.repeat(40);
for (const action of ['ask', 'rebase', 'done', 'decline']) for (const change of ['none', 'before', 'project', 'item', 'head', 'owner', 'hold', 'pause', 'project-hold', 'closed-head']) {
  test(`${action}: ${change} between observation and final write`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'finished-write-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeMode(root, { enabled: true });
    chooseProject(root, '/disposable/api', 'important');
    const file = key => fileItem(root, 'api', { key, kind: 'fix', title: key, brief: 'Fixture', impact: 'high', effort: 'small' }).id;
    const id = file('target');
    const unrelated = file('unrelated');
    const item = updateItem(root, 'api', id, { state: 'branch', branch: 'hobkin/target' });
    let current = true;
    const nativeIdentity = createHash('sha256').update(JSON.stringify([readProject(root, 'api'), item])).digest('hex');
    const pin = { at: item.updatedAt, nativeIdentity, head, branch: item.branch, pr: null, note: action === 'rebase' ? '' : 'Fixture note', current: () => current };
    const before = readItems(root, 'api').find(row => row.id === unrelated);
    let observations = 0;
    if (change === 'before') chooseProject(root, '/replacement/api', 'important');
    const compare = async () => {
      observations++;
      if (change === 'project') chooseProject(root, '/replacement/api', 'important');
      if (change === 'item') updateItem(root, 'api', id, { state: 'declined' });
      if (change === 'owner') current = false;
      if (change === 'hold') writeMode(root, { enabled: false });
      if (change === 'pause') writeMode(root, { pausedAt: new Date().toISOString() });
      if (change === 'project-hold') setProjectPaused(root, 'api', true);
      return { head: change === 'head' ? 'b'.repeat(40) : head, status: change === 'closed-head' ? 'closed' : 'pending' };
    };
    const sinks = { tick: 0, handOff: 0, refresh: 0, card: 0 };
    const app = Object.assign(Object.create(HobkinApplication.prototype), {
      runtime: { directory: root }, now: Date.now,
      director: { tick: async () => { sinks.tick++; } },
      refresh: async () => { sinks.refresh++; }, moods: { react: () => { sinks.card++; } },
      handOff: () => { sinks.handOff++; },
    });
    const effect = app.workAction(action === 'rebase' ? 'ask' : action, 'api', id, pin, { exactCompare: compare });
    if (change === 'none') await effect;
    else await assert.rejects(effect, /Nothing was done/);
    assert.equal(observations, change === 'before' ? 0 : 1);
    assert.deepEqual(sinks, change === 'none' ? { tick: 1, handOff: 0, refresh: 1, card: 1 } : { tick: 0, handOff: 0, refresh: 0, card: 0 });
    const target = readItems(root, 'api').find(row => row.id === id);
    assert.equal(target.state, change === 'none' ? { ask: 'open', rebase: 'open', done: 'done', decline: 'declined' }[action] : change === 'item' ? 'declined' : 'branch');
    assert.deepEqual(readItems(root, 'api').find(row => row.id === unrelated), before);
  });
}
