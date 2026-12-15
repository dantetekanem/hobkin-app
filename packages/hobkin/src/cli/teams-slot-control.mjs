import { createHash } from 'node:crypto';
import { claudeLevels, reviewRoles, slotRoles, tierNames, validateSlots } from './tiers.mjs';

export const TEAMS_SLOT_HELP = `  tiers slots show [TIER [read|write]] [--json]\n  tiers slots set TIER read|write --engine pi|claude|agy --model MODEL --effort LEVEL --version VERSION [--json]\n  tiers slots follow TIER read|write --version VERSION [--json]  Reads follows tier; Writes follows Pi or Claude Reads when set, otherwise tier\n  tiers role show [reviewer|quick] [--json]\n  tiers role set reviewer|quick TIER --version VERSION [--json]  changes future reviews only\n`;
const entries = value => value && typeof value === 'object' && !Array.isArray(value);
const exact = (value, names, optional = []) => entries(value) && names.every(name => Object.hasOwn(value, name)) && Object.keys(value).every(name => names.includes(name) || optional.includes(name));
const versioned = version => typeof version === 'string' && /^[a-f0-9]{64}$/.test(version);
const versionOf = view => createHash('sha256').update(JSON.stringify(view)).digest('hex');
const effortNames = ['off', 'minimal', ...claudeLevels];
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 300 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const model = value => value === null || text(value);
const effort = value => value === null || effortNames.includes(value);

export function validTeamsSlotRequest(body) {
  try {
    if (!entries(body)) return false;
    const { kind, tier, role, binding, version } = body;
    if (kind === 'slots.show') return exact(body, ['kind'], ['tier', 'role']) && (tier === undefined || tierNames.includes(tier)) && (role === undefined || tierNames.includes(tier) && slotRoles.includes(role));
    if (kind === 'role.show') return exact(body, ['kind'], ['role']) && (role === undefined || reviewRoles.includes(role));
    if (!tierNames.includes(tier) || !versioned(version)) return false;
    if (kind === 'role.set') return exact(body, ['kind', 'tier', 'role', 'version']) && reviewRoles.includes(role);
    if (!slotRoles.includes(role)) return false;
    if (kind === 'slots.follow') return exact(body, ['kind', 'tier', 'role', 'version']);
    if (kind === 'slots.set' && exact(body, ['kind', 'tier', 'role', 'version', 'binding']) && exact(binding, ['engine', 'model', 'effort']) && text(binding.model)) {
      validateSlots({ [tier]: { [role]: binding } });
      return true;
    }
    return false;
  } catch { return false; }
}

export function parseTeamsSlotArgs(words) {
  if (words.includes('--help') || words.includes('-h')) return { help: true };
  const [scope, op, ...args] = words;
  const kind = `${scope}.${op}`;
  const request = { kind };
  let json = false;
  const positionals = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === '--json' && !json) json = true;
    else if (['--version', '--engine', '--model', '--effort'].includes(word) && !Object.hasOwn(flags, word.slice(2)) && args[i + 1] && !args[i + 1].startsWith('-')) flags[word.slice(2)] = args[++i];
    else if (word.startsWith('-')) throw Error(TEAMS_SLOT_HELP);
    else positionals.push(word);
  }
  if (kind === 'slots.show' || kind === 'role.show') {
    if (Object.keys(flags).length || positionals.length > (scope === 'slots' ? 2 : 1)) throw Error(TEAMS_SLOT_HELP);
    if (scope === 'slots' && positionals.length) request.tier = positionals.shift();
    if (positionals.length) request.role = positionals.shift();
  } else if (['slots.set', 'slots.follow', 'role.set'].includes(kind)) {
    if (positionals.length !== 2) throw Error(TEAMS_SLOT_HELP);
    [request.tier, request.role] = scope === 'slots' ? positionals : positionals.reverse();
    request.version = flags.version;
    delete flags.version;
    if (kind === 'slots.set') request.binding = flags;
    else if (Object.keys(flags).length) throw Error(TEAMS_SLOT_HELP);
  }
  if (!validTeamsSlotRequest(request)) throw Error(TEAMS_SLOT_HELP);
  return { request, json };
}

const unavailable = () => { throw Error('Native Teams routing is unavailable or malformed.'); };
function tierView(tier) {
  if (!tier || !model(tier.model) || !effort(tier.effort) || ![null, 'main', 'background'].includes(tier.follows)) unavailable();
  return { model: tier.model, effort: tier.effort, follows: tier.follows };
}
function slotView(slot, role) {
  if (!slot || !['pi', 'claude', 'agy', 'external'].includes(slot.engine) || !model(slot.model) || !effort(slot.effort) || ![null, 'tier', ...(role === 'write' ? ['read'] : [])].includes(slot.follows) || typeof slot.runs !== 'boolean') unavailable();
  const kind = ['claude', 'opencode', 'amp', 'codex', 'agy'].includes(slot.kind) ? slot.kind : undefined;
  return { engine: slot.engine, model: slot.model, effort: slot.effort, follows: slot.follows, runs: slot.runs, ...(kind ? { kind } : {}), ...(slot.runs ? {} : { needs: text(slot.needs) ? slot.needs : 'Unavailable in the native Teams configuration.' }) };
}
function snapshot(native) {
  if (!native || !native.review || !native.tiers || !native.slots) unavailable();
  const tiers = Object.fromEntries(tierNames.map(tier => [tier, tierView(native.tiers[tier])]));
  const slots = Object.fromEntries(tierNames.map(tier => [tier, Object.fromEntries(slotRoles.map(role => [role, slotView(native.slots[tier]?.[role], role)]))]));
  const review = Object.fromEntries(reviewRoles.map(role => {
    const tier = native.review[role];
    if (!tierNames.includes(tier)) unavailable();
    return [role, { tier, ...tiers[tier] }];
  }));
  const projection = native.teamsProjection === 'available' && native.projection
    ? Object.fromEntries(tierNames.map(tier => [tier, Object.fromEntries(slotRoles.map(role => {
      const row = native.projection[tier]?.[role];
      if (!row || !['pi', 'external'].includes(row.engine) || typeof row.matches !== 'boolean') unavailable();
      return [role, { engine: row.engine, model: model(row.model) ? row.model : null, effort: effort(row.effort) ? row.effort : null, profile: model(row.profile) ? row.profile : null, matches: row.matches }];
    }))])) : null;
  return { slots, review, projection, sourceVersion: versioned(native.sourceVersion) ? native.sourceVersion : null };
}

