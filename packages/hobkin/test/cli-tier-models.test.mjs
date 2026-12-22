import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { namedTierModel, tierModels } from '../src/cli/agent-choices/models.mjs';
import { teamsSettingsFile } from '../src/cli/teams-tiers.mjs';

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
