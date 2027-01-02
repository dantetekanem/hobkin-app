import { isDeepStrictEqual } from 'node:util';
import { homedir } from 'node:os';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { atomicJson, loadConfig } from './config.mjs';
import { postClientNotice } from './client-notices.mjs';
import { fileVersion } from './file-version.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { slotBinding, slotRoles, tierNames } from './tiers.mjs';

/**
 * Which of pi-extended-teams' tiers each of Hobkin's drives, paired by what the work is for (the user, 2026-11-25:
 * "i also need a way to replicate the agent tiers into pi-extended-team tiers. so they share the same").
 */
export const teamsTiersOf = {
  fast: { read: 'read-collect', write: 'write-patch' },
  mid: { read: 'read-review', write: 'write-feature' },
  high: { read: 'read-analyze', write: 'write-system' },
  max: { read: 'read-critical', write: 'write-critical' },
};

/**
 * Where pi-extended-teams reads its tiers: its global settings under the user's home, whatever PI_CODING_AGENT_DIR says
 * (its `src/utils/settings.ts`). Its project files are never written: teams reads no tiers from them.
 */
export const teamsSettingsFile = home => join(home, '.pi', 'agent', 'pi-extended-teams', 'settings.json');

// Teams 2.8.1 also reads these legacy names when no canonical favorite overrides them.
const legacySlot = { 'read-collect': 'reading-fast', 'read-review': 'reading-default', 'read-critical': 'reading-hard', 'write-patch': 'writing-basic', 'write-system': 'writing-hard' };
const favoriteAt = (favorites, slot) => favorites[slot] ?? (legacySlot[slot] ? favorites[legacySlot[slot]] : undefined);

// Keep provenance beside (not inside) profiles: teams rejects extra fields inside one.
// A profile edited since we created it belongs to the user again.
export const ownedProfile = (name, profiles, managed) => typeof name === 'string' && Object.hasOwn(managed, name) && Object.hasOwn(profiles, name) && isDeepStrictEqual(managed[name], profiles[name]);

/** `explicit` describes the saved binding, not whether the current settings change edited it. */
export function teamsTiers(config) {
  const wanted = {};
  for (const name of tierNames) {
    for (const role of slotRoles) {
      const { engine, model, effort, follows } = slotBinding(config, name, role);
      wanted[teamsTiersOf[name][role]] = {
        model, thinking: effort,
        ...(engine === 'claude' ? { harness: `hobkin-${model}-${effort}` } : engine === 'agy' ? { harness: `hobkin-agy-${model}-${effort}`, kind: 'agy' } : {}),
        ...(follows === 'tier' ? {} : { explicit: follows === null }),
      };
    }
  }
  return wanted;
}

/** The durable Pi launcher keeps the explicit native intent even if Teams' separate projection drifts. */
export function nativeAgySlotBindings(config) {
  return Object.fromEntries(Object.entries(teamsTiers(config)).flatMap(([slot, value]) => value.kind === 'agy'
    ? [[slot, { model: value.model, effort: value.thinking }]] : []));
}

// Flip only after the pin in shared/setup/pi-packages.ts moves and a pane-free child proves that release works.
const teamsHasProcessTransport = false;
export const agySlotNeedsTeams = 'The selected pi-extended-teams package does not advertise native Antigravity child support.';

/** The caller must supply the package root from a trusted, resolved selection, never from slot input or Teams settings. */
export function teamsCapabilities(selectedPackageRoot) {
  const none = { agy: false, specialists: false };
  if (typeof selectedPackageRoot !== 'string' || !isAbsolute(selectedPackageRoot)) return none;
  try {
    const file = join(selectedPackageRoot, 'package.json');
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 1_048_576) return none;
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    if (manifest?.name !== 'pi-extended-teams') return none;
    return {
      agy: Array.isArray(manifest.pi?.externalHarnesses) && manifest.pi.externalHarnesses.includes('agy-acp-v1'),
      specialists: manifest.hobkinSpecialists === 1,
    };
  } catch {
    return none;
  }
}

export const agyTeamsSupported = selectedPackageRoot => teamsCapabilities(selectedPackageRoot).agy;

// Disabled specialties still own references: switching back to tiers must not orphan their external profiles.
export const specialistEntries = team => Array.isArray(team?.roles) ? team.roles.flatMap(role => Array.isArray(role?.models) ? role.models : []) : [];

