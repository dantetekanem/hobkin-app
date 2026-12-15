import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { HobkinApplication } from '../src/cli/application.mjs';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { clientNoticesToPost } from '../src/cli/client-notices.mjs';
import { fileVersion } from '../src/cli/file-version.mjs';
import { TeamsTiers, agyTeamsSupported, slotReports, teamsProjectionReports, teamsProjectionVersion, teamsSettingsFile, teamsTiers, teamsTiersOf, writeTeamsTiers } from '../src/cli/teams-tiers.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const place = () => mkdtempSync(join(tmpdir(), 'hobkin-teams-tiers-'));
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const config = {
  main: { cwd: '/work', model: 'anthropic/chat', effort: 'high' },
  background: { harness: 'pi', model: 'anthropic/checks', effort: 'low' },
  tiers: { mid: { model: 'openai/mid', effort: 'medium' }, max: { model: 'openai/max', effort: 'max' } },
};

test('each of hobkin\'s tiers drives the two teams tiers for the same use, with the model and level it runs on now', () => {
  assert.deepEqual(teamsTiersOf, {
    fast: { read: 'read-collect', write: 'write-patch' },
    mid: { read: 'read-review', write: 'write-feature' },
    high: { read: 'read-analyze', write: 'write-system' },
    max: { read: 'read-critical', write: 'write-critical' },
  });
  assert.deepEqual(teamsTiers(config), {
    // fast follows the checks model and high the chat's, as their jobs do.
    'read-collect': { model: 'anthropic/checks', thinking: 'low' },
    'write-patch': { model: 'anthropic/checks', thinking: 'low' },
    'read-review': { model: 'openai/mid', thinking: 'medium' },
    'write-feature': { model: 'openai/mid', thinking: 'medium' },
    'read-analyze': { model: 'anthropic/chat', thinking: 'high' },
    'write-system': { model: 'anthropic/chat', thinking: 'high' },
    'read-critical': { model: 'openai/max', thinking: 'max' },
    'write-critical': { model: 'openai/max', thinking: 'max' },
  });
});

test('a tier that follows a model Pi picks by itself names none, so its teams tiers are left as they are', () => {
  const wanted = teamsTiers({ ...config, background: { harness: 'pi', model: null, effort: 'low' } });
  const file = teamsSettingsFile(place());
  writeTeamsTiers(file, wanted);
  assert.equal('read-collect' in read(file).favoriteModels, false);
  assert.equal('write-patch' in read(file).favoriteModels, false);
  assert.deepEqual(wanted['read-review'], { model: 'openai/mid', thinking: 'medium' });
});

test('teams reads its tiers from its global settings in the user\'s home', () => {
  assert.equal(teamsSettingsFile('/home/someone'), '/home/someone/.pi/agent/pi-extended-teams/settings.json');
});

test('a missing settings file is created with the tiers alone', () => {
  const file = teamsSettingsFile(place());
  assert.deepEqual(writeTeamsTiers(file, teamsTiers(config)), { changed: true });
  assert.deepEqual(read(file), { favoriteModels: teamsTiers(config) });
});

test('a foreign harness owns its slot: writing a Pi model beside it misleads', () => {
  const file = teamsSettingsFile(place());
  mkdirSync(join(file, '..'), { recursive: true });
  const saved = {
    watchdog: { bufferSeconds: 45 },
    favoriteModels: {
      'write-critical': { harness: 'opus', model: 'old/model', thinking: 'low', note: 'kept' },
      'reading-fast': { model: 'legacy/model', thinking: 'low' },
      'read-review': null,
    },
    externalHarnesses: { opus: { command: 'claude' } },
  };
  writeFileSync(file, JSON.stringify(saved));

  const result = writeTeamsTiers(file, {
    'write-critical': { model: 'openai/max', thinking: 'max' },
    'read-review': { model: 'openai/mid', thinking: 'medium' },
  });

  assert.deepEqual(result, { changed: true });
  assert.deepEqual(read(file), {
    watchdog: { bufferSeconds: 45 },
    favoriteModels: {
      'write-critical': saved.favoriteModels['write-critical'],
      'reading-fast': { model: 'legacy/model', thinking: 'low' },
      'read-review': { model: 'openai/mid', thinking: 'medium' },
    },
    externalHarnesses: { opus: { command: 'claude' } },
  });
  assert.equal(readFileSync(file, 'utf8').endsWith('}\n'), true, 'written as teams writes it');
});

