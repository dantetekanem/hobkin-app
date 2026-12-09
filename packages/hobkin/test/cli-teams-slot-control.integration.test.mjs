import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { readGuardedTiers, updateTiers } from '../src/cli/settings.mjs';
import { teamsProjectionVersion, teamsSettingsFile, writeTeamsTiers } from '../src/cli/teams-tiers.mjs';
import { parseTeamsSlotArgs, runTeamsSlotRequest } from '../src/cli/teams-slot-control.mjs';

const request = text => parseTeamsSlotArgs(text.split(' ')).request;
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'hobkin-guarded-teams-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'hobkin');
  initialize(root, { cwd: home });
  const configFile = join(root, 'config.json');
  const teamsFile = teamsSettingsFile(home);
  const config = loadConfig(root);
  atomicJson(configFile, { ...config, main: { ...config.main, model: 'fixture/chat', effort: 'medium' }, background: { ...config.background, model: 'fixture/checks', effort: 'low' } });
  const external = { kind: 'claude', args: ['--model', 'personal'] };
  atomicJson(teamsFile, { favoriteModels: { 'read-collect': { harness: 'personal', thinking: 'low' }, 'write-patch': { model: 'fixture/other', thinking: 'medium' } }, externalHarnesses: { personal: external } });
  const readTiers = () => readGuardedTiers(root, home);
  let beforeWrite;
  return {
    root, home, configFile, teamsFile, external,
    before(fn) { beforeWrite = fn; },
    readTiers,
    async applyGuardedTiers(change, version, check) {
      beforeWrite?.();
      return updateTiers(root, change, { teamsHome: home, guard: fresh => check(fresh, version), modelRuntime: { getModel: () => undefined } });
    },
  };
}

test('inspect shows personal profile and divergent Pi favorite without changing either file; replacing a binding keeps the profile', async t => {
  const native = fixture(t);
  const configBefore = readFileSync(native.configFile, 'utf8');
  const teamsBefore = readFileSync(native.teamsFile, 'utf8');
  const observed = await runTeamsSlotRequest(request('slots show'), native);
  assert.equal(observed.slots.fast.read.engine, 'external');
  assert.equal(observed.projection.fast.write.model, 'fixture/other');
  assert.equal(observed.projection.fast.write.matches, false);
  assert.equal(readFileSync(native.configFile, 'utf8'), configBefore);
  assert.equal(readFileSync(native.teamsFile, 'utf8'), teamsBefore);
  const saved = await runTeamsSlotRequest(request(`slots set fast read --engine claude --model haiku --effort low --version ${observed.version}`), native);
  assert.equal(saved.status, 'saved');
  assert.match(saved.externalProfile, /kept/);
  assert.equal(saved.slots.fast.write.follows, 'read');
  assert.equal(saved.slots.fast.write.runs, false);
  assert.deepEqual(JSON.parse(readFileSync(native.teamsFile, 'utf8')).externalHarnesses.personal, native.external);
});

test('even same-content rewrite of native Teams file between inspection and owner write fails stale; config untouched', async t => {
  const native = fixture(t);
  const observed = await runTeamsSlotRequest(request('slots show'), native);
  const configBefore = readFileSync(native.configFile, 'utf8');
  native.before(() => writeFileSync(native.teamsFile, readFileSync(native.teamsFile)));
  const saved = await runTeamsSlotRequest(request(`role set quick mid --version ${observed.version}`), native);
  assert.equal(saved.status, 'stale');
  assert.notEqual(saved.version, observed.version);
  assert.equal(readFileSync(native.configFile, 'utf8'), configBefore);
});

test('projection writer refuses the stale exact native file and does not overwrite an external editor', t => {
  const native = fixture(t);
  const expected = teamsProjectionVersion(native.home);
  const personalEdit = { favoriteModels: { 'read-collect': { harness: 'changed' } } };
  atomicJson(native.teamsFile, personalEdit);
  assert.deepEqual(writeTeamsTiers(native.teamsFile, { 'read-collect': { model: 'fixture/chat', thinking: 'low' } }, {}, new Set(), expected), { stale: true });
  assert.deepEqual(JSON.parse(readFileSync(native.teamsFile, 'utf8')), personalEdit);
});

test('unreadable projection prevents a slots mutation but leaves the independent review role available', async t => {
  const native = fixture(t);
  writeFileSync(native.teamsFile, '{ malformed');
  const state = await runTeamsSlotRequest(request('slots show'), native);
  assert.equal(state.projection, null);
  const unavailable = await runTeamsSlotRequest(request(`slots follow fast write --version ${state.version}`), native);
  assert.equal(unavailable.status, 'handoff');
  const changed = await runTeamsSlotRequest(request(`role set reviewer max --version ${state.version}`), native);
  assert.equal(changed.status, 'saved');
  assert.equal(changed.review.reviewer.tier, 'max');
  assert.equal(readFileSync(native.teamsFile, 'utf8'), '{ malformed');
});

test('native Pi catalog rejects unsupported model before persistence', async t => {
  const native = fixture(t);
  const observed = await runTeamsSlotRequest(request('slots show'), native);
  const configBefore = readFileSync(native.configFile, 'utf8');
  await assert.rejects(runTeamsSlotRequest(request(`slots set fast write --engine pi --model fixture/unknown --effort high --version ${observed.version}`), native), /not installed/);
  assert.equal(readFileSync(native.configFile, 'utf8'), configBefore);
});
