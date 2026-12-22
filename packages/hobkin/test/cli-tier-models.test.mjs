import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { namedTierModel, tierModels } from '../src/cli/agent-choices/models.mjs';
import { TierLists } from '../src/cli/agent-choices/tier-lists.mjs';
import { updateTiers } from '../src/cli/settings.mjs';
import { teamsSettingsFile, teamsTiers, writeTeamsTiers } from '../src/cli/teams-tiers.mjs';

const place = t => {
  const folder = mkdtempSync(join(tmpdir(), 'hobkin-tier-models-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};
const profile = (kind, ...args) => ({ kind, args });

function homes(t, { teams = {}, config = {}, client = {} } = {}) {
  const root = place(t);
  const home = place(t);
  initialize(root, { cwd: root });
  atomicJson(join(root, 'config.json'), {
    ...loadConfig(root),
    main: { cwd: root, model: 'openai-codex/gpt-6.3-astra', effort: 'medium' },
    background: { harness: 'pi', model: 'openai-codex/gpt-6-luna', effort: 'low' },
    tiers: { mid: { model: 'openai-codex/gpt-6.2-sol', effort: 'medium' } },
    ...config,
  });
  atomicJson(teamsSettingsFile(home), teams);
  for (const [name, settings] of Object.entries(client)) atomicJson(join(root, 'client', `${name}.json`), settings);
  return { root, home };
}
const names = models => models.map(model => model.name);

const teams = {
  tiers: {
    mid: [{ model: 'openai-codex/gpt-6.2-sol', thinking: 'medium' }, { harness: 'sonnet' }, { harness: 'carbon' }, { model: 'private/api-large', thinking: 'high', name: 'large' }],
  },
  externalHarnesses: {
    sonnet: profile('claude', '--model', 'sonnet', '--effort', 'medium', '--permission-mode', 'auto'),
    carbon: profile('agy', '--model=gemini-4-carbon', '--effort', 'high'),
  },
};

test('a tier holds its own model first, then the ones pi-extended-teams lists for it, by the same short names', t => {
  const place = homes(t, { teams });
  assert.deepEqual(tierModels({ ...place, tier: 'mid' }), [
    { name: 'sol', engine: 'pi', model: 'openai-codex/gpt-6.2-sol', effort: 'medium', id: 'openai-codex/gpt-6.2-sol', subscription: 'openai', own: true },
    { name: 'sonnet', engine: 'claude', model: 'sonnet', effort: 'medium', id: 'claude/sonnet', subscription: 'claude', own: false },
    { name: 'carbon', engine: 'antigravity', model: 'gemini-4-carbon', effort: 'high', id: 'agy/gemini-4-carbon', subscription: 'gemini', own: false },
    { name: 'large', engine: 'pi', model: 'private/api-large', effort: 'high', id: 'private/api-large', subscription: null, own: false },
  ]);
  assert.deepEqual(names(tierModels({ ...place, tier: 'high' })), ['astra'], 'a tier teams does not list has its own model alone');
});

test('the tier\'s own model is hobkin\'s, also when teams still lists an older one first or a provider runs the whole tier', t => {
  const stale = homes(t, { teams, config: { tiers: { mid: { model: 'openai-codex/gpt-7-sol', effort: 'high' } } } });
  const [own, older] = tierModels({ ...stale, tier: 'mid' });
  assert.deepEqual([own.name, own.model, own.own], ['sol', 'openai-codex/gpt-7-sol', true]);
  assert.deepEqual([older.name, older.own], ['gpt-6.2-sol', false]);

  const onClaude = homes(t, { teams, client: { 'claude-code': { tiers: { mid: { model: 'opus', effort: 'high' } } } } });
  assert.deepEqual(names(tierModels({ ...onClaude, tier: 'mid' })), ['opus', 'sol', 'sonnet', 'carbon', 'large']);

  const allOnGemini = homes(t, { client: { antigravity: { enabled: true, model: 'gemini-4-neon', effort: 'tier' } } });
  assert.deepEqual(tierModels({ ...allOnGemini, tier: 'mid' }).map(({ name, engine, own }) => [name, engine, own]), [['neon', 'antigravity', true]]);
});

test('what hobkin cannot start exactly as written is left out, and a broken file costs only the extra models', t => {
  const odd = homes(t, { teams: {
    tiers: { mid: [{ harness: 'gone' }, { harness: 'codex' }, { harness: 'dated' }, { model: 'no-provider', thinking: 'low' }, { model: 'a/b', thinking: 'loud' }, null, 'sol', { harness: 'plain' }] },
    externalHarnesses: { codex: profile('codex', '--model', 'x'), dated: profile('claude', '--model', 'claude-opus-5-5'), plain: profile('claude', '--model', 'haiku') },
  } });
  assert.deepEqual(tierModels({ ...odd, tier: 'mid' }).map(({ name, effort }) => [name, effort]), [['sol', 'medium'], ['haiku', 'medium']]);

  const broken = homes(t, { teams: [] });
  assert.deepEqual(names(tierModels({ ...broken, tier: 'mid' })), ['sol']);
  assert.deepEqual(names(tierModels({ root: broken.root, home: undefined, tier: 'mid' })), ['sol'], 'a home of its own never reads the person\'s settings');
});

test('a model is chosen by its name in the tier, and an unknown one says which there are', t => {
  const place = homes(t, { teams });
  assert.equal(namedTierModel({ ...place, tier: 'mid', name: 'Carbon' }).model, 'gemini-4-carbon');
  assert.throws(() => namedTierModel({ ...place, tier: 'mid', name: 'opus' }), /The mid tier has no model named "opus"\. It has sol, sonnet, carbon, large\./);
});

const readTeams = home => JSON.parse(readFileSync(teamsSettingsFile(home), 'utf8'));
const pi = (model, effort) => ({ engine: 'pi', model, effort });
const claude = (model, effort) => ({ engine: 'claude', model, effort });
const agy = (model, effort) => ({ engine: 'antigravity', model, effort });
const sol = { model: 'openai-codex/gpt-6.2-sol', thinking: 'medium' };
const modelRuntime = { getModel: (provider, id) => (provider === 'private' ? { provider, id, reasoning: true } : undefined) };
const antigravityModels = async () => [{ id: 'gemini-4-neon', name: 'Neon', explicitEfforts: ['high', 'xhigh'] }];

test('the models saved for a tier become its list, after its own, and what the user wrote stays as written', async t => {
  const custom = { harness: 'mine' };
  const { root, home } = homes(t, { teams: { theme: 'kept', tiers: { mid: [sol, { harness: 'sonnet' }, custom] }, externalHarnesses: { ...teams.externalHarnesses, mine: profile('opencode', '--model', 'x') } } });
  const save = models => updateTiers(root, { models }, { teamsHome: home, modelRuntime, antigravityModels });
  const saved = await save({ mid: [agy('gemini-4-neon', 'xhigh'), claude('sonnet', 'medium'), pi('private/large', 'high')], high: [claude('opus', 'high')] });
  assert.deepEqual(saved.models.mid.map(({ name, engine }) => [name, engine]), [['neon', 'antigravity'], ['sonnet', 'claude'], ['large', 'pi']]);
  assert.deepEqual(saved.models.high, [{ name: 'opus', ...claude('opus', 'high') }]);
  const written = readTeams(home);
  assert.equal(written.theme, 'kept');
  assert.deepEqual(written.tiers.mid, [sol, { harness: 'hobkin-tier-agy-gemini-4-neon-xhigh' }, { harness: 'sonnet' }, { model: 'private/large', thinking: 'high' }, custom]);
  assert.deepEqual(written.tiers.high, [{ model: 'openai-codex/gpt-6.3-astra', thinking: 'medium' }, { harness: 'hobkin-tier-claude-opus-high' }]);
  assert.deepEqual(written.externalHarnesses['hobkin-tier-agy-gemini-4-neon-xhigh'], profile('agy', '--model', 'gemini-4-neon', '--effort', 'xhigh'));
  assert.deepEqual(written.externalHarnesses['hobkin-tier-claude-opus-high'], profile('claude', '--model', 'opus', '--effort', 'high', '--permission-mode', 'auto'));

  // The slots pi-extended-teams had before its lists are reconciled by their own code, which must not clear a list's profile.
  writeTeamsTiers(teamsSettingsFile(home), teamsTiers(loadConfig(root)));
  assert.ok(readTeams(home).externalHarnesses['hobkin-tier-claude-opus-high']);

  const fewer = await save({ mid: [], high: [] });
  assert.deepEqual([fewer.models.mid, fewer.models.high], [[], []]);
  const cleared = readTeams(home);
  assert.deepEqual(cleared.tiers.mid, [sol, custom]);
  assert.deepEqual(Object.keys(cleared.externalHarnesses).sort(), ['carbon', 'mine', 'sonnet'], 'only hobkin\'s own profiles are cleared');
});

test('a model that cannot run is refused before anything is saved, and one already offered stays without a catalog', async t => {
  const { root, home } = homes(t, { teams });
  const before = readFileSync(teamsSettingsFile(home), 'utf8');
  const config = readFileSync(join(root, 'config.json'), 'utf8');
  const save = (models, more = {}) => updateTiers(root, { tiers: { fast: null }, models }, { teamsHome: home, modelRuntime, antigravityModels, ...more });
  for (const [binding, reason] of [
    [pi('private2/large', 'high'), /not installed/], [claude('other', 'high'), /cannot offer/], [agy('gemini-4-neon', 'low'), /live Antigravity catalog/],
    [agy('gemini-9', 'high'), /live Antigravity catalog/], [{ engine: 'shell', model: 'x', effort: 'high' }, /cannot offer a model on shell/],
  ]) await assert.rejects(save({ mid: [binding] }), reason);
  await assert.rejects(save({ mid: Array(13).fill(claude('opus', 'high')) }), /at most 12/);
  await assert.rejects(save({ mid: [] }, { teamsHome: undefined }), /no pi-extended-teams settings/);
  assert.equal(readFileSync(teamsSettingsFile(home), 'utf8'), before);
  assert.equal(readFileSync(join(root, 'config.json'), 'utf8'), config);

  const kept = await save({ mid: [agy('gemini-4-carbon', 'high')] }, { antigravityModels: undefined });
  assert.deepEqual(kept.models.mid.map(({ name }) => name), ['carbon']);

  atomicJson(teamsSettingsFile(home), { tiers: [] });
  await assert.rejects(save({ mid: [] }), /has tiers that is not an object/);
});

test('while hobkin runs, the first model of a list stays the tier\'s own', t => {
  const { root, home } = homes(t, { teams });
  const lists = new TierLists({ root, home });
  const setMid = (model, effort) => {
    const config = loadConfig(root);
    atomicJson(join(root, 'config.json'), { ...config, tiers: { ...config.tiers, mid: { model, effort } } });
    lists.tick();
    return readTeams(home).tiers.mid;
  };
  const written = readFileSync(teamsSettingsFile(home), 'utf8');
  lists.tick();
  assert.equal(readFileSync(teamsSettingsFile(home), 'utf8'), written, 'nothing changed, so nothing is written');

  const large = teams.tiers.mid[3];
  const [, sonnet, carbon] = teams.tiers.mid;
  assert.deepEqual(setMid('openai-codex/gpt-7-sol', 'high'), [{ model: 'openai-codex/gpt-7-sol', thinking: 'high' }, sonnet, carbon, large], 'another model takes its place');
  assert.deepEqual(setMid('private/api-large', 'high'), [large, sonnet, carbon, { model: 'openai-codex/gpt-7-sol', thinking: 'high' }], 'one from the list trades places with it');

  // The whole tier goes to Claude Code from hobkin's settings.
  atomicJson(join(root, 'client', 'claude-code.json'), { tiers: { mid: { model: 'sonnet', effort: 'medium' } } });
  lists.tick();
  assert.deepEqual(readTeams(home).tiers.mid, [sonnet, large, carbon, { model: 'openai-codex/gpt-7-sol', thinking: 'high' }]);

  // A tier without a list keeps having none.
  const config = loadConfig(root);
  atomicJson(join(root, 'config.json'), { ...config, tiers: { ...config.tiers, high: { model: 'private/api-large', effort: 'high' } } });
  lists.tick();
  assert.equal(readTeams(home).tiers.high, undefined);
});

test('a list that could not be written follows once its file can be read again', t => {
  const { root, home } = homes(t, { teams });
  const lists = new TierLists({ root, home });
  lists.tick();
  writeFileSync(teamsSettingsFile(home), '{ broken');
  const config = loadConfig(root);
  atomicJson(join(root, 'config.json'), { ...config, tiers: { mid: { model: 'openai-codex/gpt-7-sol', effort: 'high' } } });
  lists.tick();
  assert.equal(readFileSync(teamsSettingsFile(home), 'utf8'), '{ broken');
  atomicJson(teamsSettingsFile(home), teams);
  lists.tick();
  assert.deepEqual(readTeams(home).tiers.mid[0], { model: 'openai-codex/gpt-7-sol', thinking: 'high' });
});
