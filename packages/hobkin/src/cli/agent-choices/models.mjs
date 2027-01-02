import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.mjs';
import { readVersioned } from '../file-version.mjs';
import { readTeamsSettings, teamsSettingsFile } from '../teams-tiers.mjs';
import { antigravityModelPattern, claudeLevels, claudeModels, piLevels, tierBinding, tierNames } from '../tiers.mjs';

/**
 * The models an agent may choose from in each tier. The tier's own model comes first and does the work when none is
 * named. The others are the ones pi-extended-teams lists for the same tier in its settings, so the main chat and an
 * agent that starts helpers of its own choose from one list, by the same names, and there is nothing to keep equal.
 */

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const cache = new Map();

function readJson(file) {
  if (!existsSync(file)) return {};
  try {
    const value = readVersioned(cache, file, () => JSON.parse(readFileSync(file, 'utf8')), 8);
    return isObject(value) ? value : {};
  } catch {
    // The extra models are an offer. A file that cannot be read costs the offer, never a job on the tier's own model.
    return {};
  }
}

/** `gpt-6.2-sol` is "sol" and `gemini-4-neon` is "neon": the last word that is not a maker or a version. */
export function shortName(id) {
  const model = id.slice(id.lastIndexOf('/') + 1);
  return model.split('-').filter(word => /^[a-z]+$/i.test(word) && !/^(?:gpt|claude|gemini)$/i.test(word)).at(-1)?.toLowerCase() ?? model.toLowerCase();
}

/** The subscription a model spends, by the ids `hobkin usage` gives them, or null when it is paid by API key. */
function subscriptionOf(id) {
  const provider = id.slice(0, id.indexOf('/'));
  if (/^(?:openai-codex|codex)(?:-|$)/.test(provider)) return 'openai';
  if (provider === 'claude') return 'claude';
  if (provider === 'google-ai-ultra') return 'gemini';
  if (provider === 'agy') return /gemini/i.test(id) ? 'gemini' : 'antigravity-other';
  return null;
}

const idOf = ({ engine, model }) => (engine === 'pi' ? model ?? 'pi/default' : `${engine === 'claude' ? 'claude' : 'agy'}/${model}`);

function argument(args, flag) {
  const at = args.findIndex(arg => arg === flag || arg.startsWith(`${flag}=`));
  if (at < 0) return undefined;
  return args[at] === flag ? args[at + 1] : args[at].slice(flag.length + 1);
}

/** How Hobkin would start an entry of teams' list, or null for one it cannot start exactly as written. */
export function bindingOf(entry, profiles) {
  if (!isObject(entry)) return null;
  if (typeof entry.harness !== 'string') {
    const { model, thinking } = entry;
    return typeof model === 'string' && /^[^/\s]+\/\S+$/.test(model) && piLevels.includes(thinking) ? { engine: 'pi', model, effort: thinking } : null;
  }
  const profile = Object.hasOwn(profiles, entry.harness) ? profiles[entry.harness] : null;
  const args = Array.isArray(profile?.args) ? profile.args.filter(arg => typeof arg === 'string') : [];
  const model = argument(args, '--model') ?? 'default';
  const effort = argument(args, '--effort');
  if (profile?.kind === 'claude') {
    return claudeModels.includes(model) && (effort === undefined || claudeLevels.includes(effort)) ? { engine: 'claude', model, effort: effort ?? 'medium' } : null;
  }
  if (profile?.kind === 'agy') {
    return antigravityModelPattern.test(model) && (effort === undefined || claudeLevels.includes(effort)) ? { engine: 'antigravity', model, effort: effort ?? 'default' } : null;
  }
  return null;
}

/** What a job runs on when it names only its tier: the provider the user gave that tier or all such jobs, or the tier's model on Pi. */
export function ownModel(root, tier) {
  const providers = [['antigravity', 'antigravity.json'], ['claude', 'claude-code.json']]
    .map(([engine, file]) => ({ engine, settings: readJson(join(root, 'client', file)) }));
  for (const { engine, settings } of providers) {
    const { model, effort } = isObject(settings.tiers?.[tier]) ? settings.tiers[tier] : {};
    if (typeof model === 'string') return { engine, model, effort };
  }
  const { model, effort } = tierBinding(loadConfig(root), tier);
  for (const { engine, settings } of providers) {
    if (settings.enabled === true && settings.kinds?.sessions !== false) {
      return { engine, model: typeof settings.model === 'string' ? settings.model : 'default', effort: settings.effort === 'tier' || !settings.effort ? effort : settings.effort };
    }
  }
  return { engine: 'pi', model, effort };
}

export const sameModel = (a, b) => a.engine === b.engine && a.model === b.model && a.effort === b.effort;

/** `home` is the user's home that teams reads its settings from. Without one, as in a home made for a test, a tier has its own model alone. */
export function tierModels({ root, home, tier }) {
  const own = ownModel(root, tier);
  const settings = home ? readJson(teamsSettingsFile(home)) : {};
  const profiles = isObject(settings.externalHarnesses) ? settings.externalHarnesses : {};
  const listed = Array.isArray(settings.tiers?.[tier]) ? settings.tiers[tier] : [];
  return listedModels(listed, profiles, own);
}

