import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, updateConfig } from '../config.mjs';
import { normalizeDreamSettings, validateDreamPatch } from './config.mjs';

export function dreamConfigRevision(root) {
  const file = join(root, 'config.json');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw Error('Dream configuration unavailable.');
  return createHash('sha256').update(`${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:`).update(readFileSync(file)).digest('hex');
}
export const requiresDreamConsent = patch => Object.values(patch.sources ?? {}).includes(true);
export function readOperatorDream(root) {
  const revision = dreamConfigRevision(root);
  const settings = normalizeDreamSettings(loadConfig(root).dream);
  if (revision !== dreamConfigRevision(root)) throw Error('Dream configuration changed.');
  return { revision, settings };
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