const agyProfile = binding => binding.engine === 'agy' || binding.engine === 'external' && binding.kind === 'agy';
const managedProfile = ({ kind = 'claude', model, thinking }) => ({ kind, args: ['--model', model, '--effort', thinking] });
function slotStatus(binding, problem, agySupported) {
  const needs = problem || (agyProfile(binding) ? !agySupported ? agySlotNeedsTeams : binding.engine === 'external' ? 'This external Antigravity profile has not been verified by Hobkin.' : null
    : binding.engine !== 'pi' && !teamsHasProcessTransport
      ? 'A pi-extended-teams release with the process transport; 2.8.1 only runs external profiles in Herdr.'
      : null);
  return needs ? { ...binding, runs: false, needs } : { ...binding, runs: true };
}

const ALL_TEAMS_SLOTS = Object.values(teamsTiersOf).flatMap(Object.values);

/** Reads the native Teams settings file once for shared slot and projection reporting. */
export function readTeamsSettingsSnapshot(home) {
  return home ? readTeamsSettings(teamsSettingsFile(home), ALL_TEAMS_SLOTS) : {};
}

/** A scripted home has no teamsHome: it must not look in the person's real settings. A profile owns its model; its
 * name, not the Pi binding the tier would otherwise supply, is what the window can honestly show for it. */
export function slotReports(config, teamsHome, writeProblem, agySupported = false, preReadCurrent) {
  const current = preReadCurrent ?? (teamsHome ? readTeamsSettings(teamsSettingsFile(teamsHome), ALL_TEAMS_SLOTS) : {});
  const { favoriteModels = {}, externalHarnesses = {}, hobkinManagedProfiles = {} } = current.settings ?? {};
  return Object.fromEntries(tierNames.map(name => [name, Object.fromEntries(slotRoles.map(role => {
    let binding = slotBinding(config, name, role);
    const favorite = favoriteAt(favoriteModels ?? {}, teamsTiersOf[name][role]);
    const issue = writeProblem ?? current.problem;
    let problem = issue ? `The teams settings file ${issue}.` : null;
    if (favorite?.harness != null && !ownedProfile(favorite.harness, externalHarnesses, hobkinManagedProfiles)) {
      const profile = Object.hasOwn(externalHarnesses, favorite.harness) ? externalHarnesses[favorite.harness] : null;
      const kind = profile?.kind;
      binding = { engine: 'external', model: typeof favorite.harness === 'string' ? favorite.harness : null, effort: favorite.thinking ?? null, follows: null,
        ...(['claude', 'opencode', 'amp', 'codex', 'agy'].includes(kind) ? { kind } : {}) };
      if (!profile) problem = favorite.harness && typeof favorite.harness === 'string' ? `An externalHarnesses profile named ${favorite.harness}.` : 'The name of an externalHarnesses profile.';
    } else if (!binding.model && favorite?.model && !favorite.harness) {
      binding = { ...binding, model: favorite.model, effort: favorite.thinking ?? null };
    }
    if (!problem && agySupported && binding.engine === 'agy' && !agyProjectionMatches(favorite, binding.model, binding.effort, externalHarnesses, hobkinManagedProfiles)) {
      problem = 'The saved Antigravity binding is not projected exactly into the Teams settings.';
    }
    return [role, slotStatus(binding, problem, agySupported)];
  }))]));
}

function agyProjectionMatches(favorite, model, thinking, profiles, managed) {
  const name = favorite?.harness;
  return favorite?.model === undefined && favorite?.thinking === undefined && ownedProfile(name, profiles, managed)
    && isDeepStrictEqual(profiles[name], managedProfile({ kind: 'agy', model, thinking }));
}

