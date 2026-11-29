import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { offlineVerifier } from '../src/cli/work/offline-readiness.mjs';
import { paths, updateItem, writeMode } from '../src/cli/work/store.mjs';
import { holdProject, readinessOf, recordReadiness, setYolo } from '../src/cli/work/yolo.mjs';
import { commit, git, withOrigin, writeJson } from './helpers/work-fixture.mjs';
import { readinessItem, workspace } from './helpers/yolo-fixture.mjs';

function setup(t) {
  const slug = 'hobkin-app';
  const { root, base, checkouts } = workspace(t, [slug]);
  const projectPath = checkouts[slug];
  withOrigin(base, projectPath);
  setYolo(root, { on: true });
  const { id: item } = readinessItem({ root }, slug);
  writeMode(root, { enabled: false });
  const head = git(projectPath, 'rev-parse', 'main');
  const seat = { home: root, epoch: 'test', app: { runtime: { directory: root } } };
  let current = seat;
  const proof = { tests: 'suite fixture', models: 'model fixture', rollback: 'rollback fixture' };
  const verifier = (check = async () => proof) => offlineVerifier({ checkout: projectPath, owner: () => current, check });
  return { root, slug, item, head, projectPath, verifier, proof, loseOwner: () => { current = null; } };
}

test('unsigned offline evidence and ordinary worker reports cannot make an open item ready', t => {
  const { root, slug, item, head, projectPath, proof } = setup(t);
  writeJson(join(paths(root, slug).directory, 'offline-readiness.json'), { item, head, projectPath, ...proof });
  assert.equal(readinessOf(root, slug).ready, false);
  assert.throws(() => recordReadiness(root, slug, proof), /Only the run/);
});

for (const change of ['head', 'item', 'owner', 'regression']) {
  test(`a change of ${change} invalidates an offline check during verification and after publication`, async t => {
    for (const during of [true, false]) {
      const { root, slug, item, projectPath, verifier, loseOwner, proof } = setup(t);
      const mutate = () => {
        switch (change) {
          case 'head': return commit(projectPath, 'changed', 'moved main');
          case 'item': return updateItem(root, slug, item, { state: 'doing' });
          case 'owner': return loseOwner();
          case 'regression': return holdProject(root, slug, { item, title: 'Regression' });
        }
      };
      const run = verifier(async () => { if (during) mutate(); return proof; });
      if (during) await assert.rejects(run(slug));
      else {
        await run(slug);
        const view = readinessOf(root, slug);
        assert.equal(view.ready, true);
        assert.equal(view.parts.models.line, proof.models);
        assert.notEqual(view.parts.deploy.state, 'done');
        mutate();
      }
      assert.equal(readinessOf(root, slug).ready, false);
    }
  });
}

test('work must be off and a failed rehearsal issues no evidence', async t => {
  const { root, slug, verifier } = setup(t);
  const run = verifier(async () => { throw Error('prior could not recover work'); });
  writeMode(root, { enabled: true });
  await assert.rejects(run(slug), /Work off/);
  writeMode(root, { enabled: false });
  await assert.rejects(run(slug), /could not recover/);
  assert.equal(readinessOf(root, slug).ready, false);
});