test('nothing is written when the tiers are already the same', () => {
  const file = teamsSettingsFile(place());
  writeTeamsTiers(file, teamsTiers(config));
  const before = fileVersion(file);

  assert.deepEqual(writeTeamsTiers(file, teamsTiers(config)), { changed: false });
  assert.equal(fileVersion(file), before);
  assert.deepEqual(writeTeamsTiers(teamsSettingsFile(place()), {}), { changed: false }, 'no tiers to give, no file made');
});

test('a file hobkin cannot make sense of is left alone and its problem told in plain words', () => {
  const home = place();
  const file = teamsSettingsFile(home);
  mkdirSync(join(file, '..'), { recursive: true });
  const cases = [
    ['{ "favoriteModels": ', 'is not valid JSON'],
    ['[]', 'does not hold a settings object'],
    ['{ "externalHarnesses": [] }', 'has externalHarnesses that is not an object'],
    ['{ "favoriteModels": [] }', 'has favoriteModels that is not an object'],
    ['{ "favoriteModels": { "read-collect": "fast" } }', 'has a read-collect tier that is not an object'],
  ];
  for (const [text, problem] of cases) {
    writeFileSync(file, text);
    assert.deepEqual(writeTeamsTiers(file, teamsTiers(config)), { problem });
    assert.equal(readFileSync(file, 'utf8'), text);
  }

  const folder = teamsSettingsFile(place());
  mkdirSync(folder, { recursive: true });
  assert.deepEqual(writeTeamsTiers(folder, teamsTiers(config)), { problem: 'cannot be read (EISDIR)' });
});

test('a settings file that is a link is written where it points, and stays a link', () => {
  const home = place();
  const file = teamsSettingsFile(home);
  mkdirSync(join(file, '..'), { recursive: true });
  const real = join(home, 'dotfiles-settings.json');
  writeFileSync(real, '{}');
  symlinkSync(real, file);

  assert.deepEqual(writeTeamsTiers(file, teamsTiers(config)), { changed: true });
  assert.equal(readlinkSync(file), real);
  assert.deepEqual(read(real).favoriteModels, teamsTiers(config));
});

/** A hobkin home with a chat and a checks model, and a user's home of its own for teams' settings. */
function runningHobkin() {
  const root = place();
  const home = place();
  initialize(root, { cwd: root });
  const save = change => atomicJson(join(root, 'config.json'), { ...loadConfig(root), ...change });
  save({
    main: { cwd: root, model: 'anthropic/chat', effort: 'high' },
    background: { harness: 'pi', model: 'anthropic/checks', effort: 'low' },
  });
  return { root, home, file: teamsSettingsFile(home), keeper: new TeamsTiers({ root, home }), save };
}

async function until(done, what) {
  const end = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > end) throw Error(`${what} never happened.`);
    await wait(20);
  }
}

test('while hobkin runs, its first tick writes the tiers, and each change to them writes again', () => {
  const { file, keeper, save } = runningHobkin();
  keeper.tick();
  assert.deepEqual(read(file).favoriteModels['read-collect'], { model: 'anthropic/checks', thinking: 'low' });

  save({ tiers: { fast: { model: 'openai/quick', effort: 'minimal' } } });
  keeper.tick();
  assert.deepEqual(read(file).favoriteModels['write-patch'], { model: 'openai/quick', thinking: 'minimal' });

  // A tier that follows the chat's model moves when the chat's model does.
  save({ main: { cwd: '/work', model: 'anthropic/newer', effort: 'xhigh' } });
  keeper.tick();
  assert.deepEqual(read(file).favoriteModels['write-system'], { model: 'anthropic/newer', thinking: 'xhigh' });
});

