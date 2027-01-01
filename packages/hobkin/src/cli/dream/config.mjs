import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson, loadConfig, updateConfig } from '../config.mjs';
import { resolveDataRoot } from '../migration/admission.mjs';
import { tierBinding } from '../tiers.mjs';

/**
 * Dreaming configuration and runtime state persistence.
 *
 * Settings live in `<home>/config.json` under `dream`.
 * Runtime state lives in `<home>/runtime/dream.json`.
 * Cross-process CLI triggers write `<home>/runtime/dream-asked.json`.
 * Journals, micro-dream candidates, and recalibration briefs live in `<home>/dreams/`.
 */

export const DREAM_SCHEDULES = Object.freeze(['quiet', 'daily', 'manual']);
export const DREAM_TIERS = Object.freeze(['fast', 'mid', 'high']);
export const DREAM_MODES = Object.freeze(['incremental', 'history', 'foundation']);

const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const MAX_STATE_BYTES = 65536;

export const DEFAULT_DREAM_SOURCES = Object.freeze({
  routines: true,
  telemetry: true,
  projects: true,
  privateMemories: false,
});

export const DEFAULT_DREAM_SETTINGS = Object.freeze({
  enabled: false,
  onReports: true,
  schedule: 'quiet',
  dailyAt: '03:00',
  tier: 'mid',
  sources: DEFAULT_DREAM_SOURCES,
  autoApply: true,
  recalibration: true,
  recalibrationThreshold: 3,
});

export function dreamPaths(root) {
  const home = resolveDataRoot(root);
  return {
    home,
    dir: join(home, 'dreams'),
    candidates: join(home, 'dreams', 'candidates.jsonl'),
    state: join(home, 'runtime', 'dream.json'),
    asked: join(home, 'runtime', 'dream-asked.json'),
    journal: id => join(home, 'dreams', `${id}.json`),
    recalibrationBrief: day => join(home, 'dreams', `recalibration-${day}.md`),
  };
}

export const isClockTime = value => typeof value === 'string' && CLOCK_TIME.test(value);

function normalizeSources(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    routines: typeof source.routines === 'boolean' ? source.routines : DEFAULT_DREAM_SOURCES.routines,
    telemetry: typeof source.telemetry === 'boolean' ? source.telemetry : DEFAULT_DREAM_SOURCES.telemetry,
    projects: typeof source.projects === 'boolean' ? source.projects : DEFAULT_DREAM_SOURCES.projects,
    privateMemories: typeof source.privateMemories === 'boolean' ? source.privateMemories : DEFAULT_DREAM_SOURCES.privateMemories,
  };
}

export function normalizeDreamSettings(raw) {
  const saved = raw && typeof raw === 'object' ? raw : {};
  const threshold = Number.isInteger(saved.recalibrationThreshold) && saved.recalibrationThreshold >= 1 && saved.recalibrationThreshold <= 20
    ? saved.recalibrationThreshold
    : DEFAULT_DREAM_SETTINGS.recalibrationThreshold;
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : DEFAULT_DREAM_SETTINGS.enabled,
    onReports: typeof saved.onReports === 'boolean' ? saved.onReports : DEFAULT_DREAM_SETTINGS.onReports,
    schedule: DREAM_SCHEDULES.includes(saved.schedule) ? saved.schedule : DEFAULT_DREAM_SETTINGS.schedule,
    dailyAt: isClockTime(saved.dailyAt) ? saved.dailyAt : DEFAULT_DREAM_SETTINGS.dailyAt,
    tier: DREAM_TIERS.includes(saved.tier) ? saved.tier : DEFAULT_DREAM_SETTINGS.tier,
    sources: normalizeSources(saved.sources),
    autoApply: typeof saved.autoApply === 'boolean' ? saved.autoApply : DEFAULT_DREAM_SETTINGS.autoApply,
    recalibration: typeof saved.recalibration === 'boolean' ? saved.recalibration : DEFAULT_DREAM_SETTINGS.recalibration,
    recalibrationThreshold: threshold,
  };
}

export function readDreamSettings(root) {
  try {
    return normalizeDreamSettings(loadConfig(root).dream);
  } catch {
    return normalizeDreamSettings(null);
  }
}

