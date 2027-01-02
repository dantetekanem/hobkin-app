import { shortName, specialtyBinding } from './models.mjs';
import { readTeamsSettingsSnapshot, teamsProjectionVersion } from '../teams-tiers.mjs';
import { saveSpecialistLists } from './tier-lists.mjs';

// The lead is one Pi agent with delegation tools. A specialty's first model is its preference, not another agent to start.
function checkedTeam(team, bindingOfEntry) {
  if (!['tiers', 'specialists'].includes(team?.mode) || typeof team.balance !== 'boolean' || !Array.isArray(team.roles)
    || team.roles[0]?.id !== 'lead' || team.roles.length > 32) throw Error('Specialists needs a team lead first and at most 32 roles.');
  const seen = new Set();
  const roles = team.roles.map(({ id, label, models }) => {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id) || seen.has(id)) throw Error('Each specialty needs a distinct short id.');
    seen.add(id);
    if (typeof label !== 'string' || !label.trim() || label.length > 64 || /[\x00-\x1f\x7f\u2028\u2029]/.test(label)) throw Error('A specialty needs a single-line name up to 64 characters.');
    if (!Array.isArray(models) || !models.length || models.length > 12) throw Error(`Choose 1–12 models for ${id}.`);
    const routes = new Set();
    const bindings = models.map(entry => {
      const binding = bindingOfEntry(entry);
      if (!binding || !['pi', 'claude', 'antigravity'].includes(binding.engine) || typeof binding.model !== 'string' || typeof binding.effort !== 'string') throw Error(`Check the model and effort for ${id}.`);
      const { engine, model, effort } = binding;
      if (id === 'lead' && (models.length !== 1 || engine !== 'pi')) throw Error('Choose a single Pi model for the team lead.');
      const route = `${engine}/${model}`;
      if (routes.has(route)) throw Error(`Choose one effort per model in ${id}.`);
      routes.add(route);
      return { engine, model, effort };
    });
    return { id, label: label.trim(), models: bindings };
  });
  return { mode: team.mode, balance: team.balance, roles };
}

/** Never promote the second choice just because an entry or its profile can no longer be read. */
export function storedSpecialists(settings) {
  if (settings?.specialists === undefined) return undefined;
  try {
    return checkedTeam(settings.specialists, entry => specialtyBinding(entry, settings.externalHarnesses ?? {}));
  } catch {
    return undefined;
  }
}

/** Write the short name into the list itself. All depths use the same disambiguation, including duplicate provider names. */
function namedModels({ id, label, models }) {
  const used = new Set();
  return { id, label, models: models.map(binding => {
    const stem = shortName(binding.model).replace(/[^a-z0-9._-]+/g, '-').slice(0, 42) || 'model';
    let name = stem;
    for (let n = 2; used.has(name); n++) name = `${stem}-${n}`;
    used.add(name);
    return { ...binding, name };
  }) };
}

/** One Teams commit. Checking an external catalog can yield; never overwrite settings changed during that window. */
export async function updateSpecialists(team, options, checkModel) {
  const { teamsHome, antigravityModels, agySupported, specialistsSupported } = options;
  const next = checkedTeam(team, entry => entry);
  if (next.mode === 'specialists' && !specialistsSupported) throw Error('Update the selected pi-extended-teams extension to enable Specialists.');
  const version = teamsProjectionVersion(teamsHome);
  if (!teamsHome || !version) throw Error('No writable pi-extended-teams settings for Specialists.');
  const current = readTeamsSettingsSnapshot(teamsHome);
  if (current.problem) throw Error(`The pi-extended-teams settings file ${current.problem}.`);
  const before = storedSpecialists(current.settings);
  if (current.settings.specialists !== undefined && !before) throw Error('Check the existing team and its profiles before replacing them.');
  const key = ({ engine, model, effort }) => JSON.stringify([engine, model, effort]);
  const checked = new Set(before?.roles.flatMap(role => role.models.map(key)));
  let catalog;
  const agyCatalog = async () => (catalog ??= await antigravityModels?.() ?? []);
  for (const { id, models } of next.roles) {
    for (const binding of models) {
      if (binding.engine === 'antigravity' && !agySupported && next.mode === 'specialists') throw Error('The selected extension cannot start Antigravity specialists.');
      if (checked.has(key(binding))) continue;
      await checkModel(id, binding, options.modelRuntime, agyCatalog);
      checked.add(key(binding));
    }
  }
  const result = saveSpecialistLists(teamsHome, { ...next, roles: next.roles.map(namedModels) }, version);
  if (result.problem) throw Error(`Specialists were not saved: ${result.problem}.`);
}