test('a tier changed in teams stays until hobkin\'s own tiers change, and nothing else of hobkin\'s settings rewrites it', () => {
  const { file, keeper, save } = runningHobkin();
  keeper.tick();
  const pickedInPi = read(file);
  pickedInPi.favoriteModels['read-review'] = { model: 'picked/in-pi', thinking: 'low' };
  writeFileSync(file, JSON.stringify(pickedInPi));

  keeper.tick();
  save({ learning: { enabled: true } });
  keeper.tick();

  assert.deepEqual(read(file).favoriteModels['read-review'], { model: 'picked/in-pi', thinking: 'low' });
});

test('a bad file is told once in Chat, left alone, and kept again once it is fixed', () => {
  const { root, file, keeper } = runningHobkin();
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, '{ broken');

  keeper.tick();
  keeper.tick();

  const told = clientNoticesToPost(root);
  assert.equal(told.length, 1);
  assert.match(told[0].line, /^hobkin cannot keep pi-extended-teams' tiers equal to its own: .*settings\.json is not valid JSON, so it was left as it is\.$/);
  assert.equal(readFileSync(file, 'utf8'), '{ broken');

  writeFileSync(file, '{}');
  keeper.tick();
  assert.deepEqual(read(file).favoriteModels['read-analyze'], { model: 'anthropic/chat', thinking: 'high' });
});

test('hobkin keeps the tiers of the home it is given from the moment it opens', async t => {
  const { root, home, file, save } = runningHobkin();
  save({
    // The chat runs on the fixture's own model, as the fake Pi does.
    main: { cwd: root, model: 'fixture/local', effort: 'medium' },
    tiers: { max: { model: 'openai/max', effort: 'max' } },
  });

  const app = await HobkinApplication.open(root, {
    createMain: fakePi(root).createMain,
    runHarness: async () => { throw Error('No agent runs in this test.'); },
    fetch: async () => { throw Error('No network in this test.'); },
    intervalMs: 3600000,
    teamsHome: home,
  });
  t.after(() => app.close());

  await until(() => fileVersion(file), 'Writing the tiers');
  assert.deepEqual(read(file).favoriteModels['read-critical'], { model: 'openai/max', thinking: 'max' });
});

test('eight slots, with read inherited by write, use profiles for the exact Claude alias and level until no slot uses them', () => {
  const home = place();
  const file = teamsSettingsFile(home);
  const mine = { kind: 'claude', args: ['--model', 'my-pinned-opus', '--effort', 'max'] };
  atomicJson(file, { favoriteModels: { 'write-critical': { harness: 'mine', thinking: 'max', note: 'keep' } }, externalHarnesses: { mine } });
  const low = { engine: 'claude', model: 'haiku', effort: 'low' };
  const high = { ...low, effort: 'high' };
  const paired = { ...config, slots: { fast: { read: low }, mid: { write: high } } };
  writeTeamsTiers(file, teamsTiers(paired));
  const saved = read(file);
  assert.equal(Object.keys(saved.favoriteModels).length, 8);
  for (const slot of ['read-collect', 'write-patch']) assert.deepEqual(saved.favoriteModels[slot], { model: 'haiku', thinking: 'low', harness: 'hobkin-haiku-low' });
  assert.equal(saved.favoriteModels['write-feature'].harness, 'hobkin-haiku-high');
  assert.deepEqual(saved.externalHarnesses, { mine, 'hobkin-haiku-low': { kind: 'claude', args: ['--model', 'haiku', '--effort', 'low'] }, 'hobkin-haiku-high': { kind: 'claude', args: ['--model', 'haiku', '--effort', 'high'] } });
  assert.deepEqual(writeTeamsTiers(file, teamsTiers(paired)), { changed: false });
  const report = slotReports(paired, home);
  assert.equal(report.fast.write.follows, 'read');
  assert.equal(report.max.write.engine, 'external');
  assert.equal(report.max.write.kind, 'claude');
  assert.equal(report.max.write.model, 'mine');
  assert.match(report.max.write.needs, /process transport.*2.8.1.*Herdr/);

  const pi = { engine: 'pi', model: 'private/api-model', effort: 'medium' };
  writeTeamsTiers(file, teamsTiers({ ...config, slots: { mid: { write: high }, max: { write: pi } } }), teamsTiers(paired), new Set(['write-critical']));
  const after = read(file);
  assert.deepEqual(after.favoriteModels['write-critical'], { model: pi.model, thinking: pi.effort, note: 'keep' });
  assert.deepEqual(after.favoriteModels['write-patch'], { model: config.background.model, thinking: config.background.effort });
  assert.deepEqual(after.externalHarnesses, { mine, 'hobkin-haiku-high': saved.externalHarnesses['hobkin-haiku-high'] });
});

