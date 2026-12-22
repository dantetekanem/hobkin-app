import { efforts } from './schedules.mjs';

/**
 * The tiers hobkin delegates by: a job names the tier its work needs, and may name one of its models (`agent-choices/models.mjs`). A tier is a model and an effort
 * the user picks, kept in `config.json` under `tiers`. One that is not set follows a model hobkin already has: `fast`
 * the checks model, since it collects and searches, and the others the chat model, since they write what gets merged.
 */
export const tierNames = ['fast', 'mid', 'high', 'max'];

/** What each tier is for, in the words the command and the main agent's prompt use. */
export const tierUses = {
  fast: 'collecting, searching and small mechanical edits',
  mid: 'ordinary features, fixes, reviews and checks',
  high: 'work that spans a system or needs careful analysis',
  max: 'rare, high-risk work on security, data or recovery, and only when the user asks for it by name',
};

/**
 * The two tiers a change review uses: the Reviewer builds it, reading the change and rating its risk, and Quick checks
 * the finished review once. Each names one of the four tiers, kept in `config.json` under `review`.
 */
export const reviewRoles = ['reviewer', 'quick'];
const defaultReview = { reviewer: 'high', quick: 'fast' };

export function validateReview(review) {
  if (review === undefined) return review;
  const named = review && typeof review === 'object' && !Array.isArray(review) && Object.keys(review).every(role => reviewRoles.includes(role));
  if (!named) throw Error('review names a tier for reviewer and quick, and nothing else');
  for (const tier of Object.values(review)) assertTier(tier);
  return review;
}

/** The tier each review role runs on now: the one the user named, or its default. */
export const reviewTiers = config => ({ ...defaultReview, ...config.review });

/** Work that names no tier is ordinary work. */
const DEFAULT_TIER = 'mid';

export const TIER_NEEDED = `Name the tier this job needs with --tier: ${tierNames.map(name => `${name} for ${tierUses[name]}`).join('; ')}.`;

export function assertTier(tier) {
  if (!tierNames.includes(tier)) throw Error(`tier must be one of ${tierNames.join(', ')}`);
  return tier;
}

export function validateTiers(tiers) {
  if (tiers === undefined) return tiers;
  if (!tiers || typeof tiers !== 'object' || Array.isArray(tiers)) throw Error('tiers must name a model and an effort for each tier');
  for (const [name, setting] of Object.entries(tiers)) {
    assertTier(name);
    if (setting === null) continue;
    if (typeof setting?.model !== 'string' || !/^[^/\s]+\/\S+$/.test(setting.model) || setting.model.length > 200) throw Error(`the ${name} tier needs a model as provider/model`);
    if (!efforts.pi.includes(setting.effort)) throw Error(`the ${name} tier has an unsupported effort`);
  }
  return tiers;
}

// These are Claude Code aliases, not dated model ids. The CLI is shipped without the client's shared/ sources.
export const piLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const claudeModels = ['default', 'opus', 'sonnet', 'haiku', 'fable'];
export const claudeLevels = ['low', 'medium', 'high', 'xhigh', 'max'];
// Mirrors the packaged slot contract in shared/tiers/tiers.ts and protocol/antigravity.ts.
const agyLevels = ['low', 'medium', 'high', 'xhigh', 'max'];
const agyModel = /^(?!default$)[a-z0-9][a-z0-9._-]{0,127}$/;
export const antigravityLevels = ['default', ...agyLevels];
export const antigravityModelPattern = /^(?:default|[a-z0-9][a-z0-9._-]{0,127})$/;

/** Validates a per-job Pi thinking level override without falling back. */
export function assertPiEffort(effort) {
  if (typeof effort !== 'string' || !piLevels.includes(effort)) {
    throw Error(`--effort must be one of ${piLevels.join(', ')} for Pi.`);
  }
  return effort;
}

const piModel = /^[^/\s]+\/\S+$/;

