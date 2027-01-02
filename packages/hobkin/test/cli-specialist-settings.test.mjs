import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { namedSpecialtyModel } from '../src/cli/agent-choices/models.mjs';
import { readTiers, updateTiers } from '../src/cli/settings.mjs';
import { teamsSettingsFile, teamsTiers, writeTeamsTiers } from '../src/cli/teams-tiers.mjs';

const pi = { engine: 'pi', model: 'my/strong', effort: 'high' };
const neon = { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' };
const opus = { engine: 'claude', model: 'opus', effort: 'high' };
const team = {
  mode: 'specialists', balance: true,
  roles: [
    { id: 'lead', label: 'Team lead', models: [pi] },
    { id: 'coding', label: 'Coding', models: [neon, pi, { ...pi, model: 'other/strong' }] },
    { id: 'icons', label: 'Icons', models: [opus, neon] },
  ],
};
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'specialty-settings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root });
  const file = teamsSettingsFile(root);
  const previous = { tiers: { high: [{ model: 'my/strong', thinking: 'medium' }] }, favoriteModels: { 'read-patch': { harness: 'personal' } }, externalHarnesses: { personal: { kind: 'claude', args: ['--model', 'haiku'] } }, extra: true };
  atomicJson(file, previous);
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  let catalogs = 0;
  const options = {
    teamsHome: root, specialistsSupported: true, agySupported: true,
    modelRuntime: { getModel: (provider, id) => id === 'strong' ? { provider, id, reasoning: true } : undefined },
    antigravityModels: async () => { catalogs++; return [{ id: neon.model, explicitEfforts: ['xhigh'] }]; },
  };
  return { root, file, previous, read, catalogs: () => catalogs, save: (specialists, extra) => updateTiers(root, { specialists }, { ...options, ...extra }), options };
}

test('one native list for all depths, unique choices, exact levels, no change to the four tiers or main chat', async t => {
  const { read, previous, save, catalogs, root } = fixture(t);
  const config = readFileSync(join(root, 'config.json'), 'utf8');
  const saved = await save(team);
  assert.deepEqual(saved.specialists, team);
  assert.equal(catalogs(), 1);
  const settings = read();
  assert.deepEqual(settings.tiers, previous.tiers);
  assert.deepEqual(settings.favoriteModels, previous.favoriteModels);
  assert.deepEqual(settings.externalHarnesses.personal, previous.externalHarnesses.personal);
  assert.equal(settings.extra, true);
  const [lead, coding, icons] = settings.specialists.roles;
  assert.deepEqual(lead.models, [{ model: 'my/strong', thinking: 'high', name: 'strong' }]);
  assert.deepEqual(coding.models.map(model => model.name), ['neon', 'strong', 'strong-2']);
  assert.equal(coding.models[0].harness, icons.models[1].harness);
  assert.deepEqual(settings.externalHarnesses[coding.models[0].harness], { kind: 'agy', args: ['--model', neon.model, '--effort', 'xhigh'] });
  assert.deepEqual(settings.externalHarnesses[icons.models[0].harness].args.slice(0, 4), ['--model', 'opus', '--effort', 'high']);
  const off = { ...team, mode: 'tiers' };
  assert.deepEqual((await save(off, { specialistsSupported: false, agySupported: false })).specialists, off);
  assert.equal(catalogs(), 1, 'disabling needs no live catalog');
  assert.deepEqual((await save(team)).specialists, team);
  assert.equal(readFileSync(join(root, 'config.json'), 'utf8'), config);
});

test('managed Antigravity effort never becomes a synthetic level or the account default model', async t => {
  const { save, read, root } = fixture(t);
  const model = 'gemini-pro-orchestrator';
  const managed = { ...team, roles: [team.roles[0], { id: 'research', label: 'Research', models: [{ ...neon, model, effort: 'default' }] }] };
  const saved = await save(managed, { antigravityModels: async () => [{ id: model, efforts: [] }] });
  assert.deepEqual(saved.specialists, managed);
  const settings = read();
  const entry = settings.specialists.roles[1].models[0];
  assert.deepEqual(settings.externalHarnesses[entry.harness].args, ['--model', model]);
  assert.equal(entry.managedEffort, true);
  assert.equal(namedSpecialtyModel({ home: root, specialty: 'research' }).effort, 'default');
});

test('specialty pins never inherit a user profile fallback, conflicting flag or assumed effort', async t => {
  const { save, root, previous, file, read } = fixture(t);
  const profiles = {
    fallback: { kind: 'claude', args: ['--model', 'opus', '--effort', 'high'], nativeFallback: true },
    alternate: { kind: 'claude', args: ['--model', 'opus', '--effort', 'high', '--fallback-model=haiku'] },
    implicit: { kind: 'claude', args: ['--model', 'opus'] },
    duplicate: { kind: 'claude', args: ['--model', 'opus', '--effort', 'high', '--effort=low'] },
    noncanonical: { kind: 'agy', args: ['--model=gemini-4-neon', '--effort=xhigh'] },
  };
  atomicJson(file, { ...previous, externalHarnesses: profiles });
  const design = { id: 'design', label: 'Design', models: [opus, { ...opus, model: 'sonnet', effort: 'medium' }, neon] };
  const requested = { ...team, roles: [team.roles[0], design] };
  assert.deepEqual((await save(requested)).specialists, requested);
  const settings = read();
  const entries = settings.specialists.roles[1].models;
  for (const entry of entries) assert.equal(Object.hasOwn(profiles, entry.harness), false);
  for (const [name, profile] of Object.entries(profiles)) assert.deepEqual(settings.externalHarnesses[name], profile);
  for (const name of Object.keys(profiles)) {
    entries[0].harness = name;
    atomicJson(file, settings);
    assert.throws(() => namedSpecialtyModel({ home: root, specialty: 'design' }), /unavailable|usable|specialty/);
  }
});

test('tier model and favorite reconciliation preserve retained specialty profiles; removal collects only owned ones', async t => {
  const { file, read, previous, save, root, options } = fixture(t);
  await save(team);
  await updateTiers(root, { models: { fast: [pi] } }, options);
  writeTeamsTiers(file, teamsTiers(loadConfig(root)));
  assert.deepEqual(readTiers(root, root).specialists, team);
  await save({ ...team, roles: team.roles.slice(0, 1) });
  assert.deepEqual(read().externalHarnesses, previous.externalHarnesses);
});

test('fail before writing on old packages, unsupported effort, duplicate role or model, invalid lead, or a concurrent edit', async t => {
  const { file, read, previous, save } = fixture(t);
  const change = models => ({ ...team, roles: [team.roles[0], { ...team.roles[1], models }] });
  for (const invalid of [change([neon, { ...neon, effort: 'high' }]), change([pi, pi]), change([{ ...pi, model: 'no/missing' }]), change([]), { ...team, roles: [team.roles[0], team.roles[0]] }, { ...team, roles: [{ ...team.roles[0], models: [neon] }] }, { ...team, roles: team.roles.slice(1) }]) {
    await assert.rejects(save(invalid));
  }
  await assert.rejects(save(team, { specialistsSupported: false }), /update|pi-extended-teams/i);
  await assert.rejects(save(team, { agySupported: false }), /Antigravity/);
  assert.deepEqual(read(), previous);
  const changed = { ...previous, another: true };
  await assert.rejects(save(team, { antigravityModels: async () => {
    atomicJson(file, changed);
    return [{ id: neon.model, explicitEfforts: ['xhigh'] }];
  } }), /changed|stale/i);
  assert.deepEqual(read(), changed);
});
