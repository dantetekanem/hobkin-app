import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULE_DEFAULTS } from '../../packages/hobkin/src/cli/work/yolo-rules.mjs';
import { compare } from './replay.mjs';

const head = 'a'.repeat(40), at = '2026-11-28T12:00:00.000Z';
const key = { at, head, project: 'example', item: 'abc123' };
const url = 'https://github.com/example/project/pull/1', branch = 'hobkin/example';
function sample() {
  const scores = Object.fromEntries(['coverage','proof','safety','visibility','rollback'].map(k => [k, { score: 9, evidence: 'Synthetic test.' }]));
  const asked = {
    observation: key, yolo: { on: true }, on: true, project: { slug: key.project, paused: false }, readiness: { ready: true, brokenModels: [] }, landable: true,
    rules: { ...RULE_DEFAULTS, mergePulls: true }, proof: null, ownReadiness: false, unmodeled: [], models: [], row: { slug: key.project, item: key.item, holds: false },
    item: { id: key.item, yoloPull: null, kind: 'fix', state: 'pr', pr: url, branch, launch: { undo: 'revert' }, review: { by: 'change-review', at, kind: 'bug-fix', scores, head } },
    unit: { kind: 'pr', url, branch, sha: head, headHere: true, draft: false, conflict: false, review: 'APPROVED', ci: 'passing', area: 'scripts', paths: ['scripts/x'], size: { files: 1, additions: 2, deletions: 0 }, deletedTests: [] },
  };
  const host = { ...key, defaultBranch: 'main', user: 'author',
    view: { url, state: 'OPEN', isDraft: false, headRefName: branch, baseRefName: 'main', headRefOid: head, isCrossRepository: false, author: { login: 'author' }, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED', statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS' }] },
    branch: { name: 'main', protected: false, protection: { enabled: false, required_status_checks: { enforcement_level: 'off', contexts: [], checks: [] } } },
    rules: { error: { code: 1, stdout: JSON.stringify([{ status: '403', message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' }]) } },
    queue: { data: { repository: { pullRequest: { isMergeQueueEnabled: false, isInMergeQueue: false } } } }, required: [],
  };
  return { ...key, holds: [], capture: { ...key, asked, host, pass: { ...key, mode: { enabled: true, pausedAt: null, usagePause: null, subscriptionPause: null }, priorMergeHeads: [] } } };
}
const states = async row => { const { current, proposed } = await compare(row); return [current.state, proposed.state]; };
test('only a corroborated plan denial changes a fully evidenced decision', async () => {
  assert.deepEqual(await states(sample()), ['hold','eligible']);
  const readable = sample(); readable.capture.host.rules = { pages: [[]] };
  assert.deepEqual(await states(readable), ['eligible','eligible']);
});
test('retains independent policy and host holds', async () => {
  for (const change of [c => c.asked.yolo.on = false, c => c.asked.on = false, c => c.asked.rules.mergePulls = false,
    c => c.asked.item.review.scores.safety.score = 7, c => c.asked.readiness.ready = false, c => c.asked.unit.paths = ['config/secrets.yml'],
    c => c.pass.priorMergeHeads.push(head), c => c.asked.item.yoloPull = { head, tried: true }, c => c.host.view.reviewDecision = 'REVIEW_REQUIRED',
    c => c.host.view.headRefOid = 'b'.repeat(40), c => c.host.view.statusCheckRollup = [],
    c => c.host.view.statusCheckRollup[0].conclusion = 'SKIPPED', c => c.host.required.push({ name: 'lint', bucket: 'pass' }),
    c => c.host.queue.data.repository.pullRequest.isInMergeQueue = true]) {
    const r = sample(); change(r.capture); assert.deepEqual(await states(r), ['hold','hold'], String(change));
  }
});
test('ambiguous denials and incomplete, mismatched or later evidence never unlock a merge', async () => {
  for (const change of [c => c.host.rules.error.stdout = '[{"status":"403","message":"Forbidden"}]', c => c.host.rules.error.killed = true,
    c => c.host.branch.protected = true, c => delete c.host.branch.protection.enabled, c => delete c.host.required,
    c => c.host.at = '2026-11-29T00:00:00Z', c => c.host.item = 'other', c => delete c.pass.priorMergeHeads,
    c => delete c.asked.unmodeled, c => delete c.host.view.reviewDecision, c => delete c.asked.unit.size.files]) {
    const r = sample(); change(r.capture); assert.ok(!(await states(r)).includes('eligible'), String(change));
  }
});
test('invalid settings, stale or unbound facts are unknown', async () => {
  for (const change of [c => c.asked.rules.floorSafety = null, c => c.asked.row.item = 'another',
    c => c.asked.project.slug = 'another', c => c.asked.item.review.at = '2026-11-29T00:00:00Z',
    c => c.host.rules.pages = [[{type: 'merge_queue'}]], c => delete c.asked.observation,
    c => c.pass.at = '2026-11-29T00:00:00Z', c => delete c.asked.item.yoloPull, c => c.asked.item.review.scores.safety = null]) {
    const row = sample(); change(row.capture);
    assert.equal((await compare(row)).proposed.state, 'unknown', String(change));
  }
});
test('partial archive observations retain known holds; unknown is not a hold or a pass by inference', async () => {
  assert.deepEqual(await states({ ...key, holds: ['automatic PR merges are off'] }), ['hold','hold']);
  assert.deepEqual(await states({ ...key, holds: [] }), ['unknown','unknown']);
  assert.deepEqual(await states({ ...key, holds: [], recordedRulesHold: "hobkin cannot list this branch's required checks, and merging on GitHub's own state alone is turned off" }), ['hold','unknown']);
});