/** The explicit local job binding is data only; permissions and the executable always come from the host. A Pi one is only ever a model of the job's tier. */
export function sessionSelection(choice) {
  if (!object(choice) || Object.keys(choice).some(key => !['engine', 'model', 'effort'].includes(key))) {
    throw Error('For a per-job selection use --engine claude with --model and --effort, or --engine antigravity.');
  }
  if (choice.engine === 'claude') {
    if (!claudeModels.includes(choice.model)) throw Error(`--model must be one of ${claudeModels.join(', ')} for Claude Code.`);
    if (!claudeLevels.includes(choice.effort)) throw Error(`--effort must be one of ${claudeLevels.join(', ')} for Claude Code.`);
    return { engine: 'claude', model: choice.model, effort: choice.effort };
  }
  if (choice.engine === 'antigravity') {
    const result = { engine: 'antigravity' };
    if (choice.model !== undefined) {
      if (typeof choice.model !== 'string' || !antigravityModelPattern.test(choice.model)) {
        throw Error('--model must be "default" or a lowercase Antigravity model slug.');
      }
      result.model = choice.model;
    }
    if (choice.effort !== undefined) {
      if (typeof choice.effort !== 'string' || !antigravityLevels.includes(choice.effort)) {
        throw Error(`--effort must be one of ${antigravityLevels.join(', ')} for Antigravity.`);
      }
      result.effort = choice.effort;
    }
    return result;
  }
  if (choice.engine === 'pi' && typeof choice.model === 'string' && piModel.test(choice.model) && choice.model.length <= 200) {
    return { engine: 'pi', model: choice.model, effort: assertPiEffort(choice.effort) };
  }
  throw Error('For a per-job selection use --engine claude with --model and --effort, or --engine antigravity.');
}

export const slotRoles = ['read', 'write'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Null is a reset in a settings patch, never a binding kept in config.json. */
export function validateSlots(slots, { patch = false } = {}) {
  if (slots === undefined) return;
  if (!object(slots)) throw Error(`slots must name tiers: ${tierNames.join(', ')}`);
  for (const [name, pair] of Object.entries(slots)) {
    if (!tierNames.includes(name)) throw Error(`slots.${name} must be one of ${tierNames.join(', ')}`);
    if (!object(pair)) throw Error(`slots.${name} must name read or write`);
    for (const [role, binding] of Object.entries(pair)) {
      const path = `slots.${name}.${role}`;
      if (!slotRoles.includes(role)) throw Error(`${path} must be read or write`);
      if (patch && binding === null) continue;
      if (!object(binding) || !['pi', 'claude', 'agy'].includes(binding.engine)) throw Error(`${path}.engine must be pi, claude or agy`);
      for (const key of Object.keys(binding)) {
        if (!['engine', 'model', 'effort'].includes(key)) throw Error(`${path}.${key} must be one of engine, model, effort`);
      }
      if (binding.engine === 'pi') {
        if (typeof binding.model !== 'string' || !/^[^/\s]+\/\S+$/.test(binding.model) || binding.model.length > 200) throw Error(`${path}.model needs a model as provider/model`);
      } else if (binding.engine === 'agy') {
        if (typeof binding.model !== 'string' || !agyModel.test(binding.model)) throw Error(`${path}.model needs a concrete Antigravity model slug`);
      } else if (!claudeModels.includes(binding.model)) throw Error(`${path}.model must be one of ${claudeModels.join(', ')}`);
      const levels = binding.engine === 'pi' ? efforts.pi : binding.engine === 'agy' ? agyLevels : claudeLevels;
      if (!levels.includes(binding.effort)) throw Error(`${path}.effort must be one of ${levels.join(', ')}`);
    }
  }
}

/** The model a child starts on. A run never calls this: slot edits cannot affect its tier, even the next turn. */
export function slotBinding(config, name, role) {
  const pair = config.slots?.[name];
  if (pair?.[role]) return { ...pair[role], follows: null };
  if (role === 'write' && pair?.read && pair.read.engine !== 'agy') return { ...pair.read, follows: 'read' };
  const { model, effort } = tierBinding(config, name);
  return { engine: 'pi', model, effort, follows: 'tier' };
}

/**
 * The model and effort a job on `tier` runs with. `follows` says whose they are when the tier itself is not set:
 * `background` or `main`, and null for a tier with a model of its own.
 */
export function tierBinding(config, tier) {
  const name = tierNames.includes(tier) ? tier : DEFAULT_TIER;
  const own = config.tiers?.[name];
  if (own?.model) return { tier: name, model: own.model, effort: own.effort, follows: null };
  const follows = name === 'fast' ? 'background' : 'main';
  return { tier: name, model: config[follows].model, effort: config[follows].effort, follows };
}