function matchesVersion(native, expected) {
  if (versionOf(snapshot(native)) !== expected) throw Error('stale-teams-routing');
}

const filtered = (view, request) => ({
  ...(request.kind === 'role.show' && request.role ? { review: { [request.role]: view.review[request.role] } } : { review: view.review }),
  slots: request.kind === 'slots.show' && request.tier ? { [request.tier]: request.role ? { [request.role]: view.slots[request.tier][request.role] } : view.slots[request.tier] } : view.slots,
  projection: view.projection,
});

/** The only writer is the guarded native owner. A receipt is about saved future routing, never a live probe. */
export async function runTeamsSlotRequest(request, native) {
  if (!validTeamsSlotRequest(request)) throw Error('Invalid Teams routing request.');
  let original = await native.readTiers();
  let view = snapshot(original);
  let version = versionOf(view);
  const receipt = (status, extra = {}) => ({ kind: request.kind, status, version, ...filtered(view, request), appliesTo: 'future jobs and reviews', liveAvailability: 'not probed', ...extra });
  if (request.kind.endsWith('.show')) return receipt('observed');
  if (request.version !== version) return receipt('stale');
  if (typeof native.applyGuardedTiers !== 'function') return receipt('handoff', { reason: 'Use the native Models dialog or Reviews tile; the guarded owner is unavailable.' });
  const { tier, role, binding } = request;
  const slot = view.slots[tier]?.[role];
  const writeFollowedRead = role === 'read' && view.slots[tier].write.follows === 'read';
  if (request.kind === 'slots.follow' && slot.engine === 'external') return receipt('handoff', { reason: 'An external profile is not a Hobkin binding. Choose a model in the native Models dialog to replace its slot; the profile itself is kept.' });
  if (request.kind.startsWith('slots.') && original.teamsProjection === 'unavailable') return receipt('handoff', { reason: 'The native Teams settings are unavailable; use the Models dialog.' });
  const change = request.kind === 'role.set' ? { review: { [role]: tier } } : { slots: { [tier]: { [role]: binding ?? null } } };
  let saved;
  try { saved = await native.applyGuardedTiers(change, version, matchesVersion); }
  catch (error) {
    if (error?.message === 'stale-teams-routing') {
      view = snapshot(await native.readTiers()); version = versionOf(view);
      return receipt('stale');
    }
    if (error?.message === 'teams-routing-saved-unverified') {
      try {
        view = snapshot(await native.readTiers()); version = versionOf(view);
        return receipt('partial', { persistedConfiguration: 'saved', teamsProjection: 'not verified', reason: 'Configuration was saved, but the Teams projection could not be verified. Inspect again; do not retry blindly.' });
      } catch {
        return { kind: request.kind, status: 'partial', version, persistedConfiguration: 'saved', teamsProjection: 'not verified', reason: 'Configuration was saved, but no current routing snapshot is available. Inspect again; do not retry blindly.' };
      }
    }
    throw error;
  }
  view = snapshot(saved); version = versionOf(view);
  const selected = view.slots[tier]?.[role];
  const matched = request.kind === 'role.set' ? view.review[role].tier === tier
    : request.kind === 'slots.follow' ? selected.follows !== null
      : selected.follows === null && ['engine', 'model', 'effort'].every(key => selected[key] === binding[key]);
  // A Read edit can release an inherited Write, including when Read changes to AGY.
  const checkWrite = role === 'read' && (writeFollowedRead || view.slots[tier].write.follows === 'read');
  const verifiedProjection = !request.kind.startsWith('slots.') || saved.teamsProjection === undefined
    || (view.projection?.[tier]?.[role]?.matches && (!checkWrite || view.projection[tier]?.write?.matches));
  if (saved.projectionStatus === 'failed' || saved.projectionStatus === 'stale' || !matched || !verifiedProjection) return receipt('partial', { persistedConfiguration: 'saved', teamsProjection: saved.projectionStatus === 'reconciled' && !verifiedProjection ? 'not verified' : saved.projectionStatus ?? 'not verified', reason: 'Native save or Teams projection did not verify the requested routing. Inspect again; do not retry blindly.' });
  return receipt('saved', { persistedConfiguration: 'saved', teamsProjection: saved.projectionStatus ?? 'not changed', ...(slot?.engine === 'external' ? { externalProfile: 'kept; only slot binding replaced' } : {}) });
}