export function validateDreamPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Error('Dream settings change must be an object.');
  }
  const allowed = new Set(['enabled', 'onReports', 'schedule', 'dailyAt', 'tier', 'sources', 'autoApply', 'recalibration', 'recalibrationThreshold']);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw Error(`Unknown dream setting: ${key}.`);
  }
  if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') throw Error('enabled must be true or false.');
  if (patch.onReports !== undefined && typeof patch.onReports !== 'boolean') throw Error('onReports must be true or false.');
  if (patch.schedule !== undefined && !DREAM_SCHEDULES.includes(patch.schedule)) throw Error(`schedule must be one of ${DREAM_SCHEDULES.join(', ')}.`);
  if (patch.dailyAt !== undefined && !isClockTime(patch.dailyAt)) throw Error('dailyAt must be HH:MM on a 24-hour clock, such as 03:00.');
  if (patch.tier !== undefined && !DREAM_TIERS.includes(patch.tier)) throw Error(`tier must be one of ${DREAM_TIERS.join(', ')}.`);
  if (patch.autoApply !== undefined && typeof patch.autoApply !== 'boolean') throw Error('autoApply must be true or false.');
  if (patch.recalibration !== undefined && typeof patch.recalibration !== 'boolean') throw Error('recalibration must be true or false.');
  if (patch.recalibrationThreshold !== undefined && (!Number.isInteger(patch.recalibrationThreshold) || patch.recalibrationThreshold < 1 || patch.recalibrationThreshold > 20)) {
    throw Error('recalibrationThreshold must be a whole number from 1 to 20.');
  }
  if (patch.sources !== undefined) {
    if (!patch.sources || typeof patch.sources !== 'object' || Array.isArray(patch.sources)) throw Error('sources must be an object.');
    const sourceKeys = new Set(Object.keys(DEFAULT_DREAM_SOURCES));
    for (const [key, value] of Object.entries(patch.sources)) {
      if (!sourceKeys.has(key)) throw Error(`Unknown dream source: ${key}.`);
      if (typeof value !== 'boolean') throw Error(`Dream source ${key} must be true or false.`);
    }
  }
}

export function writeDreamSettings(root, patch) {
  validateDreamPatch(patch);
  return updateConfig(root, config => {
    const current = normalizeDreamSettings(config.dream);
    const dream = normalizeDreamSettings({
      ...current,
      ...patch,
      sources: patch.sources ? { ...current.sources, ...patch.sources } : current.sources,
    });
    return { ...config, dream };
  }).dream;
}

export function defaultDreamState() {
  return {
    version: 1,
    running: false,
    pid: null,
    mode: null,
    phase: null,
    progress: null,
    foundationCompletedAt: null,
    lastDreamAt: null,
    lastDreamId: null,
    lastSummary: null,
    lastDailyOn: null,
    cursorAt: null,
    compiledRoutines: 0,
    appliedProposalKeys: [],
    appliedProposals: [],
    pendingRecalibration: null,
    openRecalibrationHobkinId: null,
    lastError: null,
  };
}

export function readDreamState(root) {
  const { state: file } = dreamPaths(root);
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > MAX_STATE_BYTES) return defaultDreamState();
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed?.version !== 1) return defaultDreamState();
    const merged = { ...defaultDreamState(), ...parsed, version: 1 };
    merged.appliedProposalKeys = Array.isArray(merged.appliedProposalKeys)
      ? [...new Set(merged.appliedProposalKeys.filter(key => typeof key === 'string' && key.trim()))]
      : [];
    merged.appliedProposals = Array.isArray(merged.appliedProposals)
      ? merged.appliedProposals.filter(item => item && typeof item.key === 'string' && typeof item.title === 'string')
      : [];
    return merged;
  } catch {
    return defaultDreamState();
  }
}

export function writeDreamState(root, patch) {
  const { state: file } = dreamPaths(root);
  const next = { ...readDreamState(root), ...patch, version: 1 };
  atomicJson(file, next);
  return next;
}

/**
 * Resolves a local Pi binding for dreaming on the chosen tier (`fast`, `mid`, or `high`), falling back cleanly if a
 * tier has no local Pi model. Dreaming always runs locally on Pi with no tools and never dispatches to external workers.
 */
export function dreamBindingFromConfig(config, tier = 'mid') {
  if (!config || typeof config !== 'object') return null;
  const chosen = DREAM_TIERS.includes(tier) ? tier : 'mid';
  const tryOrder = chosen === 'high'
    ? ['high', 'mid', 'fast']
    : chosen === 'mid'
      ? ['mid', 'fast', 'high']
      : ['fast', 'mid'];
  for (const candidate of tryOrder) {
    const { model, effort, follows } = tierBinding(config, candidate);
    if (!model) continue;
    if (follows === 'background' && (config.background?.harness ?? 'pi') !== 'pi') continue;
    if (follows === 'main' && (config.main?.harness ?? 'pi') !== 'pi') continue;
    return { harness: 'pi', model, effort: candidate === 'fast' ? 'low' : effort, tier: candidate };
  }
  return null;
}

export function dreamBinding(root, tier = 'mid') {
  try {
    return dreamBindingFromConfig(loadConfig(root), tier);
  } catch {
    return null;
  }
}