/** Roles use the same short names as tiers, but never inherit a tier's own model. */
function listedModels(listed, profiles, own) {
  const models = [];
  const add = (binding, given, isOwn) => {
    if (!binding || models.some(model => sameModel(model, binding))) return;
    const id = idOf(binding);
    const taken = name => models.some(model => model.name === name);
    const full = id.slice(id.lastIndexOf('/') + 1).toLowerCase();
    const short = (typeof given === 'string' && given.trim() ? given.trim() : shortName(id)).toLowerCase();
    const name = [short, full, `${full}-${binding.effort}`].find(candidate => !taken(candidate));
    if (name) models.push({ name, engine: binding.engine, model: binding.model, effort: binding.effort, id, subscription: subscriptionOf(id), own: isOwn });
  };
  if (own) add(own, listed.find(entry => sameModel(bindingOf(entry, profiles) ?? {}, own))?.name, true);
  for (const entry of listed) add(bindingOf(entry, profiles), entry?.name, false);
  return models;
}

const specialtyId = /^[a-z][a-z0-9-]{0,47}$/;

/** Stricter than legacy tier profiles: every route must also start identically in Teams. */
export function specialtyBinding(entry, profiles) {
  if (!isObject(entry)) return null;
  const binding = bindingOf(entry, profiles);
  if (!binding) return null;
  if (binding.engine === 'pi') {
    return entry.harness === undefined && entry.managedEffort === undefined && binding.model.length <= 200 ? binding : null;
  }
  if (entry.model !== undefined || entry.thinking !== undefined) return null;
  const profile = profiles[entry.harness];
  if (profile.nativeFallback || !Array.isArray(profile.args) || profile.args.some(arg => typeof arg !== 'string')) return null;
  const { args } = profile;
  if (binding.engine === 'antigravity') {
    if (binding.model === 'default' || args[0] !== '--model' || args[1] !== binding.model) return null;
    if (entry.managedEffort === true) return args.length === 2 ? binding : null;
    if (entry.managedEffort !== undefined || args.length !== 4 || args[2] !== '--effort' || args[3] !== binding.effort) return null;
  } else {
    if (entry.managedEffort !== undefined || !argument(args, '--effort') || args.some(arg => /^--fallback-model(?:=|$)/.test(arg))) return null;
    for (const flag of ['--model', '--effort']) {
      const flags = args.filter(arg => arg === flag || arg.startsWith(`${flag}=`));
      if (flags.length > 1 || (flags.length && !argument(args, flag))) return null;
    }
  }
  return binding;
}

/** Read only the live host's Teams settings, never a project file. A broken first choice cannot promote the next. */
export function specialistChoices(home) {
  if (!home) return null;
  const { settings, problem } = readTeamsSettings(teamsSettingsFile(home));
  if (problem) throw Error(`Teams settings ${problem}.`);
  const config = settings.specialists;
  if (config?.mode !== 'specialists') return null;
  const profiles = settings.externalHarnesses ?? {};
  const listed = Array.isArray(config.roles) ? config.roles : [];
  const roles = [];
  for (const [id, matches] of Map.groupBy(listed, role => role?.id)) {
    if (typeof id !== 'string' || !specialtyId.test(id) || matches.length !== 1) continue;
    const [role] = matches;
    const entries = Array.isArray(role.models) ? role.models : [];
    const valid = entries.length > 0 && entries.length <= 12 && entries.every(entry => specialtyBinding(entry, profiles))
      && (id !== 'lead' || (entries.length === 1 && !entries[0].harness));
    const label = typeof role.label === 'string' ? role.label.trim().replace(/\s+/g, ' ') : '';
    const models = valid ? listedModels(entries, profiles) : [];
    const preferred = valid && models.length === entries.length;
    roles.push({ id, label, models: preferred ? models : [], preferred });
  }
  return { balance: config.balance === true, roles };
}

export function namedSpecialtyModel({ home, specialty, name }) {
  if (typeof specialty !== 'string' || !specialtyId.test(specialty)) throw Error('--specialty needs a lowercase role slug.');
  const choices = specialistChoices(home);
  if (!choices) throw Error('Use --specialty only in specialists mode.');
  const role = choices.roles.find(role => role.id === specialty);
  if (!role) throw Error(`Unknown specialty "${specialty}". See hobkin tiers models for configured roles.`);
  if (name === undefined) {
    if (!role.preferred) throw Error(`The ${specialty} specialty has no usable preferred model.`);
    return role.models[0];
  }
  const chosen = role.models.find(model => model.name === name.trim().toLowerCase());
  if (!chosen) throw Error(`The ${specialty} specialty has no model named "${name}". Choices: ${role.models.map(model => model.name).join(', ') || 'none'}.`);
  return chosen;
}

/** The models of each tier beside its own, for the window that edits them, or nothing without a home to keep them in. */
export function offeredModels({ root, home }) {
  if (!home) return undefined;
  return Object.fromEntries(tierNames.map(tier => [tier, tierModels({ root, home, tier }).filter(({ own }) => !own).map(({ name, engine, model, effort }) => ({ name, engine, model, effort }))]));
}

export function namedTierModel({ root, home, tier, name }) {
  const models = tierModels({ root, home, tier });
  const chosen = models.find(model => model.name === name.trim().toLowerCase());
  if (!chosen) throw Error(`The ${tier} tier has no model named "${name}". It has ${models.map(model => model.name).join(', ')}.`);
  return chosen;
}
