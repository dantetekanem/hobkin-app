import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { fileVersion } from './file-version.mjs';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { loadConfig, updateConfig } from './config.mjs';
import { cadences, efforts, loadSchedules, routinesFolder } from './schedules.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { offeredModels } from './agent-choices/models.mjs';
import { storedSpecialists, updateSpecialists } from './agent-choices/specialist-settings.mjs';
import { saveTierModels, tierListProblem } from './agent-choices/tier-lists.mjs';
import { antigravityModelPattern, assertTier, claudeLevels, claudeModels, reviewTiers, tierBinding, tierNames, validateReview, validateSlots } from './tiers.mjs';
import { readTeamsSettingsSnapshot, reconcileTeamsTiers, slotReports, teamsProjectionReports, teamsProjectionVersion, teamsSettingsFile, teamsTiers, teamsTiersOf } from './teams-tiers.mjs';

// A tier is a scope of its own, by its name. `all` is the chat, the checks and the routines, as it always was.
const scopes = ['main', 'background', 'routines', 'all', ...tierNames];
function selected(scope) {
  if (!scopes.includes(scope)) throw Error(`scope must be one of: ${scopes.join(', ')}`);
  return { main: scope === 'main' || scope === 'all', background: scope === 'background' || scope === 'all', routines: scope === 'routines' || scope === 'all', tier: tierNames.includes(scope) ? scope : null };
}
/** Every tier as it runs now, so asking for one shows them all: its own model and effort, or whose it follows. */
const tiersOf = config => Object.fromEntries(tierNames.map(name => {
  const { model, effort, follows } = tierBinding(config, name);
  return [name, { model, effort, follows }];
}));
function inspect(root, scope, scheduleId) {
  const targets = selected(scope);
  if (scheduleId !== undefined && scope !== 'routines') throw Error('routineId needs scope routines.');
  const config = loadConfig(root);
  let schedules = [];
  if (targets.routines) {
    const loaded = loadSchedules(root);
    const base = routinesFolder(root);
    const dirs = cadences.map(cadence => join(base, cadence));
    const errors = loaded.errors.filter(item => dirs.some(dir => item.path === dir || item.path.startsWith(`${dir}${sep}`)));
    if (errors.length) throw Error(`Cannot update routines with invalid native bindings: ${errors.map(item => item.path).join(', ')}`);
    schedules = loaded.schedules.filter(item => item.cadence !== 'compatibility'
      && (scheduleId === undefined || item.id === scheduleId));
    if (scheduleId !== undefined && !schedules.length) throw Error(`Unknown routine: ${scheduleId}`);
  }
  return { targets, config, schedules };
}
function snapshot(scope, { targets, config, schedules }) {
  return {
    scope,
    ...(targets.main ? { main: { model: config.main.model, effort: config.main.effort } } : {}),
    ...(targets.background ? { background: { harness: config.background.harness, model: config.background.model, effort: config.background.effort } } : {}),
    ...(targets.routines ? { routines: schedules.map(({ id, cadence, enabled, harness, model, effort }) => ({ id, cadence, enabled, harness, model, effort })) } : {}),
    ...(targets.tier ? { tiers: tiersOf(config) } : {}),
  };
}
export function readSettings(root, scope = 'all', scheduleId) {
  return snapshot(scope, inspect(resolveDataRoot(root), scope, scheduleId));
}
function resolveModel(reference, modelRuntime) {
  if (typeof reference !== 'string' || /[\s\x00-\x1f\x7f]/.test(reference)) throw Error('model must be fully qualified as provider/model');
  const slash = reference.indexOf('/');
  if (slash < 1 || slash === reference.length - 1) throw Error('model must be fully qualified as provider/model');
  const provider = reference.slice(0, slash);
  const id = reference.slice(slash + 1);
  const model = modelRuntime?.getModel(provider, id);
  if (!model || model.provider !== provider || model.id !== id) throw Error(`Model is not installed in the Pi catalog: ${reference}`);
  // The conversation reopens on the saved model, so one it cannot use must never be saved.
  if (modelRuntime.hasConfiguredAuth?.(provider) === false) throw Error(`No credentials for ${provider}.`);
  return model;
}
const catalogModel = (reference, modelRuntime) => {
  const slash = reference?.indexOf('/') ?? -1;
  return slash > 0 ? modelRuntime?.getModel(reference.slice(0, slash), reference.slice(slash + 1)) : undefined;
};
// A check fails rather than run at a level Pi would clamp, so a level it can never use must not be saved.
function assertRunnable(schedules, model, effort, modelRuntime) {
  for (const schedule of schedules) {
    const target = model ?? catalogModel(schedule.model, modelRuntime);
    const level = effort ?? schedule.effort;
    const supported = target ? getSupportedThinkingLevels(target) : [level];
    if (!supported.includes(level)) {
      throw Error(`${schedule.id} cannot run at ${level} on ${target.provider}/${target.id}, which offers ${supported.join(', ')}.`);
    }
  }
}
function writeSchedule(path, model, effort) {
  const stat = lstatSync(path);
  if (!stat.isFile()) throw Error(`Routine is not a regular file: ${path}`);
  const source = readFileSync(path, 'utf8');
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) throw Error(`Invalid routine frontmatter: ${path}`);
  const metadata = JSON.parse(match[1]);
  if (model !== undefined) metadata.model = `${model.provider}/${model.id}`;
  if (effort !== undefined) metadata.effort = effort;
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `---\n${JSON.stringify(metadata, null, 2)}\n---\n${source.slice(match[0].length)}`, { flag: 'wx', mode: stat.mode & 0o777 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
export async function updateSettings(root, request, { modelRuntime, applyCurrent, guard } = {}) {
  root = resolveDataRoot(root);
  const { scope, scheduleId, model: reference, effort } = request ?? {};
  const state = inspect(root, scope, scheduleId);
  const original = JSON.stringify(state.config);
  if (reference === undefined && effort === undefined) throw Error('Specify model, effort, or both.');
  const bindings = [
    ...(state.targets.tier ? [{ scope: state.targets.tier, harness: 'pi' }] : []),
    ...(state.targets.main ? [{ scope: 'main', harness: 'pi' }] : []),
    ...(state.targets.background ? [{ scope: 'background', harness: state.config.background.harness }] : []),
    ...state.schedules.map(item => ({ scope: `routines:${item.id}`, harness: item.harness, path: item.path })),
  ];
  const incompatible = bindings.filter(item => (reference !== undefined && item.harness !== 'pi') || (effort !== undefined && !efforts[item.harness]?.includes(effort)));
  if (incompatible.length) {
    const incompatibleScopes = incompatible.map(item => item.scope);
    return {
      scope, error: `Requested model/effort settings are incompatible with target harnesses: ${incompatibleScopes.join(', ')}; nothing changed`,
      persisted: { status: 'unchanged', settings: snapshot(scope, state), completed: [] },
      activeRuntime: { status: 'unchanged', reason: 'cross-harness preflight rejected the update' },
      unchangedScopes: [...new Set([...scopesFor(state.targets), ...bindings.filter(item => item.harness === 'pi').map(item => item.scope)])], incompatibleScopes,
    };
  }
  const resolved = reference === undefined ? undefined : resolveModel(reference, modelRuntime);
  assertRunnable(state.schedules, resolved, effort, modelRuntime);
  const initial = snapshot(scope, state);
  const config = state.config;
  if (state.targets.tier) {
    // A tier holds a model and an effort of its own: what it was not given now, it keeps, or takes from the one it followed.
    const now = tierBinding(config, state.targets.tier);
    const model = resolved ? `${resolved.provider}/${resolved.id}` : now.model;
    if (!model) throw Error(`Name a model for the ${state.targets.tier} tier: the one it follows has none set.`);
    const level = effort ?? now.effort;
    const target = resolved ?? catalogModel(model, modelRuntime);
    const supported = target ? getSupportedThinkingLevels(target) : [level];
    if (!supported.includes(level)) throw Error(`The ${state.targets.tier} tier cannot run at ${level} on ${model}, which offers ${supported.join(', ')}.`);
    config.tiers = { ...config.tiers, [state.targets.tier]: { model, effort: level } };
  }
  if (state.targets.main) {
    if (resolved) config.main.model = `${resolved.provider}/${resolved.id}`;
    if (effort !== undefined) config.main.effort = effort;
  }
  if (state.targets.background) {
    if (resolved) config.background.model = `${resolved.provider}/${resolved.id}`;
    if (effort !== undefined) config.background.effort = effort;
  }
  const targetNames = bindings.map(item => item.scope);
  const completed = [];
  let attempting = 'config.json';
  try {
    if (state.targets.main || state.targets.background || state.targets.tier) {
      if (guard && guard() !== undefined) throw Error('A synchronous settings guard is required.');
      updateConfig(root, current => {
        if (JSON.stringify(current) !== original) throw Error('Hobkin configuration changed; read again before changing it.');
        return config;
      });
      if (state.targets.tier) completed.push(state.targets.tier);
      if (state.targets.main) completed.push('main');
      if (state.targets.background) completed.push('background');
    }
    for (const item of state.schedules) {
      attempting = `routines:${item.id}`;
      writeSchedule(item.path, resolved, effort);
      completed.push(attempting);
    }
  } catch (error) {
    const settings = safeSnapshot(root, scope, scheduleId);
    const changed = JSON.stringify(settings) !== JSON.stringify(initial);
    return { scope, persisted: { status: changed ? 'partial' : 'failed', settings, completed, failed: { target: attempting, error: error.message }, notWritten: targetNames.filter(name => !completed.includes(name) && name !== attempting) }, activeRuntime: { status: 'unchanged', reason: 'not attempted because persistence was incomplete' }, unchangedScopes: scopesFor(state.targets) };
  }
  let activeRuntime = state.targets.main ? { status: 'unchanged', reason: 'no active-session setter supplied' } : { status: 'unchanged', reason: 'scope excludes the current conversation' };
  if (state.targets.main && applyCurrent) {
    try {
      const effective = await applyCurrent({ model: resolved, effort });
      const observedBinding = effective && typeof effective === 'object' && !Array.isArray(effective);
      const expectedModel = resolved ? `${resolved.provider}/${resolved.id}` : undefined;
      const matchesRequest = observedBinding
        && (expectedModel === undefined || effective.model === expectedModel)
        && (effort === undefined || effective.effort === effort);
      activeRuntime = matchesRequest
        ? { status: 'verified', effective }
        : observedBinding ? { status: 'unverified', effective } : { status: 'unverified' };
    } catch (error) {
      const effective = error && typeof error === 'object' ? error.effective : undefined;
      activeRuntime = {
        status: 'unverified',
        ...(effective && typeof effective === 'object' ? { effective } : {}),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return { scope, persisted: { status: 'complete', settings: safeSnapshot(root, scope, scheduleId), completed }, activeRuntime, unchangedScopes: scopesFor(state.targets) };
}
/** The tiers as a settings window shows them: the chat's own model, every tier as it runs now, and the tier of each review role. */
function tierSettings(root, config, teamsHome, writeProblem, agySupported, currentTeams) {
  const models = offeredModels({ root, home: teamsHome });
  currentTeams ??= readTeamsSettingsSnapshot(teamsHome);
  const specialists = storedSpecialists(currentTeams.settings);
  return { ...(specialists ? { specialists } : {}), ...(models ? { models } : {}), main: { model: config.main.model, effort: config.main.effort }, tiers: tiersOf(config), review: reviewTiers(config), slots: slotReports(config, teamsHome, writeProblem, agySupported, currentTeams) };
}

export function readTiers(root, teamsHome, writeProblem, agySupported) {
  root = resolveDataRoot(root);
  return tierSettings(root, loadConfig(root), teamsHome, writeProblem, agySupported);
}

/** The CLI compares the exact durable sources, not just a model label or an in-memory snapshot. */
export function readGuardedTiers(root, teamsHome, writeProblem, agySupported) {
  root = resolveDataRoot(root);
  const beforeConfig = fileVersion(join(root, 'config.json'));
  const beforeTeams = teamsProjectionVersion(teamsHome);
  const config = loadConfig(root);
  const currentTeams = teamsHome ? readTeamsSettingsSnapshot(teamsHome) : undefined;
  const tiers = tierSettings(root, config, teamsHome, writeProblem, agySupported, currentTeams);
  const projection = teamsProjectionReports(config, teamsHome, currentTeams);
  const afterConfig = fileVersion(join(root, 'config.json'));
  const afterTeams = teamsProjectionVersion(teamsHome);
  if (!beforeConfig || beforeConfig !== afterConfig || beforeTeams !== afterTeams) throw Error('stale-teams-routing');
  const sourceVersion = createHash('sha256').update(JSON.stringify([beforeConfig, beforeTeams])).digest('hex');
  return { ...tiers, sourceVersion, teamsProjection: beforeTeams === null ? 'unavailable' : projection.status, projection: projection.slots };
}

const MOST_MODELS = 12;

/** A model a tier offers beside its own, checked against what can run it now. */
async function offeredModel(tier, binding, modelRuntime, agyCatalog) {
  const { engine, model, effort } = binding ?? {};
  if (engine === 'pi') {
    const found = resolveModel(model, modelRuntime);
    const levels = getSupportedThinkingLevels(found);
    if (!levels.includes(effort)) throw Error(`The ${tier} tier cannot offer ${model} at ${effort}, which offers ${levels.join(', ')}.`);
  } else if (engine === 'claude') {
    if (!claudeModels.includes(model) || !claudeLevels.includes(effort)) throw Error(`The ${tier} tier cannot offer Claude Code's ${model} at ${effort}.`);
  } else if (engine === 'antigravity') {
    const known = antigravityModelPattern.test(model ?? '') && (await agyCatalog()).find(({ id }) => id === model);
    if (!known || (effort !== 'default' && !known.explicitEfforts?.includes(effort))) throw Error(`The live Antigravity catalog does not offer ${model} at ${effort} for the ${tier} tier.`);
  } else throw Error(`The ${tier} tier cannot offer a model on ${engine}.`);
  return { engine, model, effort };
}

/** The models a change adds or keeps, each checked, except one the tier offers already: a catalog out of reach takes none away. */
async function checkedModels(root, models, { modelRuntime, teamsHome, antigravityModels }) {
  if (!teamsHome) throw Error('This home has no pi-extended-teams settings to keep the models of a tier in.');
  const problem = tierListProblem(teamsHome);
  if (problem) throw Error(`The models were not saved: the pi-extended-teams settings file ${problem}.`);
  const now = offeredModels({ root, home: teamsHome });
  let catalog;
  const agyCatalog = async () => (catalog ??= await antigravityModels?.() ?? []);
  const checked = {};
  for (const [tier, bindings] of Object.entries(models)) {
    assertTier(tier);
    if (!Array.isArray(bindings) || bindings.length > MOST_MODELS) throw Error(`The ${tier} tier takes a list of at most ${MOST_MODELS} other models.`);
    checked[tier] = [];
    for (const binding of bindings) {
      const kept = now[tier].find(({ engine, model, effort }) => engine === binding?.engine && model === binding.model && effort === binding.effort);
      checked[tier].push(kept ? { engine: kept.engine, model: kept.model, effort: kept.effort } : await offeredModel(tier, binding, modelRuntime, agyCatalog));
    }
  }
  return checked;
}

/**
 * Saves tiers and review tiers in one write, or nothing at all. `tiers` gives a tier a model and an effort of its own,
 * or null to let it follow again; `review` names the tier of a review role. Every model is checked against Pi's
 * catalog and credentials for Pi, Claude Code's aliases and levels, or Antigravity's native catalog before anything
 * is written. A child patch changes only its named roles; it never replaces the model a run uses. `models` is the whole
 * list of models a tier offers an agent beside its own, kept in pi-extended-teams' settings (`agent-choices/tier-lists.mjs`).
 */
export async function updateTiers(root, { tiers = {}, review = {}, slots, models, specialists } = {}, options = {}) {
  const { modelRuntime, teamsHome, guard, antigravityModels, agySupported } = options;
  root = resolveDataRoot(root);
  if (specialists !== undefined) {
    if (guard || slots || models || Object.keys(tiers).length || Object.keys(review).length) throw Error('Save Specialists separately from tier settings.');
    await updateSpecialists(specialists, options, offeredModel);
    return readTiers(root, teamsHome, undefined, agySupported);
  }
  const config = loadConfig(root);
  const own = { ...config.tiers };
  for (const [name, setting] of Object.entries(tiers)) {
    assertTier(name);
    if (setting === null) {
      delete own[name];
      continue;
    }
    const model = resolveModel(setting?.model, modelRuntime);
    const supported = getSupportedThinkingLevels(model);
    if (!supported.includes(setting.effort)) throw Error(`The ${name} tier cannot run at ${setting.effort} on ${setting.model}, which offers ${supported.join(', ')}.`);
    own[name] = { model: `${model.provider}/${model.id}`, effort: setting.effort };
  }
  validateReview(review);
  const next = { ...config, tiers: own, ...(Object.keys(review).length || config.review ? { review: { ...reviewTiers(config), ...review } } : {}) };
  const rebound = new Set();
  if (slots !== undefined) {
    validateSlots(slots, { patch: true });
    next.slots = { ...config.slots };
    let agyCatalog;
    for (const [name, changes] of Object.entries(slots)) {
      const pair = { ...next.slots[name] };
      for (const [role, binding] of Object.entries(changes)) {
        if (binding === null) delete pair[role];
        else {
          if (binding.engine === 'pi') {
            const model = resolveModel(binding.model, modelRuntime);
            const levels = getSupportedThinkingLevels(model);
            if (!levels.includes(binding.effort)) throw Error(`slots.${name}.${role}.effort on ${binding.model} must be one of ${levels.join(', ')}`);
          } else if (binding.engine === 'agy') {
            agyCatalog ??= await antigravityModels?.() ?? [];
            if (!agyCatalog.some(model => model.id === binding.model && model.explicitEfforts?.includes(binding.effort))) {
              throw Error(`The live Antigravity catalog does not offer ${binding.model} at ${binding.effort} for slots.${name}.${role}.`);
            }
          }
          rebound.add(teamsTiersOf[name][role]);
          pair[role] = binding;
        }
      }
      if (Object.keys(pair).length) next.slots[name] = pair;
      else delete next.slots[name];
    }
    if (!Object.keys(next.slots).length) delete next.slots;
  }
  if (!Object.keys(own).length) delete next.tiers;
  const offered = models === undefined ? null : await checkedModels(root, models, { modelRuntime, teamsHome, antigravityModels });
  let projectionAtSave;
  updateConfig(root, current => {
    if (JSON.stringify(current) !== JSON.stringify(config)) throw Error(guard ? 'stale-teams-routing' : 'Hobkin configuration changed; read again before changing it.');
    if (guard) {
      projectionAtSave = teamsProjectionVersion(teamsHome);
      guard(readGuardedTiers(root, teamsHome, undefined, agySupported));
      if (slots !== undefined && projectionAtSave === null) throw Error('Teams settings are unavailable; nothing was saved.');
    }
    return next;
  });
  // After the configuration, since a list starts with the tier's own model.
  const unsaved = offered && saveTierModels({ root, home: teamsHome, models: offered }).problem;
  if (unsaved) throw Error(`The tiers are saved, but not their other models: the pi-extended-teams settings file ${unsaved}.`);
  // Separate authorities: the configuration is committed. Never silently overwrite a changed Teams projection.
  const projectionStale = guard && slots !== undefined && projectionAtSave !== teamsProjectionVersion(teamsHome);
  const result = !projectionStale && teamsHome && slots !== undefined ? reconcileTeamsTiers(root, teamsSettingsFile(teamsHome), teamsTiers(next), teamsTiers(config), rebound, guard ? projectionAtSave : undefined) : null;
  if (!guard) return readTiers(root, teamsHome, result?.problem, agySupported);
  try {
    return { ...readGuardedTiers(root, teamsHome, result?.problem, agySupported), projectionStatus: projectionStale || result?.stale ? 'stale' : result?.problem ? 'failed' : result ? 'reconciled' : 'not changed' };
  } catch {
    // A concurrent edit after commit is not a failed preflight. Do not let the caller retry blindly.
    throw Error('teams-routing-saved-unverified');
  }
}

function scopesFor(targets) { return ['main', 'background', 'routines'].filter(scope => !targets[scope]); }
function safeSnapshot(root, scope, scheduleId) { try { return readSettings(root, scope, scheduleId); } catch (error) { return { error: error.message }; } }