test('reconciliation preserves personal profiles even when their names collide with generated names', () => {
  const file = teamsSettingsFile(place());
  const mine = { kind: 'claude', args: ['--model', 'personal'] };
  const profiles = { 'hobkin-my-custom': mine, 'hobkin-haiku-low': mine };
  atomicJson(file, { externalHarnesses: profiles });
  const paired = { ...config, slots: { fast: { read: { engine: 'claude', model: 'haiku', effort: 'low' } } } };
  writeTeamsTiers(file, teamsTiers(paired));
  const generated = read(file).favoriteModels['read-collect'].harness;
  assert.notEqual(generated, 'hobkin-haiku-low');
  assert.deepEqual(read(file).externalHarnesses[generated].args, ['--model', 'haiku', '--effort', 'low']);
  writeTeamsTiers(file, teamsTiers(config));
  assert.deepEqual(read(file).externalHarnesses, profiles);
});

test('sync preserves a personal harness under a supported legacy slot name', () => {
  const home = place();
  const file = teamsSettingsFile(home);
  atomicJson(file, { favoriteModels: { 'reading-fast': { harness: 'mine' } }, externalHarnesses: { mine: { kind: 'claude' } } });
  writeTeamsTiers(file, teamsTiers(config));
  assert.equal(slotReports(config, home).fast.read.model, 'mine');
  assert.equal(read(file).favoriteModels['read-collect'], undefined);
});

test('reset to an unnamed Pi default releases the last projected child, but not a favorite the user has since changed', () => {
  const { file, keeper, save } = runningHobkin();
  save({ background: { harness: 'pi', model: null, effort: 'low' }, slots: { fast: { read: { engine: 'pi', model: 'key/api', effort: 'off' } } } });
  keeper.tick();
  const saved = read(file);
  assert.deepEqual(saved.favoriteModels['write-patch'], { model: 'key/api', thinking: 'off' });
  saved.favoriteModels['read-collect'].model = 'mine/now';
  atomicJson(file, saved);
  save({ slots: {} });
  keeper.tick();
  assert.deepEqual(read(file).favoriteModels['write-patch'], {});
  assert.deepEqual(read(file).favoriteModels['read-collect'], { model: 'mine/now', thinking: 'off' });
});

