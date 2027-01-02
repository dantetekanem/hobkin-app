import { join } from 'node:path';
import { atomicJson } from '../config.mjs';
import { fileVersion } from '../file-version.mjs';
import { ownedProfile, readTeamsSettings, specialistEntries, teamsProjectionVersion, teamsSettingsFile } from '../teams-tiers.mjs';
import { tierNames } from '../tiers.mjs';
import { bindingOf, ownModel, sameModel, specialtyBinding } from './models.mjs';

/**
 * Writes the models of each tier into the list pi-extended-teams reads (`tiers` in its settings), so the main chat and
 * an agent that starts helpers of its own keep choosing from one list. The tier's own model is always first there.
 */

/** A profile that starts `binding`: the user's when there is one, else Hobkin's own, marked as such beside it. */
function profileFor(binding, profiles, managed, specialist) {
  const read = specialist ? specialtyBinding : bindingOf;
  const known = Object.keys(profiles).find(name => sameModel(read({ harness: name, ...specialist }, profiles) ?? {}, binding));
  if (known) return known;
  const { engine, model, effort } = binding;
  const base = `hobkin-tier-${engine === 'claude' ? 'claude' : 'agy'}-${model}-${effort}`;
  let name = base;
  for (let suffix = 2; Object.hasOwn(profiles, name) && !ownedProfile(name, profiles, managed); suffix++) name = `${base}-${suffix}`;
  const args = [...(model === 'default' ? [] : ['--model', model]), ...(effort === 'default' ? [] : ['--effort', effort])];
  profiles[name] = managed[name] = engine === 'claude'
    ? { kind: 'claude', args: [...args, '--permission-mode', 'auto'] }
    : { kind: 'agy', args };
  return name;
}

function entryFor(binding, profiles, managed, specialist = false) {
  if (binding.engine === 'pi') return { model: binding.model, thinking: binding.effort };
  // A missing --effort is only intentional for a specialty that explicitly says the model manages it.
  const marker = specialist ? (binding.engine === 'antigravity' && binding.effort === 'default' ? { managedEffort: true } : {}) : undefined;
  return { harness: profileFor(binding, profiles, managed, marker), ...marker };
}

/** Each binding once, as the user wrote it when it is in the list already. What Hobkin cannot start itself stays at the end. */
function listOf(bindings, before, profiles, managed) {
  const read = before.map(entry => ({ entry, binding: bindingOf(entry, profiles) }));
  const wanted = bindings.filter((binding, index) => bindings.findIndex(other => sameModel(other, binding)) === index);
  return [
    ...wanted.map(binding => read.find(known => known.binding && sameModel(known.binding, binding))?.entry ?? entryFor(binding, profiles, managed)),
    ...read.filter(known => !known.binding).map(({ entry }) => entry),
  ];
}

/** `lists` is every model of each tier named, its own first, or a function of the models listed now that answers null to leave a tier alone. */
function writeLists(home, lists, team, version) {
  const { problem, target, settings } = readTeamsSettings(teamsSettingsFile(home));
  if (problem) return { problem };
  const profiles = { ...settings.externalHarnesses };
  const managed = { ...settings.hobkinManagedProfiles };
  const tiers = { ...settings.tiers };
  let changed = false;
  for (const [tier, wanted] of Object.entries(lists)) {
    const before = Array.isArray(tiers[tier]) ? tiers[tier] : [];
    const bindings = typeof wanted === 'function' ? wanted(before.map(entry => bindingOf(entry, profiles)).filter(Boolean)) : wanted;
    if (!bindings) continue;
    const next = listOf(bindings, before, profiles, managed);
    if (JSON.stringify(next) === JSON.stringify(before)) continue;
    tiers[tier] = next;
    changed = true;
  }
  const specialists = team ? {
    ...team,
    roles: team.roles.map(({ id, label, models }) => ({ id, label, models: models.map(binding => ({ ...entryFor(binding, profiles, managed, true), name: binding.name })) })),
  } : settings.specialists;
  if (team) {
    if (teamsProjectionVersion(home) !== version) return { problem: 'Teams settings changed; reopen Models and try again' };
    changed ||= JSON.stringify(specialists) !== JSON.stringify(settings.specialists);
  }
  if (!changed) return { changed };
  // Only Hobkin's own profiles are ever cleared, once nothing names them.
  const used = new Set([...Object.values(tiers), ...Object.values(settings.favoriteModels ?? {}), ...specialistEntries(specialists)].flat().map(entry => entry?.harness));
  for (const name of Object.keys(managed)) {
    if (!ownedProfile(name, profiles, managed) || used.has(name)) continue;
    delete profiles[name];
    delete managed[name];
  }
  try {
    atomicJson(target, {
      ...settings, ...(team ? { specialists } : { tiers }),
      ...(settings.externalHarnesses || Object.keys(profiles).length ? { externalHarnesses: profiles } : {}),
      ...(settings.hobkinManagedProfiles || Object.keys(managed).length ? { hobkinManagedProfiles: managed } : {}),
    });
  } catch (error) {
    return { problem: `cannot be written (${error.code ?? error.message})` };
  }
  return { changed };
}

export const saveSpecialistLists = (home, team, version) => writeLists(home, {}, team, version);

const ownModels = root => Object.fromEntries(tierNames.map(tier => [tier, ownModel(root, tier)]));

/** Saves the models a tier offers beside its own, for each tier in `models`. */
export function saveTierModels({ root, home, models }) {
  const own = ownModels(root);
  return writeLists(home, Object.fromEntries(Object.entries(models).map(([tier, others]) => [tier, [...(own[tier].model ? [own[tier]] : []), ...others]])));
}

/** Whether the list can be read and written, asked before anything else of a change is saved. */
export const tierListProblem = home => readTeamsSettings(teamsSettingsFile(home)).problem ?? null;

/**
 * Keeps the first model of each list the tier's own while Hobkin runs. A tier given a model that was already in its
 * list trades places with it, and one given another model takes the old one's place. A list that already starts with
 * the tier's own model, or that the user never made, is left as it is.
 */
export class TierLists {
  constructor({ root, home }) {
    Object.assign(this, { root, home, seen: undefined, own: null });
    this.files = [join(root, 'config.json'), join(root, 'client', 'claude-code.json'), join(root, 'client', 'antigravity.json'), teamsSettingsFile(home)];
  }

  tick() {
    const seen = this.files.map(file => fileVersion(file)).join('|');
    if (seen === this.seen) return;
    this.seen = seen;
    let own;
    try {
      own = ownModels(this.root);
    } catch {
      // A configuration that cannot be read just now changes no list.
      return;
    }
    const before = this.own;
    if (before) {
      const moved = tierNames.filter(tier => own[tier].model && !sameModel(before[tier], own[tier]));
      const lists = moved.map(tier => [tier, listed => {
        if (!listed.length || sameModel(listed[0], own[tier])) return null;
        const rest = listed.some(model => sameModel(model, own[tier]))
          ? listed.map(model => (sameModel(model, own[tier]) ? before[tier] : model))
          : listed;
        return [own[tier], ...rest.filter((model, index) => model.model && (index > 0 || !sameModel(model, before[tier])))];
      }]);
      // Tried again once the file changes, since its version is one of those looked at.
      if (lists.length && writeLists(this.home, Object.fromEntries(lists)).problem) return;
    }
    this.own = own;
  }
}
