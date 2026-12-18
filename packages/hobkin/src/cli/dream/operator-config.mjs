import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfig, updateConfig, validateConfig } from '../config.mjs';
import { resolveDataRoot } from '../migration/admission.mjs';
import { normalizeDreamSettings, validateDreamPatch } from './config.mjs';

const revisionHash = (stat, bytes) => createHash('sha256')
  .update(`${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:`)
  .update(bytes)
  .digest('hex');

export function dreamConfigRevision(root) {
  const file = join(root, 'config.json');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw Error('Dream configuration unavailable.');
  return revisionHash(stat, readFileSync(file));
}
export const requiresDreamConsent = patch => Object.values(patch.sources ?? {}).includes(true);
export function readOperatorDream(root) {
  const resolvedRoot = resolve(root);
  const dataRoot = resolveDataRoot(resolvedRoot);
  if (dataRoot !== resolvedRoot) {
    const revision = dreamConfigRevision(root);
    const settings = normalizeDreamSettings(loadConfig(root).dream);
    if (revision !== dreamConfigRevision(root)) throw Error('Dream configuration changed.');
    return { revision, settings };
  }
  const file = join(resolvedRoot, 'config.json');
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code === 'ELOOP') throw Error('Dream configuration unavailable.');
    throw error;
  }
  let before;
  let bytes;
  let after;
  try {
    before = fstatSync(fd);
    if (!before.isFile() || before.size > 65536) throw Error('Dream configuration unavailable.');
    bytes = readFileSync(fd);
    after = fstatSync(fd);
  } finally {
    closeSync(fd);
  }
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
    || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || bytes.length !== before.size) {
    throw Error('Dream configuration changed.');
  }
  const config = validateConfig(JSON.parse(bytes.toString('utf8')), { allowLegacyHarness: true });
  return {
    revision: revisionHash(before, bytes),
    settings: normalizeDreamSettings(config.dream),
  };
}
export function applyOperatorDream(root, patch, revision) {
  validateDreamPatch(patch);
  return updateConfig(root, config => {
    if (revision !== dreamConfigRevision(root)) throw Error('Dream configuration changed.');
    const current = normalizeDreamSettings(config.dream);
    const dream = normalizeDreamSettings({ ...current, ...patch, sources: { ...current.sources, ...patch.sources } });
    if (revision !== dreamConfigRevision(root)) throw Error('Dream configuration changed.');
    return { ...config, dream };
  }).dream;
}
export function isDreamConsentPatch(value) {
  try { validateDreamPatch(value); return requiresDreamConsent(value); } catch { return false; }
}