test('native AGY profiles pin the exact model and effort; replacing Read cleans up the formerly inherited Write', () => {
  const home = place();
  const file = teamsSettingsFile(home);
  const agy = { engine: 'agy', model: 'gemini-4-neon', effort: 'xhigh' };
  const claude = { engine: 'claude', model: 'haiku', effort: 'low' };
  const base = { ...config, background: { ...config.background, model: null } };
  const old = { ...base, slots: { fast: { read: claude } } };
  const current = { ...base, slots: { fast: { read: agy } } };
  const personal = { kind: 'agy', args: ['--model', 'personal', '--effort', 'high'] };
  atomicJson(file, { externalHarnesses: { 'hobkin-agy-gemini-4-neon-xhigh': personal, personal } });
  writeTeamsTiers(file, teamsTiers(old));
  const version = teamsProjectionVersion(home);
  assert.deepEqual(writeTeamsTiers(file, teamsTiers(current), teamsTiers(old), new Set(['read-collect']), 'stale-version'), { stale: true });
  assert.equal(teamsProjectionVersion(home), version);
  writeTeamsTiers(file, teamsTiers(current), teamsTiers(old));
  const saved = read(file);
  const name = saved.favoriteModels['read-collect'].harness;
  assert.deepEqual(saved.favoriteModels['read-collect'], { harness: name });
  assert.notEqual(name, 'hobkin-agy-gemini-4-neon-xhigh');
  assert.match(name, /^hobkin-agy-/);
  assert.deepEqual(saved.externalHarnesses[name], { kind: 'agy', args: ['--model', 'gemini-4-neon', '--effort', 'xhigh'] });
  assert.deepEqual(saved.hobkinManagedProfiles, { [name]: saved.externalHarnesses[name] });
  assert.deepEqual(saved.favoriteModels['write-patch'], {});
  assert.deepEqual(saved.externalHarnesses['hobkin-agy-gemini-4-neon-xhigh'], personal);
  assert.deepEqual(saved.externalHarnesses.personal, personal);
  assert.equal(teamsProjectionReports(current, home).slots.fast.read.matches, true);
  assert.equal(teamsProjectionReports(current, home).slots.fast.write.matches, true);
  const report = slotReports(current, home);
  assert.equal(report.fast.read.engine, 'agy');
  assert.equal(report.fast.read.runs, false);
  assert.match(report.fast.read.needs, /teams.*native Antigravity/);
  assert.equal(report.fast.write.engine, 'pi');
  assert.deepEqual(writeTeamsTiers(file, teamsTiers(current)), { changed: false });

  const paired = { ...current, slots: { fast: { read: agy, write: agy } } };
  writeTeamsTiers(file, teamsTiers(paired), teamsTiers(current));
  assert.deepEqual(read(file).favoriteModels['write-patch'], { harness: name });
  writeTeamsTiers(file, teamsTiers(base), teamsTiers(paired));
  assert.deepEqual(read(file).favoriteModels['read-collect'], {});
  assert.deepEqual(read(file).favoriteModels['write-patch'], {});
  assert.deepEqual(read(file).externalHarnesses, { 'hobkin-agy-gemini-4-neon-xhigh': personal, personal });
});

test('AGY availability needs a trusted selected Teams package marker and an exact managed projection', () => {
  const home = place();
  const file = teamsSettingsFile(home);
  const selected = place();
  const manifest = join(selected, 'package.json');
  assert.equal(agyTeamsSupported(undefined), false);
  atomicJson(manifest, { name: 'not-teams', pi: { externalHarnesses: ['agy-acp-v1'] } });
  assert.equal(agyTeamsSupported(selected), false);
  atomicJson(manifest, { name: 'pi-extended-teams', pi: {} });
  assert.equal(agyTeamsSupported(selected), false);
  atomicJson(manifest, { name: 'pi-extended-teams', pi: { externalHarnesses: ['agy-acp-v1'] } });
  const supported = agyTeamsSupported(selected);
  assert.equal(supported, true);
  const binding = { engine: 'agy', model: 'gemini-4-neon', effort: 'xhigh' };
  const slots = { ...config, slots: { fast: { read: binding } } };
  assert.equal(slotReports(slots, home, undefined, supported).fast.read.runs, false, 'a missing projection does not run');
  writeTeamsTiers(file, teamsTiers(slots));
  assert.deepEqual(slotReports(slots, home, undefined, supported).fast.read, { ...binding, follows: null, runs: true });
  const saved = read(file);
  saved.favoriteModels['read-collect'].model = 'fallback/model';
  atomicJson(file, saved);
  assert.equal(teamsProjectionReports(slots, home).slots.fast.read.matches, false);
  assert.equal(slotReports(slots, home, undefined, supported).fast.read.runs, false);
});