/** Projection evidence is separate from intended future child routing. Native Teams can be edited independently. */
export function teamsProjectionReports(config, home, preReadCurrent) {
  if (!home) return { status: 'unavailable' };
  const current = preReadCurrent ?? readTeamsSettings(teamsSettingsFile(home), ALL_TEAMS_SLOTS);
  if (current.problem) return { status: 'unavailable' };
  const { favoriteModels = {}, externalHarnesses = {}, hobkinManagedProfiles = {} } = current.settings;
  const wanted = teamsTiers(config);
  const report = Object.fromEntries(tierNames.map(name => [name, Object.fromEntries(slotRoles.map(role => {
    const slot = teamsTiersOf[name][role];
    const favorite = favoriteAt(favoriteModels ?? {}, slot) ?? {};
    const profile = typeof favorite.harness === 'string' ? favorite.harness : null;
    const engine = profile ? 'external' : 'pi';
    const model = typeof favorite.model === 'string' ? favorite.model : null;
    const effort = typeof favorite.thinking === 'string' ? favorite.thinking : null;
    const want = wanted[slot];
    const managed = profile && ownedProfile(profile, externalHarnesses, hobkinManagedProfiles);
    const matches = want.kind === 'agy'
      ? agyProjectionMatches(favorite, want.model, want.thinking, externalHarnesses, hobkinManagedProfiles)
      : want.harness ? Boolean(managed && isDeepStrictEqual(externalHarnesses[profile], managedProfile(want)))
      : !profile && (want.model ? model === want.model && effort === want.thinking : model === null);
    return [role, { engine, model: profile ? null : model, effort, profile, matches }];
  }))]));
  return { status: 'available', slots: report };
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The settings in `file`, and the file a link there points to, or the problem that leaves them alone. A missing file holds none yet. */
export function readTeamsSettings(file, slots = []) {
  let target = file;
  let text;
  try {
    const found = lstatSync(file, { throwIfNoEntry: false });
    if (!found) return { target, settings: {} };
    // A link is followed, so the file it names is the one written and the link stays.
    if (found.isSymbolicLink()) target = realpathSync(file);
    text = readFileSync(target, 'utf8');
  } catch (error) {
    return { problem: `cannot be read (${error.code ?? error.message})` };
  }

  let settings;
  try {
    settings = JSON.parse(text);
  } catch {
    return { problem: 'is not valid JSON' };
  }
  if (!isObject(settings)) return { problem: 'does not hold a settings object' };

  if ('externalHarnesses' in settings && !isObject(settings.externalHarnesses)) return { problem: 'has externalHarnesses that is not an object' };
  if ('tiers' in settings && !isObject(settings.tiers)) return { problem: 'has tiers that is not an object' };
  if ('hobkinManagedProfiles' in settings && !isObject(settings.hobkinManagedProfiles)) return { problem: 'has hobkinManagedProfiles that is not an object' };
  const favorites = settings.favoriteModels ?? {};
  if (!isObject(favorites)) return { problem: 'has favoriteModels that is not an object' };
  const oddSlot = slots.find(slot => favorites[slot] != null && !isObject(favorites[slot]));
  if (oddSlot) return { problem: `has a ${oddSlot} tier that is not an object` };

  return { target, settings };
}

/** Reconcile slot-owned fields and profiles in one write. A user's harness owns its entire favorite until explicitly
 * displaced; the profile itself never changes. A tier following Pi's unnamed default leaves ordinary favorites alone. */
export function writeTeamsTiers(file, wanted, previous = {}, rebound = new Set(), expectedVersion) {
  if (expectedVersion !== undefined && projectionSourceVersion(file) !== expectedVersion) return { stale: true };
  const current = readTeamsSettings(file, Object.keys(wanted));
  if (current.problem) return current;

  const { target, settings } = current;
  const favoriteModels = { ...settings.favoriteModels };
  const profiles = { ...settings.externalHarnesses };
  const managed = { ...settings.hobkinManagedProfiles };
  const claimed = name => ownedProfile(name, profiles, managed);
  let changed = false;
  for (const [slot, binding] of Object.entries(wanted)) {
    const { model, thinking, harness, kind } = binding;
    const tier = favoriteAt(favoriteModels, slot) ?? {};
    if (tier.harness != null && !claimed(tier.harness) && !rebound.has(slot)) continue;
    // Resetting to an unnamed Pi default must release our last override, without clearing an unrelated Pi favorite.
    const old = previous[slot];
    const released = old?.explicit !== undefined && !tier.harness && tier.model === old.model && tier.thinking === old.thinking;
    if (!model && !claimed(tier.harness) && !released) continue;
    const next = { ...tier };
    // A native AGY favorite has no Pi model or thinking to fall back to.
    if (model && kind !== 'agy') Object.assign(next, { model, thinking });
    else { delete next.model; delete next.thinking; }
    if (harness) {
      let name = harness;
      for (let suffix = 2; Object.hasOwn(profiles, name) && !claimed(name); suffix++) name = `${harness}-${suffix}`;
      next.harness = name;
      if (!claimed(name)) {
        managed[name] = profiles[name] = managedProfile(binding);
        changed = true;
      }
    } else delete next.harness;
    if (JSON.stringify(next) !== JSON.stringify(tier)) { favoriteModels[slot] = next; changed = true; }
  }
  // A tier's list of models names profiles too (`agent-choices/tier-lists.mjs`).
  const listed = isObject(settings.tiers) ? Object.values(settings.tiers).flat() : [];
  const used = new Set([...Object.values(favoriteModels), ...listed, ...specialistEntries(settings.specialists)].map(entry => entry?.harness));
  for (const name of Object.keys(managed)) {
    if (claimed(name) && used.has(name)) continue;
    if (claimed(name)) delete profiles[name];
    delete managed[name];
    changed = true;
  }
  if (expectedVersion !== undefined && projectionSourceVersion(file) !== expectedVersion) return { stale: true };
  if (!changed) return { changed };

  try {
    atomicJson(target, {
      ...settings, favoriteModels,
      ...(settings.externalHarnesses || Object.keys(profiles).length ? { externalHarnesses: profiles } : {}),
      ...(settings.hobkinManagedProfiles || Object.keys(managed).length ? { hobkinManagedProfiles: managed } : {}),
    });
  } catch (error) {
    return { problem: `cannot be written (${error.code ?? error.message})` };
  }
  return { changed };
}

/** The file as the user knows it, from their home. */
const pathAsShown = file => (file.startsWith(`${homedir()}${sep}`) ? `~${file.slice(homedir().length)}` : file);

/** The file the writer actually opens may be linked or inaccessible. Neither condition should turn a confirmed
 * config save into an exception when all that remains is reporting a problem with teams' settings. */
function projectionVersion(file) {
  try { return fileVersion(realpathSync(file)); } catch { return null; }
}

/** Version of the exact projection target, including a retargeted symlink. No file is created by inspection. */
export function teamsProjectionVersion(home) {
  return home ? projectionSourceVersion(teamsSettingsFile(home)) : null;
}

function projectionSourceVersion(file) {
  try {
    const target = realpathSync(file);
    const version = fileVersion(target);
    return version ? JSON.stringify([target, version]) : null;
  } catch (error) {
    if (error.code === 'ENOENT') {
      try { if (!lstatSync(file, { throwIfNoEntry: false })) return JSON.stringify([file, 'missing']); } catch { /* inaccessible */ }
    }
    return null;
  }
}

/** Both the confirming window and the tick reconcile the whole projection. A failure is a notice, not a failed
 * config save. Its key includes the file version so the next tick cannot tell the same problem twice. */
export function reconcileTeamsTiers(root, file, wanted, previous, rebound, expectedVersion) {
  const result = writeTeamsTiers(file, wanted, previous, rebound, expectedVersion);
  if (result.problem) {
    const version = projectionVersion(file);
    try {
      postClientNotice(root, {
        key: `teams-tiers:${version ?? 'none'}`,
        line: `Hobkin cannot keep pi-extended-teams' tiers equal to its own: ${pathAsShown(file)} ${result.problem}, so it was left as it is.`,
        tone: 'blocked',
      });
    } catch {
      // Even a notice log the client cannot write does not undo the saved configuration. tiers.read reports the problem.
    }
    return { ...result, fileVersion: version };
  }
  return result;
}

/**
 * Keeps pi-extended-teams' tiers equal to Hobkin's while Hobkin runs: on its first tick, and on any tick after
 * `config.json` changed the model or level a tier runs on. A tier the user changes in teams stays so until Hobkin's
 * own changes. A file Hobkin cannot make sense of is left alone and told once in Chat, and tried again when it changes.
 */
export class TeamsTiers {
  constructor({ root, home }) {
    this.root = root;
    this.config = join(resolveDataRoot(root), 'config.json');
    this.file = teamsSettingsFile(home);
    // Not looked at yet: no version a file can have.
    this.configVersion = undefined;
    this.keptTiers = {};
    // The version of the teams file left alone, while one is.
    this.blocked = null;
  }

  tick() {
    const configVersion = fileVersion(this.config);
    const blockedFileUnchanged = !this.blocked || projectionVersion(this.file) === this.blocked.fileVersion;
    if (configVersion === this.configVersion && blockedFileUnchanged) return;
    this.configVersion = configVersion;

    let wanted;
    try {
      wanted = teamsTiers(loadConfig(this.root));
    } catch {
      // A configuration that cannot be read just now leaves teams' tiers as Hobkin last wrote them.
      return;
    }
    if (!this.blocked && JSON.stringify(wanted) === JSON.stringify(this.keptTiers)) return;

    const result = reconcileTeamsTiers(this.root, this.file, wanted, this.keptTiers);
    if (result.problem) {
      this.blocked = result;
      return;
    }
    this.blocked = null;
    this.keptTiers = wanted;
  }
}
